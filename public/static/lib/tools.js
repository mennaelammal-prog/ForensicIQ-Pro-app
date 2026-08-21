/**
 * ForensicIQ Pro v5.0 — Forensic Tool Modules
 * ---------------------------------------------------------------------------
 * Each tool is a pure(ish) function: (FinancialData, params) -> Evidence[]
 * Real formulas are implemented — nothing here is a mock/random placeholder.
 *
 * Expected FinancialData shape:
 * {
 *   entityName, industry, currency,
 *   years: [{
 *     year, revenue, cogs, sga, netIncome, totalAssets, currentAssets,
 *     currentLiabilities, totalLiabilities, receivables, ppe, depreciation,
 *     ltDebt, cashFlowOps, retainedEarnings, ebit, marketValueEquity
 *   }, ...] // sorted ascending by year, at least 1 year; 2+ enables YoY tools
 *   transactions: [{ id, date, description, counterparty, amount, account, isRelatedParty }]
 * }
 */
(function (global) {
  'use strict';

  const { Evidence } = global.ForensicModels;

  function pct(n) { return `${(n * 100).toFixed(1)}%`; }
  function round(n, d = 2) { return Math.round(n * 10 ** d) / 10 ** d; }
  function safeDiv(a, b) { return b === 0 || !isFinite(b) ? NaN : a / b; }

  // ---------------------------------------------------------------------
  // 1. Beneish M-Score — likelihood of earnings manipulation
  // ---------------------------------------------------------------------
  function beneishMScore(data) {
    const years = data.years;
    if (years.length < 2) {
      return [new Evidence({
        sourceTool: 'beneish', riskArea: 'revenue_recognition',
        finding: 'Beneish M-Score requires ≥2 years of financials — insufficient data supplied.',
        severity: 'low', confidence: 0.2, supportingData: { yearsAvailable: years.length }
      })];
    }
    const t = years[years.length - 1];
    const p = years[years.length - 2];

    const DSRI = safeDiv(t.receivables / t.revenue, p.receivables / p.revenue);
    const GMI = safeDiv((p.revenue - p.cogs) / p.revenue, (t.revenue - t.cogs) / t.revenue);
    const AQI = safeDiv(
      1 - (t.currentAssets + t.ppe) / t.totalAssets,
      1 - (p.currentAssets + p.ppe) / p.totalAssets
    );
    const SGI = safeDiv(t.revenue, p.revenue);
    const DEPI = safeDiv(
      p.depreciation / (p.depreciation + p.ppe),
      t.depreciation / (t.depreciation + t.ppe)
    );
    const SGAI = safeDiv(t.sga / t.revenue, p.sga / p.revenue);
    const LVGI = safeDiv(
      (t.totalLiabilities) / t.totalAssets,
      (p.totalLiabilities) / p.totalAssets
    );
    const TATA = safeDiv(t.netIncome - t.cashFlowOps, t.totalAssets);

    const vars = { DSRI, GMI, AQI, SGI, DEPI, SGAI, LVGI, TATA };
    const allFinite = Object.values(vars).every((v) => isFinite(v));

    const mScore = -4.84 + 0.92 * DSRI + 0.528 * GMI + 0.404 * AQI + 0.892 * SGI
      + 0.115 * DEPI - 0.172 * SGAI + 4.679 * TATA - 0.327 * LVGI;

    const evidence = [];
    const flagged = allFinite && mScore > -2.22;

    evidence.push(new Evidence({
      sourceTool: 'beneish',
      riskArea: 'revenue_recognition',
      finding: flagged
        ? `Beneish M-Score of ${round(mScore, 2)} exceeds the -2.22 threshold — statistically consistent with earnings manipulation.`
        : `Beneish M-Score of ${round(mScore, 2)} is below the -2.22 threshold — no strong statistical indication of manipulation.`,
      severity: flagged ? 'high' : 'low',
      confidence: allFinite ? (flagged ? 0.75 : 0.55) : 0.25,
      supportingData: { mScore: round(mScore, 3), ...mapRound(vars), year: t.year }
    }));

    // Drill into the single largest-deviation component — usually the real story.
    if (flagged) {
      const dsriHigh = DSRI > 1.2;
      const sgaiHigh = SGAI > 1.1;
      const tataHigh = TATA > 0.02;
      if (dsriHigh) {
        evidence.push(new Evidence({
          sourceTool: 'beneish_dsri',
          riskArea: 'revenue_recognition',
          finding: `DSRI of ${round(DSRI, 2)} — receivables grew disproportionately faster than revenue, consistent with channel stuffing or fictitious revenue.`,
          severity: 'high',
          confidence: 0.7,
          supportingData: { DSRI: round(DSRI, 3), year: t.year }
        }));
      }
      if (tataHigh) {
        evidence.push(new Evidence({
          sourceTool: 'beneish_tata',
          riskArea: 'earnings_quality',
          finding: `Total accruals to total assets (TATA) of ${pct(TATA)} — net income significantly exceeds operating cash flow, a classic accrual-manipulation signature.`,
          severity: 'high',
          confidence: 0.72,
          supportingData: { TATA: round(TATA, 4), year: t.year }
        }));
      }
      if (sgaiHigh) {
        evidence.push(new Evidence({
          sourceTool: 'beneish_sgai',
          riskArea: 'expense_management',
          finding: `SGA-to-revenue ratio increased (SGAI ${round(SGAI, 2)}) — may indicate declining sales efficiency or expense deferral.`,
          severity: 'medium',
          confidence: 0.55,
          supportingData: { SGAI: round(SGAI, 3), year: t.year }
        }));
      }
    }

    return evidence;
  }

  function mapRound(obj) {
    const out = {};
    for (const k in obj) out[k] = isFinite(obj[k]) ? round(obj[k], 3) : null;
    return out;
  }

  // ---------------------------------------------------------------------
  // 2. Altman Z-Score — bankruptcy / going-concern risk
  // ---------------------------------------------------------------------
  function altmanZScore(data) {
    const t = data.years[data.years.length - 1];
    const workingCapital = t.currentAssets - t.currentLiabilities;
    const usePrivateModel = !t.marketValueEquity || t.marketValueEquity <= 0;

    const X1 = safeDiv(workingCapital, t.totalAssets);
    const X2 = safeDiv(t.retainedEarnings, t.totalAssets);
    const X3 = safeDiv(t.ebit, t.totalAssets);
    const X5 = safeDiv(t.revenue, t.totalAssets);

    let z, X4, modelUsed;
    if (usePrivateModel) {
      // Altman Z'-Score for private firms — uses book value of equity.
      const bookEquity = t.totalAssets - t.totalLiabilities;
      X4 = safeDiv(bookEquity, t.totalLiabilities);
      z = 0.717 * X1 + 0.847 * X2 + 3.107 * X3 + 0.420 * X4 + 0.998 * X5;
      modelUsed = "Z'-Score (private firm)";
    } else {
      X4 = safeDiv(t.marketValueEquity, t.totalLiabilities);
      z = 1.2 * X1 + 1.4 * X2 + 3.3 * X3 + 0.6 * X4 + 1.0 * X5;
      modelUsed = 'Z-Score (public firm)';
    }

    let zone, severity, confidence;
    const distressCut = usePrivateModel ? 1.23 : 1.81;
    const safeCut = usePrivateModel ? 2.9 : 2.99;

    if (z < distressCut) { zone = 'Distress'; severity = 'critical'; confidence = 0.8; }
    else if (z < safeCut) { zone = 'Grey (caution)'; severity = 'medium'; confidence = 0.6; }
    else { zone = 'Safe'; severity = 'low'; confidence = 0.5; }

    return [new Evidence({
      sourceTool: 'altman',
      riskArea: 'going_concern',
      finding: `${modelUsed} = ${round(z, 2)} — "${zone}" zone (distress cutoff ${distressCut}, safe cutoff ${safeCut}).`,
      severity,
      confidence,
      supportingData: {
        zScore: round(z, 3), zone, model: modelUsed,
        X1_workingCapitalRatio: round(X1, 3),
        X2_retainedEarningsRatio: round(X2, 3),
        X3_ebitRatio: round(X3, 3),
        X4_equityToLiabilities: round(X4, 3),
        X5_assetTurnover: round(X5, 3),
        year: t.year
      }
    })];
  }

  // ---------------------------------------------------------------------
  // 3. Benford's Law — digit-distribution anomaly detection on transactions
  // ---------------------------------------------------------------------
  const BENFORD_EXPECTED = [0, 0.301, 0.176, 0.125, 0.097, 0.079, 0.067, 0.058, 0.051, 0.046];

  function benfordsLaw(data) {
    const txns = (data.transactions || []).filter((t) => Math.abs(t.amount) >= 10);
    if (txns.length < 30) {
      return [new Evidence({
        sourceTool: 'benford',
        riskArea: 'transaction_integrity',
        finding: `Only ${txns.length} qualifying transactions (need ≥30) — Benford analysis skipped for statistical validity.`,
        severity: 'low', confidence: 0.2, supportingData: { count: txns.length }
      })];
    }

    const counts = new Array(10).fill(0);
    txns.forEach((t) => {
      const digitsOnly = String(Math.abs(t.amount)).replace(/[^0-9]/g, '').replace(/^0+/, '');
      const first = Number(digitsOnly[0] || 0);
      if (first >= 1) counts[first] += 1;
    });
    const total = counts.reduce((a, b) => a + b, 0);
    const observed = counts.map((c) => (total ? c / total : 0));

    // Mean Absolute Deviation (MAD) — Nigrini's standard test statistic.
    let mad = 0;
    for (let d = 1; d <= 9; d++) mad += Math.abs(observed[d] - BENFORD_EXPECTED[d]);
    mad /= 9;

    // Nigrini MAD thresholds for first-digit test.
    let conformity, severity, confidence;
    if (mad < 0.006) { conformity = 'Close conformity'; severity = 'low'; confidence = 0.3; }
    else if (mad < 0.012) { conformity = 'Acceptable conformity'; severity = 'low'; confidence = 0.35; }
    else if (mad < 0.015) { conformity = 'Marginal — possible anomaly'; severity = 'medium'; confidence = 0.55; }
    else { conformity = 'Nonconformity — likely manipulated/fabricated figures'; severity = 'high'; confidence = 0.72; }

    return [new Evidence({
      sourceTool: 'benford',
      riskArea: 'transaction_integrity',
      finding: `First-digit Benford MAD = ${round(mad, 4)} across ${total} transactions — "${conformity}".`,
      severity,
      confidence,
      supportingData: {
        mad: round(mad, 5),
        conformity,
        transactionCount: total,
        observedDistribution: observed.slice(1).map((v) => round(v, 3))
      }
    })];
  }

  // ---------------------------------------------------------------------
  // 4. Receivables / DSO trend analysis
  // ---------------------------------------------------------------------
  function receivablesAnalysis(data) {
    const years = data.years;
    if (years.length < 2) {
      return [new Evidence({
        sourceTool: 'receivables', riskArea: 'revenue_recognition',
        finding: 'Receivables trend analysis requires ≥2 years of data.',
        severity: 'low', confidence: 0.2
      })];
    }
    const t = years[years.length - 1];
    const p = years[years.length - 2];

    const revGrowth = safeDiv(t.revenue - p.revenue, p.revenue);
    const recvGrowth = safeDiv(t.receivables - p.receivables, p.receivables);
    const dso = safeDiv(t.receivables * 365, t.revenue);
    const dsoPrior = safeDiv(p.receivables * 365, p.revenue);
    const dsoDelta = dso - dsoPrior;

    const evidence = [];
    const decoupled = recvGrowth - revGrowth > 0.15; // receivables outgrowing sales by >15pp

    evidence.push(new Evidence({
      sourceTool: 'receivables',
      riskArea: 'revenue_recognition',
      finding: decoupled
        ? `Receivables grew ${pct(recvGrowth)} vs. revenue growth of ${pct(revGrowth)} — a ${round((recvGrowth - revGrowth) * 100, 1)}pp gap consistent with channel stuffing or fictitious/aggressive revenue recognition.`
        : `Receivables growth (${pct(recvGrowth)}) tracks revenue growth (${pct(revGrowth)}) within a normal range.`,
      severity: decoupled ? 'high' : 'low',
      confidence: decoupled ? 0.75 : 0.4,
      supportingData: {
        revenueGrowth: round(revGrowth, 4), receivablesGrowth: round(recvGrowth, 4),
        gapPp: round((recvGrowth - revGrowth) * 100, 2), year: t.year
      }
    }));

    const dsoSpike = dsoDelta > 10; // >10 day increase in days-sales-outstanding
    evidence.push(new Evidence({
      sourceTool: 'dso',
      riskArea: 'revenue_recognition',
      finding: dsoSpike
        ? `DSO rose from ${round(dsoPrior, 0)} to ${round(dso, 0)} days (+${round(dsoDelta, 0)}d) — customers taking materially longer to pay, or revenue booked ahead of collection.`
        : `DSO stable at ~${round(dso, 0)} days (prior year ${round(dsoPrior, 0)} days).`,
      severity: dsoSpike ? 'high' : 'low',
      confidence: dsoSpike ? 0.7 : 0.35,
      supportingData: { dso: round(dso, 1), dsoPrior: round(dsoPrior, 1), deltaDays: round(dsoDelta, 1), year: t.year }
    }));

    return evidence;
  }

  // ---------------------------------------------------------------------
  // 5. Related-party & circular-flow detection over the transaction ledger
  // ---------------------------------------------------------------------
  function relatedPartyAnalysis(data) {
    const txns = data.transactions || [];
    const related = txns.filter((t) => t.isRelatedParty || /related|affiliate|subsidiary|holding/i.test(t.counterparty || ''));
    const evidence = [];

    if (related.length > 0) {
      const totalRelated = related.reduce((s, t) => s + Math.abs(t.amount), 0);
      const totalAll = txns.reduce((s, t) => s + Math.abs(t.amount), 0) || 1;
      const shareOfVolume = totalRelated / totalAll;
      const material = shareOfVolume > 0.1 || related.length >= 5;

      evidence.push(new Evidence({
        sourceTool: 'related_party',
        riskArea: 'related_parties',
        finding: material
          ? `${related.length} related-party transactions totaling ${fmtMoney(totalRelated, data.currency)} (${pct(shareOfVolume)} of ledger volume) — material related-party exposure warranting substantive review.`
          : `${related.length} related-party transactions identified, immaterial relative to total ledger volume.`,
        severity: material ? 'high' : 'medium',
        confidence: material ? 0.68 : 0.4,
        supportingData: { count: related.length, totalAmount: round(totalRelated, 2), shareOfVolume: round(shareOfVolume, 3) }
      }));
    }

    // Circular flow detection: build a directed graph of counterparty -> counterparty
    // via shared description tokens (e.g. "to X", "from Y") or explicit fields.
    const cycles = detectCircularFlows(txns);
    if (cycles.length > 0) {
      evidence.push(new Evidence({
        sourceTool: 'circular_flow',
        riskArea: 'related_parties',
        finding: `${cycles.length} circular payment chain(s) detected among counterparties (e.g. ${cycles[0].join(' → ')} → ${cycles[0][0]}) — a pattern consistent with layering / round-tripping.`,
        severity: 'critical',
        confidence: 0.7,
        supportingData: { cycleCount: cycles.length, sampleCycle: cycles[0] }
      }));
    }

    if (evidence.length === 0) {
      evidence.push(new Evidence({
        sourceTool: 'related_party',
        riskArea: 'related_parties',
        finding: 'No related-party transactions or circular flows detected in the supplied ledger.',
        severity: 'low', confidence: 0.3
      }));
    }
    return evidence;
  }

  function detectCircularFlows(txns) {
    // Build adjacency: from `entityName-ish` sender to counterparty.
    // We only have counterparty + description, so approximate using
    // a "from"/"to" pattern if present, else treat each unique counterparty
    // as a node connected sequentially by shared account/date proximity.
    const edges = new Map(); // from -> Set(to)
    txns.forEach((t) => {
      const from = (t.account || 'ENTITY').trim();
      const to = (t.counterparty || '').trim();
      if (!to) return;
      if (!edges.has(from)) edges.set(from, new Set());
      edges.get(from).add(to);
    });

    const cycles = [];
    const nodes = Array.from(edges.keys());
    const visited = new Set();

    function dfs(start, current, path, depth) {
      if (depth > 5) return;
      const neighbors = edges.get(current);
      if (!neighbors) return;
      for (const n of neighbors) {
        if (n === start && path.length >= 2) {
          cycles.push([...path]);
          if (cycles.length >= 5) return;
        } else if (!path.includes(n) && edges.has(n)) {
          path.push(n);
          dfs(start, n, path, depth + 1);
          path.pop();
        }
      }
    }

    for (const n of nodes) {
      if (cycles.length >= 5) break;
      dfs(n, n, [n], 0);
    }
    // De-duplicate rotations of the same cycle
    const unique = [];
    const seen = new Set();
    for (const c of cycles) {
      const key = [...c].sort().join('|');
      if (!seen.has(key)) { seen.add(key); unique.push(c); }
    }
    return unique;
  }

  function fmtMoney(n, currency) {
    try {
      return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'USD', maximumFractionDigits: 0 }).format(n);
    } catch (e) {
      return `${currency || '$'}${round(n, 0)}`;
    }
  }

  // ---------------------------------------------------------------------
  // 5b. Relationship-network analysis — social network analysis measures
  //     (degree, density, connectivity) applied to the counterparty graph,
  //     per the link-analysis methodology in the source text: a node's
  //     degree signals its influence/control within the network, and
  //     density/connectivity signal how disruptable (i.e. how centralized
  //     around one or few actors) the network is.
  // ---------------------------------------------------------------------
  const MAX_NETWORK_NODES = 200; // cap connectivity BFS for performance on large ledgers

  function networkAnalysis(data) {
    const txns = data.transactions || [];
    if (txns.length < 5) {
      return [new Evidence({
        sourceTool: 'network_analysis', riskArea: 'related_parties',
        finding: 'Relationship-network analysis requires ≥5 transactions — insufficient data.',
        severity: 'low', confidence: 0.2, supportingData: { count: txns.length }
      })];
    }

    // Build an undirected graph: node per account/counterparty, edge per txn pair.
    const adjacency = new Map(); // node -> Set(neighbor)
    const accountCounts = new Map(); // to find the entity's own "self" node (modal account value)
    const edgeSet = new Set(); // "a|b" deduped, a<b lexically
    txns.forEach((t) => {
      const from = String(t.account || 'ENTITY').trim();
      const to = String(t.counterparty || '').trim();
      if (!from || !to || from === to) return;
      accountCounts.set(from, (accountCounts.get(from) || 0) + 1);
      if (!adjacency.has(from)) adjacency.set(from, new Set());
      if (!adjacency.has(to)) adjacency.set(to, new Set());
      adjacency.get(from).add(to);
      adjacency.get(to).add(from);
      const key = [from, to].sort().join('|');
      edgeSet.add(key);
    });

    const nodes = Array.from(adjacency.keys());
    if (nodes.length < 3) {
      return [new Evidence({
        sourceTool: 'network_analysis', riskArea: 'related_parties',
        finding: `Only ${nodes.length} distinct part(y/ies) in the ledger — too few to map a relationship network.`,
        severity: 'low', confidence: 0.2, supportingData: { nodeCount: nodes.length }
      })];
    }

    // The entity's own account is whichever value appears most often as `account` —
    // it is expected to have high degree (it pays/receives from everyone) and is
    // excluded from "hub" flagging so we surface actual third-party intermediaries.
    let selfNode = 'ENTITY';
    let selfCount = -1;
    accountCounts.forEach((count, node) => { if (count > selfCount) { selfCount = count; selfNode = node; } });

    const degrees = nodes.map((n) => ({ node: n, degree: adjacency.get(n).size })).sort((a, b) => b.degree - a.degree);
    const nonSelfDegrees = degrees.filter((d) => d.node !== selfNode);
    const edgeCount = edgeSet.size;
    const maxPossibleEdges = (nodes.length * (nodes.length - 1)) / 2;
    const density = maxPossibleEdges > 0 ? edgeCount / maxPossibleEdges : 0;

    // Edges that do NOT touch the entity's own node — i.e. counterparties
    // transacting directly with each other rather than only with the entity.
    // Ordinary arm's-length vendor/customer activity produces none of these;
    // their presence is itself the signal (per the book's "density" concept,
    // narrowed to what this schema can actually support).
    const nonSelfEdges = Array.from(edgeSet).filter((key) => !key.split('|').includes(selfNode));

    const evidence = [];

    const hub = nonSelfDegrees[0];
    const hubIsIntermediary = hub && hub.degree >= 3 && accountCounts.has(hub.node); // also acts as a payer elsewhere
    if (hub && hub.degree >= 3) {
      evidence.push(new Evidence({
        sourceTool: 'network_hub',
        riskArea: 'related_parties',
        finding: hubIsIntermediary
          ? `"${hub.node}" has the highest degree (${hub.degree} connections) among third parties and itself appears as a paying account elsewhere in the ledger — consistent with an intermediary routing funds between other parties rather than a simple vendor/customer relationship.`
          : `"${hub.node}" is the most-connected third party in the ledger (${hub.degree} connections) — the most influential node in the network per degree centrality; worth verifying as a legitimate, arm's-length counterparty.`,
        severity: hubIsIntermediary ? 'high' : 'medium',
        confidence: hubIsIntermediary ? 0.62 : 0.45,
        supportingData: { hub: hub.node, degree: hub.degree, isIntermediary: !!hubIsIntermediary, topDegrees: degrees.slice(0, 5) }
      }));
    }

    if (nonSelfEdges.length > 0) {
      const shareOfEdges = nonSelfEdges.length / edgeCount;
      evidence.push(new Evidence({
        sourceTool: 'network_density',
        riskArea: 'related_parties',
        finding: `${nonSelfEdges.length} counterparty-to-counterparty relationship(s) exist outside the entity's own account activity (${pct(shareOfEdges)} of all mapped relationships) — a denser, more interconnected network than typical arm's-length vendor/customer activity, consistent with a closed circle of related parties.`,
        severity: nonSelfEdges.length >= 3 ? 'high' : 'medium',
        confidence: nonSelfEdges.length >= 3 ? 0.6 : 0.45,
        supportingData: { nonSelfEdgeCount: nonSelfEdges.length, totalEdges: edgeCount, shareOfEdges: round(shareOfEdges, 3), density: round(density, 4), sample: nonSelfEdges.slice(0, 5) }
      }));
    }

    // Connectivity: how much of the network depends on the hub node (BFS reachability).
    // Capped for performance; skipped silently on very large ledgers.
    if (hub && nodes.length <= MAX_NETWORK_NODES) {
      const reachable = bfsReachable(adjacency, hub.node);
      const reachShare = reachable.size / nodes.length;
      if (reachShare >= 0.5 && nodes.length >= 5) {
        evidence.push(new Evidence({
          sourceTool: 'network_connectivity',
          riskArea: 'related_parties',
          finding: `${pct(reachShare)} of all mapped parties are reachable through "${hub.node}" — the network is heavily dependent on this single actor, meaning removing/isolating it would fragment most of the mapped relationships (low connectivity redundancy, i.e. high disruption vulnerability).`,
          severity: 'medium',
          confidence: 0.4,
          supportingData: { hub: hub.node, reachableCount: reachable.size, totalNodes: nodes.length, reachShare: round(reachShare, 3) }
        }));
      }
    }

    if (evidence.length === 0) {
      evidence.push(new Evidence({
        sourceTool: 'network_analysis', riskArea: 'related_parties',
        finding: `Relationship network maps to ${nodes.length} parties and ${edgeCount} connections with no unusual hub or counterparty-to-counterparty activity — consistent with ordinary arm's-length dealings.`,
        severity: 'low', confidence: 0.3,
        supportingData: { nodeCount: nodes.length, edgeCount, density: round(density, 4) }
      }));
    }
    return evidence;
  }

  function bfsReachable(adjacency, start) {
    const visited = new Set([start]);
    const queue = [start];
    while (queue.length) {
      const cur = queue.shift();
      const neighbors = adjacency.get(cur);
      if (!neighbors) continue;
      for (const n of neighbors) {
        if (!visited.has(n)) { visited.add(n); queue.push(n); }
      }
    }
    return visited;
  }

  // ---------------------------------------------------------------------
  // 6. Jurisdiction / high-risk geography heuristic (transaction metadata)
  // ---------------------------------------------------------------------
  const HIGH_RISK_JURISDICTIONS = [
    'cayman', 'bvi', 'british virgin', 'panama', 'seychelles', 'ghana', 'sxm',
    'sint maarten', 'malta', 'cyprus', 'mauritius', 'belize', 'marshall islands'
  ];

  function jurisdictionRiskAnalysis(data) {
    const txns = data.transactions || [];
    const hits = txns.filter((t) => {
      const text = `${t.description || ''} ${t.counterparty || ''}`.toLowerCase();
      return HIGH_RISK_JURISDICTIONS.some((j) => text.includes(j));
    });

    if (hits.length === 0) {
      return [new Evidence({
        sourceTool: 'jurisdiction_risk',
        riskArea: 'aml_jurisdiction',
        finding: 'No transactions referencing high-risk / secrecy jurisdictions detected.',
        severity: 'low', confidence: 0.3
      })];
    }

    const flaggedJurisdictions = new Set();
    hits.forEach((t) => {
      const text = `${t.description || ''} ${t.counterparty || ''}`.toLowerCase();
      HIGH_RISK_JURISDICTIONS.forEach((j) => { if (text.includes(j)) flaggedJurisdictions.add(j); });
    });

    return [new Evidence({
      sourceTool: 'jurisdiction_risk',
      riskArea: 'aml_jurisdiction',
      finding: `${hits.length} transaction(s) reference high-risk jurisdictions (${Array.from(flaggedJurisdictions).join(', ')}) — elevated AML / FCPA exposure.`,
      severity: 'high',
      confidence: 0.65,
      supportingData: { count: hits.length, jurisdictions: Array.from(flaggedJurisdictions) }
    })];
  }

  // ---------------------------------------------------------------------
  // 7. Expense / margin anomaly (SG&A, gross margin swings)
  // ---------------------------------------------------------------------
  function marginAnalysis(data) {
    const years = data.years;
    if (years.length < 2) {
      return [new Evidence({
        sourceTool: 'margin', riskArea: 'earnings_quality',
        finding: 'Margin trend analysis requires ≥2 years of data.',
        severity: 'low', confidence: 0.2
      })];
    }
    const t = years[years.length - 1];
    const p = years[years.length - 2];
    const gmT = safeDiv(t.revenue - t.cogs, t.revenue);
    const gmP = safeDiv(p.revenue - p.cogs, p.revenue);
    const delta = gmT - gmP;
    const anomalous = Math.abs(delta) > 0.05;

    return [new Evidence({
      sourceTool: 'margin',
      riskArea: 'earnings_quality',
      finding: anomalous
        ? `Gross margin shifted from ${pct(gmP)} to ${pct(gmT)} (${delta > 0 ? '+' : ''}${round(delta * 100, 1)}pp) — unusually large swing worth substantiating against cost/pricing drivers.`
        : `Gross margin stable at ~${pct(gmT)} (prior year ${pct(gmP)}).`,
      severity: anomalous ? 'medium' : 'low',
      confidence: anomalous ? 0.55 : 0.3,
      supportingData: { grossMarginCurrent: round(gmT, 4), grossMarginPrior: round(gmP, 4), deltaPp: round(delta * 100, 2) }
    })];
  }

  // ---------------------------------------------------------------------
  // 8. Duplicate payment / invoice detection (Purchases & Payments cycle)
  //    Composite-key hashing: same counterparty + same amount within a
  //    short date window is the classic duplicate-payment fingerprint
  //    (accidental double-pay, or deliberate skimming/kickback scheme).
  // ---------------------------------------------------------------------
  function duplicateDetection(data) {
    const txns = (data.transactions || []).filter((t) => t.amount && t.date);
    if (txns.length < 2) {
      return [new Evidence({
        sourceTool: 'duplicate_detection', riskArea: 'purchases_payments',
        finding: 'Duplicate-payment scan requires ≥2 dated transactions — insufficient data.',
        severity: 'low', confidence: 0.2, supportingData: { count: txns.length }
      })];
    }

    const DATE_WINDOW_DAYS = 5;
    const sorted = [...txns].sort((a, b) => new Date(a.date) - new Date(b.date));
    const groups = new Map(); // "counterparty|amount" -> [txns within window, chained]
    const pairs = [];

    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const a = sorted[i], b = sorted[j];
        const dayGap = Math.abs((new Date(b.date) - new Date(a.date)) / 86400000);
        if (dayGap > DATE_WINDOW_DAYS) break; // sorted by date — no later j can be closer
        const sameAmount = Math.abs(a.amount) === Math.abs(b.amount);
        const sameCounterparty = normalizeName(a.counterparty) === normalizeName(b.counterparty) && normalizeName(a.counterparty) !== '';
        if (sameAmount && sameCounterparty) {
          pairs.push({ a, b, dayGap });
        }
      }
    }

    if (pairs.length === 0) {
      return [new Evidence({
        sourceTool: 'duplicate_detection', riskArea: 'purchases_payments',
        finding: `No duplicate same-amount/same-payee payments found within a ${DATE_WINDOW_DAYS}-day window across ${txns.length} transactions.`,
        severity: 'low', confidence: 0.3, supportingData: { transactionCount: txns.length }
      })];
    }

    const totalDuplicated = pairs.reduce((s, p) => s + Math.abs(p.a.amount), 0);
    const sample = pairs.slice(0, 5).map((p) => ({
      counterparty: p.a.counterparty, amount: round(p.a.amount, 2), dates: [p.a.date, p.b.date], dayGap: round(p.dayGap, 1)
    }));

    return [new Evidence({
      sourceTool: 'duplicate_detection',
      riskArea: 'purchases_payments',
      finding: `${pairs.length} likely duplicate payment pair(s) detected (same payee, same amount, within ${DATE_WINDOW_DAYS} days) totaling ~${fmtMoney(totalDuplicated, data.currency)} — consistent with double-payment error or deliberate duplicate-invoice fraud.`,
      severity: pairs.length >= 3 ? 'high' : 'medium',
      confidence: pairs.length >= 3 ? 0.68 : 0.5,
      supportingData: { pairCount: pairs.length, totalDuplicatedAmount: round(totalDuplicated, 2), sample }
    })];
  }

  function normalizeName(s) { return String(s || '').trim().toLowerCase().replace(/\s+/g, ' '); }

  // ---------------------------------------------------------------------
  // 9. Statistical outlier detection on transaction amounts
  //    Z-score + IQR (Tukey fences) — either method flags a candidate;
  //    items flagged by BOTH are elevated to high severity.
  // ---------------------------------------------------------------------
  function statisticalOutliers(data) {
    const txns = (data.transactions || []).filter((t) => isFinite(t.amount));
    if (txns.length < 8) {
      return [new Evidence({
        sourceTool: 'statistical_outliers', riskArea: 'transaction_integrity',
        finding: 'Outlier analysis requires ≥8 transactions for a meaningful distribution — insufficient data.',
        severity: 'low', confidence: 0.2, supportingData: { count: txns.length }
      })];
    }

    const amounts = txns.map((t) => Math.abs(t.amount));
    const n = amounts.length;
    const mean = amounts.reduce((s, v) => s + v, 0) / n;
    const variance = amounts.reduce((s, v) => s + (v - mean) ** 2, 0) / n;
    const stdDev = Math.sqrt(variance);

    const sortedAmounts = [...amounts].sort((a, b) => a - b);
    const q1 = quantile(sortedAmounts, 0.25);
    const q3 = quantile(sortedAmounts, 0.75);
    const iqr = q3 - q1;
    const lowFence = q1 - 1.5 * iqr;
    const highFence = q3 + 1.5 * iqr;

    const flagged = [];
    txns.forEach((t) => {
      const abs = Math.abs(t.amount);
      const z = stdDev > 0 ? (abs - mean) / stdDev : 0;
      const zFlag = Math.abs(z) > 3;
      const iqrFlag = abs < lowFence || abs > highFence;
      if (zFlag || iqrFlag) {
        flagged.push({
          id: t.id, date: t.date, counterparty: t.counterparty, amount: round(t.amount, 2),
          zScore: round(z, 2), bothMethods: zFlag && iqrFlag
        });
      }
    });

    if (flagged.length === 0) {
      return [new Evidence({
        sourceTool: 'statistical_outliers', riskArea: 'transaction_integrity',
        finding: `No statistically anomalous transaction amounts found across ${n} transactions (|Z| ≤ 3, within Tukey IQR fences).`,
        severity: 'low', confidence: 0.35, supportingData: { transactionCount: n, mean: round(mean, 2), stdDev: round(stdDev, 2) }
      })];
    }

    const highConfidence = flagged.filter((f) => f.bothMethods);
    const rate = flagged.length / n;
    const severity = highConfidence.length > 0 && rate < 0.1 ? 'high' : rate >= 0.15 ? 'medium' : 'medium';

    return [new Evidence({
      sourceTool: 'statistical_outliers',
      riskArea: 'transaction_integrity',
      finding: `${flagged.length} statistically anomalous transaction(s) (${pct(rate)} of ledger) detected via Z-score/IQR — ${highConfidence.length} confirmed by both methods and warrant manual review.`,
      severity,
      confidence: highConfidence.length > 0 ? 0.62 : 0.48,
      supportingData: {
        transactionCount: n, flaggedCount: flagged.length, bothMethodsCount: highConfidence.length,
        mean: round(mean, 2), stdDev: round(stdDev, 2), iqrLowFence: round(lowFence, 2), iqrHighFence: round(highFence, 2),
        sample: flagged.sort((a, b) => Math.abs(b.zScore) - Math.abs(a.zScore)).slice(0, 8)
      }
    })];
  }

  function quantile(sortedArr, q) {
    const pos = (sortedArr.length - 1) * q;
    const base = Math.floor(pos);
    const rest = pos - base;
    return sortedArr[base + 1] !== undefined
      ? sortedArr[base] + rest * (sortedArr[base + 1] - sortedArr[base])
      : sortedArr[base];
  }

  // ---------------------------------------------------------------------
  // 10. Liquidity / leverage / efficiency ratio analysis
  //     Classic analytical-procedures ratio set (SAS 99 "think like a
  //     fraudster" analytical review), trended year-over-year where
  //     ≥2 years are available.
  // ---------------------------------------------------------------------
  function liquidityRatios(data) {
    const years = data.years;
    if (!years.length) {
      return [new Evidence({
        sourceTool: 'liquidity_ratios', riskArea: 'financial_health',
        finding: 'Ratio analysis requires at least 1 year of financials.',
        severity: 'low', confidence: 0.2
      })];
    }
    const t = years[years.length - 1];
    const p = years.length >= 2 ? years[years.length - 2] : null;

    const currentRatio = safeDiv(t.currentAssets, t.currentLiabilities);
    const quickRatio = isFinite(t.inventory)
      ? safeDiv(t.currentAssets - t.inventory, t.currentLiabilities)
      : NaN;
    const bookEquity = t.totalAssets - t.totalLiabilities;
    const debtToEquity = safeDiv(t.totalLiabilities, bookEquity);
    const assetTurnover = safeDiv(t.revenue, t.totalAssets);
    const receivablesTurnover = safeDiv(t.revenue, t.receivables);

    const evidence = [];
    const flags = [];
    if (isFinite(currentRatio) && currentRatio < 1) flags.push(`current ratio ${round(currentRatio, 2)} (<1.0 — current liabilities exceed current assets)`);
    if (isFinite(debtToEquity) && debtToEquity > 2) flags.push(`debt-to-equity ${round(debtToEquity, 2)} (highly leveraged)`);
    if (isFinite(quickRatio) && quickRatio < 0.5) flags.push(`quick ratio ${round(quickRatio, 2)} (weak immediate liquidity)`);

    let trendNote = '';
    if (p) {
      const priorCurrentRatio = safeDiv(p.currentAssets, p.currentLiabilities);
      if (isFinite(currentRatio) && isFinite(priorCurrentRatio) && priorCurrentRatio - currentRatio > 0.3) {
        flags.push(`current ratio deteriorated from ${round(priorCurrentRatio, 2)} to ${round(currentRatio, 2)} year-over-year`);
      }
      trendNote = ` (prior year current ratio ${round(priorCurrentRatio, 2)}).`;
    }

    const material = flags.length > 0;
    evidence.push(new Evidence({
      sourceTool: 'liquidity_ratios',
      riskArea: 'financial_health',
      finding: material
        ? `Liquidity/leverage ratios show weakness: ${flags.join('; ')}.${trendNote}`
        : `Liquidity and leverage ratios within normal ranges — current ratio ${isFinite(currentRatio) ? round(currentRatio, 2) : 'n/a'}, debt-to-equity ${isFinite(debtToEquity) ? round(debtToEquity, 2) : 'n/a'}.${trendNote}`,
      severity: material ? (flags.length >= 2 ? 'high' : 'medium') : 'low',
      confidence: material ? 0.55 : 0.35,
      supportingData: {
        year: t.year,
        currentRatio: isFinite(currentRatio) ? round(currentRatio, 3) : null,
        quickRatio: isFinite(quickRatio) ? round(quickRatio, 3) : null,
        debtToEquity: isFinite(debtToEquity) ? round(debtToEquity, 3) : null,
        assetTurnover: isFinite(assetTurnover) ? round(assetTurnover, 3) : null,
        receivablesTurnover: isFinite(receivablesTurnover) ? round(receivablesTurnover, 3) : null
      }
    }));

    return evidence;
  }

  // ---------------------------------------------------------------------
  // 11. Payroll cycle fraud scan (Personnel & Payroll cycle)
  //     Ghost-employee indicators: duplicate SSN / bank account across
  //     otherwise-distinct employee records, and terminated employees
  //     with no termination date reconciliation.
  //     Expects optional data.payroll: [{ employeeId, name, department,
  //       salary, hireDate, terminationDate, bankAccount, ssn, address }]
  // ---------------------------------------------------------------------
  function payrollFraudScan(data) {
    const payroll = data.payroll || [];
    if (payroll.length === 0) {
      return [new Evidence({
        sourceTool: 'payroll_fraud', riskArea: 'personnel_payroll',
        finding: 'No payroll/employee master data supplied — payroll cycle tests skipped.',
        severity: 'low', confidence: 0.15, supportingData: { count: 0 }
      })];
    }

    const evidence = [];
    const bySsn = groupBy(payroll.filter((e) => e.ssn), (e) => String(e.ssn).trim());
    const byBank = groupBy(payroll.filter((e) => e.bankAccount), (e) => String(e.bankAccount).trim());

    const dupSsn = Object.values(bySsn).filter((g) => g.length > 1);
    const dupBank = Object.values(byBank).filter((g) => g.length > 1);

    if (dupSsn.length > 0) {
      const names = dupSsn.flatMap((g) => g.map((e) => e.name)).slice(0, 10);
      evidence.push(new Evidence({
        sourceTool: 'payroll_ghost_ssn',
        riskArea: 'personnel_payroll',
        finding: `${dupSsn.length} SSN(s) shared across ${dupSsn.reduce((s, g) => s + g.length, 0)} employee records (e.g. ${names.slice(0, 4).join(', ')}) — classic ghost-employee fingerprint.`,
        severity: 'critical',
        confidence: 0.75,
        supportingData: { duplicateGroups: dupSsn.length, employees: names }
      }));
    }

    if (dupBank.length > 0) {
      const names = dupBank.flatMap((g) => g.map((e) => e.name)).slice(0, 10);
      evidence.push(new Evidence({
        sourceTool: 'payroll_shared_bank',
        riskArea: 'personnel_payroll',
        finding: `${dupBank.length} bank account(s) shared across ${dupBank.reduce((s, g) => s + g.length, 0)} employee records (e.g. ${names.slice(0, 4).join(', ')}) — payments may be routing to a single controlling party.`,
        severity: 'high',
        confidence: 0.65,
        supportingData: { duplicateGroups: dupBank.length, employees: names }
      }));
    }

    const today = new Date();
    const paidAfterTermination = payroll.filter((e) => {
      if (!e.terminationDate) return false;
      const term = new Date(e.terminationDate);
      return isFinite(term.getTime()) && term < today && e.status !== 'terminated_removed';
    });
    if (paidAfterTermination.length > 0) {
      evidence.push(new Evidence({
        sourceTool: 'payroll_terminated_active',
        riskArea: 'personnel_payroll',
        finding: `${paidAfterTermination.length} employee(s) show a termination date in the past but remain in the active payroll extract (e.g. ${paidAfterTermination.slice(0, 4).map((e) => e.name).join(', ')}) — verify they were removed from the pay run.`,
        severity: 'high',
        confidence: 0.6,
        supportingData: { count: paidAfterTermination.length, employees: paidAfterTermination.slice(0, 10).map((e) => e.name) }
      }));
    }

    const missingIdentity = payroll.filter((e) => !e.ssn && !e.address);
    if (missingIdentity.length > 0) {
      evidence.push(new Evidence({
        sourceTool: 'payroll_missing_identity',
        riskArea: 'personnel_payroll',
        finding: `${missingIdentity.length} employee record(s) lack both SSN and address — insufficient identity verification for payroll disbursement.`,
        severity: 'medium',
        confidence: 0.45,
        supportingData: { count: missingIdentity.length }
      }));
    }

    if (evidence.length === 0) {
      evidence.push(new Evidence({
        sourceTool: 'payroll_fraud', riskArea: 'personnel_payroll',
        finding: `No ghost-employee indicators (duplicate SSN/bank account, stale terminations, missing identity) found across ${payroll.length} payroll record(s).`,
        severity: 'low', confidence: 0.35, supportingData: { count: payroll.length }
      }));
    }
    return evidence;
  }

  function groupBy(arr, keyFn) {
    const out = {};
    arr.forEach((item) => {
      const k = keyFn(item);
      (out[k] = out[k] || []).push(item);
    });
    return out;
  }

  // ---------------------------------------------------------------------
  // 12. Temporal anomaly scan — weekend/holiday postings & end-of-period
  //     spikes (classic manual-override / cutoff-manipulation signatures).
  // ---------------------------------------------------------------------
  const US_FIXED_HOLIDAYS = ['01-01', '07-04', '12-25']; // month-day, deliberately conservative set

  function temporalAnomalyScan(data) {
    const txns = (data.transactions || []).filter((t) => t.date);
    if (txns.length < 15) {
      return [new Evidence({
        sourceTool: 'temporal_anomaly', riskArea: 'transaction_integrity',
        finding: 'Temporal anomaly scan requires ≥15 dated transactions — insufficient data.',
        severity: 'low', confidence: 0.2, supportingData: { count: txns.length }
      })];
    }

    const dated = txns.map((t) => ({ t, d: new Date(t.date) })).filter((x) => isFinite(x.d.getTime()));
    const weekend = dated.filter((x) => { const day = x.d.getUTCDay(); return day === 0 || day === 6; });
    const holiday = dated.filter((x) => US_FIXED_HOLIDAYS.includes(x.d.toISOString().slice(5, 10)));

    // End-of-period: last 3 calendar days of any month, grouped to compare
    // that window's transaction volume against the month's daily average.
    const byMonth = groupBy(dated, (x) => `${x.d.getUTCFullYear()}-${x.d.getUTCMonth()}`);
    const eopSpikeMonths = [];
    Object.entries(byMonth).forEach(([month, items]) => {
      if (items.length < 5) return;
      const lastDayOfMonth = new Date(Date.UTC(items[0].d.getUTCFullYear(), items[0].d.getUTCMonth() + 1, 0)).getUTCDate();
      const eopCount = items.filter((x) => lastDayOfMonth - x.d.getUTCDate() < 3).length;
      const dailyAvg = items.length / lastDayOfMonth;
      if (eopCount > dailyAvg * 3 * 2.5) { // eop window (3 days) should hold ~3x daily avg normally; flag if >2.5x that
        eopSpikeMonths.push({ month, eopCount, monthTotal: items.length });
      }
    });

    const evidence = [];
    // Baseline: 2 of every 7 calendar days are a weekend (~28.6%), so any
    // ledger with dates spread roughly uniformly across the year will show
    // a weekend rate near that by chance alone. Only flag a rate that is
    // materially above that natural baseline — a plain percentage cutoff
    // below ~40% would false-positive on ordinary, non-anomalous data.
    const WEEKEND_BASELINE = 2 / 7;
    const weekendRate = weekend.length / dated.length;
    if (weekendRate > WEEKEND_BASELINE + 0.15) {
      const high = weekendRate > WEEKEND_BASELINE + 0.3;
      evidence.push(new Evidence({
        sourceTool: 'temporal_weekend',
        riskArea: 'transaction_integrity',
        finding: `${weekend.length} transaction(s) (${pct(weekendRate)}) posted on a weekend — materially above the ~28.6% expected by chance, and worth verifying against manual-override/journal-entry logs.`,
        severity: high ? 'high' : 'medium',
        confidence: high ? 0.58 : 0.42,
        supportingData: { weekendCount: weekend.length, totalCount: dated.length, rate: round(weekendRate, 3), expectedBaseline: round(WEEKEND_BASELINE, 3) }
      }));
    }
    if (holiday.length > 0) {
      evidence.push(new Evidence({
        sourceTool: 'temporal_holiday',
        riskArea: 'transaction_integrity',
        finding: `${holiday.length} transaction(s) posted on a recognized holiday — unusual timing warranting review of who initiated/approved them.`,
        severity: 'medium',
        confidence: 0.5,
        supportingData: { count: holiday.length }
      }));
    }
    if (eopSpikeMonths.length > 0) {
      evidence.push(new Evidence({
        sourceTool: 'temporal_eop_spike',
        riskArea: 'transaction_integrity',
        finding: `${eopSpikeMonths.length} month(s) show a disproportionate transaction spike in the final 3 days of the period (e.g. ${eopSpikeMonths[0].eopCount} of ${eopSpikeMonths[0].monthTotal} txns) — consistent with cutoff manipulation or period-end revenue/expense stuffing.`,
        severity: 'high',
        confidence: 0.6,
        supportingData: { flaggedMonths: eopSpikeMonths.length, sample: eopSpikeMonths.slice(0, 6) }
      }));
    }

    if (evidence.length === 0) {
      evidence.push(new Evidence({
        sourceTool: 'temporal_anomaly', riskArea: 'transaction_integrity',
        finding: `No material weekend/holiday/period-end timing anomalies found across ${dated.length} dated transactions.`,
        severity: 'low', confidence: 0.3, supportingData: { count: dated.length }
      }));
    }
    return evidence;
  }

  // ---------------------------------------------------------------------
  // 13. Capital Expenditures cycle scan (the 5th accounting cycle: capital
  //     acquisition/financing — debt, equity, interest, dividends). Flags
  //     debt growing faster than the operations that would service it,
  //     leverage relative to earnings capacity, distributions funded by
  //     borrowing rather than earnings, and financing-related transactions
  //     routed through related parties or informal documentation.
  // ---------------------------------------------------------------------
  const FINANCING_KEYWORDS = ['loan', 'note payable', 'line of credit', 'mortgage', 'bond', 'capital contribution', 'dividend', 'distribution', 'debenture', 'credit facility'];

  function capitalExpendituresAnalysis(data) {
    const years = data.years;
    const evidence = [];

    if (years.length < 1) {
      return [new Evidence({
        sourceTool: 'capital_expenditures', riskArea: 'capital_expenditures',
        finding: 'Capital expenditures cycle analysis requires at least 1 year of financials.',
        severity: 'low', confidence: 0.2
      })];
    }

    const t = years[years.length - 1];
    const p = years.length >= 2 ? years[years.length - 2] : null;

    if (p) {
      // Leverage/serviceability: debt relative to earnings capacity (EBIT + D&A
      // as a proxy for EBITDA — the classic "how many years of cash-generating
      // capacity would it take to retire this debt" leverage multiple).
      const ebitda = t.ebit + (t.depreciation || 0);
      const debtToEbitda = safeDiv(t.ltDebt, ebitda);
      const debtGrowth = safeDiv(t.ltDebt - p.ltDebt, p.ltDebt);
      const assetGrowth = safeDiv(t.totalAssets - p.totalAssets, p.totalAssets);
      const revGrowth = safeDiv(t.revenue - p.revenue, p.revenue);
      const debtOutpacing = isFinite(debtGrowth) && isFinite(revGrowth) && debtGrowth - revGrowth > 0.3;
      const leverageHigh = isFinite(debtToEbitda) && debtToEbitda > 4;

      if (debtOutpacing || leverageHigh) {
        const parts = [];
        if (leverageHigh) parts.push(`long-term debt is ${round(debtToEbitda, 1)}x EBITDA-equivalent earnings capacity (>4x is elevated)`);
        if (debtOutpacing) parts.push(`long-term debt grew ${pct(debtGrowth)} vs. revenue growth of ${pct(revGrowth)} — borrowing materially outpacing the operations that would service it`);
        evidence.push(new Evidence({
          sourceTool: 'capex_leverage',
          riskArea: 'capital_expenditures',
          finding: `${parts.join('; ')} — worth verifying the borrowed funds were used for their stated/authorized purpose rather than to mask operating shortfalls (per the classic over-extension pattern in financing-cycle fraud).`,
          severity: leverageHigh && debtOutpacing ? 'high' : 'medium',
          confidence: leverageHigh && debtOutpacing ? 0.58 : 0.45,
          supportingData: {
            debtToEbitda: isFinite(debtToEbitda) ? round(debtToEbitda, 2) : null,
            debtGrowth: isFinite(debtGrowth) ? round(debtGrowth, 4) : null,
            assetGrowth: isFinite(assetGrowth) ? round(assetGrowth, 4) : null,
            revenueGrowth: isFinite(revGrowth) ? round(revGrowth, 4) : null,
            year: t.year
          }
        }));
      }

      // Distributions funded by borrowing: retained earnings fell by more than
      // net income would explain (i.e. large implied dividends/distributions)
      // in the same year debt rose — classic "borrowing to fund payouts."
      const impliedDistributions = p.retainedEarnings + t.netIncome - t.retainedEarnings;
      const distributionsHeavy = isFinite(impliedDistributions) && t.netIncome > 0 && impliedDistributions > t.netIncome * 0.5;
      if (distributionsHeavy && isFinite(debtGrowth) && debtGrowth > 0.1) {
        evidence.push(new Evidence({
          sourceTool: 'capex_distributions',
          riskArea: 'capital_expenditures',
          finding: `Implied distributions/dividends of ~${fmtMoney(impliedDistributions, data.currency)} (${pct(safeDiv(impliedDistributions, t.netIncome))} of net income) occurred in the same year long-term debt grew ${pct(debtGrowth)} — consistent with distributions funded by borrowing rather than earnings.`,
          severity: 'medium',
          confidence: 0.5,
          supportingData: { impliedDistributions: round(impliedDistributions, 2), netIncome: round(t.netIncome, 2), debtGrowth: round(debtGrowth, 4), year: t.year }
        }));
      }
    }

    // Ledger scan: financing-related transactions with related parties or thin documentation.
    const txns = data.transactions || [];
    const financingTxns = txns.filter((tx) => {
      const text = `${tx.description || ''}`.toLowerCase();
      return FINANCING_KEYWORDS.some((k) => text.includes(k));
    });
    const relatedFinancingTxns = financingTxns.filter((tx) => tx.isRelatedParty);
    if (relatedFinancingTxns.length > 0) {
      const total = relatedFinancingTxns.reduce((s, tx) => s + Math.abs(tx.amount), 0);
      evidence.push(new Evidence({
        sourceTool: 'capex_related_financing',
        riskArea: 'capital_expenditures',
        finding: `${relatedFinancingTxns.length} financing-related transaction(s) (loans, notes, capital contributions, dividends) totaling ${fmtMoney(total, data.currency)} routed through related parties — capital transactions warrant board/lender authorization documentation, not just related-party disclosure.`,
        severity: relatedFinancingTxns.length >= 3 ? 'high' : 'medium',
        confidence: relatedFinancingTxns.length >= 3 ? 0.55 : 0.4,
        supportingData: { count: relatedFinancingTxns.length, totalAmount: round(total, 2) }
      }));
    }

    if (evidence.length === 0) {
      evidence.push(new Evidence({
        sourceTool: 'capital_expenditures', riskArea: 'capital_expenditures',
        finding: 'No material leverage, distribution, or related-party financing red flags found in the capital expenditures (financing) cycle.',
        severity: 'low', confidence: 0.3
      }));
    }
    return evidence;
  }

  // ---------------------------------------------------------------------
  // Tool registry — keyed by the string used in InvestigationStep.tool
  // ---------------------------------------------------------------------
  global.ForensicTools = {
    registry: {
      beneish: { label: 'Beneish M-Score (earnings manipulation)', fn: beneishMScore, riskAreas: ['revenue_recognition', 'earnings_quality'] },
      altman: { label: 'Altman Z-Score (going concern)', fn: altmanZScore, riskAreas: ['going_concern'] },
      benford: { label: "Benford's Law (digit anomaly)", fn: benfordsLaw, riskAreas: ['transaction_integrity'] },
      receivables: { label: 'Receivables & DSO trend', fn: receivablesAnalysis, riskAreas: ['revenue_recognition'] },
      related_party: { label: 'Related-party & circular-flow scan', fn: relatedPartyAnalysis, riskAreas: ['related_parties'] },
      jurisdiction_risk: { label: 'High-risk jurisdiction scan', fn: jurisdictionRiskAnalysis, riskAreas: ['aml_jurisdiction'] },
      margin: { label: 'Gross margin trend analysis', fn: marginAnalysis, riskAreas: ['earnings_quality'] },
      duplicate_detection: { label: 'Duplicate payment/invoice detection', fn: duplicateDetection, riskAreas: ['purchases_payments'] },
      statistical_outliers: { label: 'Statistical outlier scan (Z-score/IQR)', fn: statisticalOutliers, riskAreas: ['transaction_integrity'] },
      liquidity_ratios: { label: 'Liquidity, leverage & efficiency ratios', fn: liquidityRatios, riskAreas: ['financial_health'] },
      payroll_fraud: { label: 'Payroll cycle fraud scan (ghost employees)', fn: payrollFraudScan, riskAreas: ['personnel_payroll'] },
      temporal_anomaly: { label: 'Temporal anomaly scan (weekend/holiday/period-end)', fn: temporalAnomalyScan, riskAreas: ['transaction_integrity'] },
      network_analysis: { label: 'Relationship-network analysis (degree/density/connectivity)', fn: networkAnalysis, riskAreas: ['related_parties'] },
      capital_expenditures: { label: 'Capital expenditures cycle scan (leverage/financing)', fn: capitalExpendituresAnalysis, riskAreas: ['capital_expenditures'] }
    },
    run(toolKey, data, params) {
      const tool = this.registry[toolKey];
      if (!tool) throw new Error(`Unknown tool: ${toolKey}`);
      return tool.fn(data, params || {});
    }
  };
})(window);
