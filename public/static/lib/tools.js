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
      margin: { label: 'Gross margin trend analysis', fn: marginAnalysis, riskAreas: ['earnings_quality'] }
    },
    run(toolKey, data, params) {
      const tool = this.registry[toolKey];
      if (!tool) throw new Error(`Unknown tool: ${toolKey}`);
      return tool.fn(data, params || {});
    }
  };
})(window);
