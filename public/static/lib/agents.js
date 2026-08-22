/**
 * ForensicIQ Pro v5.0 — Planner / Executor / Critic Agents + Orchestrator
 * ---------------------------------------------------------------------------
 * Implements the reflexion loop: Diagnose -> Execute -> Critique -> Replan
 * with observable reasoning (every decision emitted through the `log` hook),
 * corroboration-aware confidence, and explicit escalation triggers.
 */
(function (global) {
  'use strict';

  const { InvestigationPlan, InvestigationStep, CritiqueResult, nextId } = global.ForensicModels;
  const ForensicTools = global.ForensicTools;

  const CONFIDENCE_DONE_THRESHOLD = 0.80;
  const CONFIDENCE_ESCALATE_THRESHOLD = 0.60;
  const MAX_ITERATIONS = 3;

  // --------------------------------------------------------------------
  // Memory Store — talks to the D1-backed /api/memory/* endpoints.
  // Falls back to an in-memory/localStorage cache if the network call fails,
  // so the app degrades gracefully (e.g. running purely client-side, offline).
  // --------------------------------------------------------------------
  class MemoryStore {
    async querySimilarCases(industry, riskAreas, limit = 5) {
      try {
        const params = new URLSearchParams({
          industry: industry || '',
          risk_area: (riskAreas && riskAreas[0]) || '',
          limit: String(limit)
        });
        const res = await fetch(`/api/memory/similar?${params.toString()}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        return json.cases || [];
      } catch (e) {
        return this._localFallback(industry);
      }
    }

    async saveCase(record) {
      try {
        const res = await fetch('/api/memory/cases', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(record)
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return true;
      } catch (e) {
        this._localSave(record);
        return false;
      }
    }

    _localFallback(industry) {
      try {
        const all = JSON.parse(localStorage.getItem('forensiciq_case_memory') || '[]');
        return all.filter((c) => c.industry === industry).slice(0, 5);
      } catch (e) { return []; }
    }

    _localSave(record) {
      try {
        const all = JSON.parse(localStorage.getItem('forensiciq_case_memory') || '[]');
        all.unshift(record);
        localStorage.setItem('forensiciq_case_memory', JSON.stringify(all.slice(0, 50)));
      } catch (e) { /* ignore quota errors */ }
    }
  }

  // --------------------------------------------------------------------
  // Planner Agent
  // --------------------------------------------------------------------
  class PlannerAgent {
    constructor(memory, log) {
      this.memory = memory;
      this.log = log || (() => {});
      this.plansGenerated = 0;
    }

    /**
     * Build the initial InvestigationPlan from triage results.
     * @param {Object} triage - map of toolKey -> Evidence[] from a quick pre-scan
     */
    async createPlan(caseId, entityName, industry, riskAreas, triage, data) {
      this.log('Planner', `Querying case memory for industry="${industry}"...`, 'info');
      const similarCases = await this.memory.querySimilarCases(industry, riskAreas, 5);
      if (similarCases.length) {
        this.log('Planner', `Found ${similarCases.length} similar prior case(s) — informing plan weighting.`, 'info');
      } else {
        this.log('Planner', 'No similar prior cases in memory — planning from triage alone.', 'info');
      }

      const plan = new InvestigationPlan(caseId, entityName, industry, riskAreas);

      // Core steps always run — cheap and high-signal.
      const coreTools = ['beneish', 'altman', 'margin', 'liquidity_ratios'];
      coreTools.forEach((tool) => {
        plan.addStep(new InvestigationStep({
          tool, label: ForensicTools.registry[tool].label, riskArea: ForensicTools.registry[tool].riskAreas[0]
        }));
      });

      // Conditional steps based on triage flags and available data.
      const flaggedTriage = Object.entries(triage || {}).filter(([, evs]) => evs.some((e) => e.severity === 'high' || e.severity === 'critical'));
      const wantsReceivables = flaggedTriage.some(([k]) => k === 'beneish') || riskAreas.includes('revenue_recognition');
      if (wantsReceivables) {
        plan.addStep(new InvestigationStep({ tool: 'receivables', label: ForensicTools.registry.receivables.label, riskArea: 'revenue_recognition' }));
      }

      plan.addStep(new InvestigationStep({ tool: 'benford', label: ForensicTools.registry.benford.label, riskArea: 'transaction_integrity' }));
      plan.addStep(new InvestigationStep({ tool: 'related_party', label: ForensicTools.registry.related_party.label, riskArea: 'related_parties' }));
      plan.addStep(new InvestigationStep({ tool: 'network_analysis', label: ForensicTools.registry.network_analysis.label, riskArea: 'related_parties' }));
      plan.addStep(new InvestigationStep({ tool: 'jurisdiction_risk', label: ForensicTools.registry.jurisdiction_risk.label, riskArea: 'aml_jurisdiction' }));
      plan.addStep(new InvestigationStep({ tool: 'duplicate_detection', label: ForensicTools.registry.duplicate_detection.label, riskArea: 'purchases_payments' }));
      plan.addStep(new InvestigationStep({ tool: 'statistical_outliers', label: ForensicTools.registry.statistical_outliers.label, riskArea: 'transaction_integrity' }));
      plan.addStep(new InvestigationStep({ tool: 'temporal_anomaly', label: ForensicTools.registry.temporal_anomaly.label, riskArea: 'transaction_integrity' }));
      plan.addStep(new InvestigationStep({ tool: 'capital_expenditures', label: ForensicTools.registry.capital_expenditures.label, riskArea: 'capital_expenditures' }));
      if ((data && data.payroll && data.payroll.length) || riskAreas.includes('personnel_payroll')) {
        plan.addStep(new InvestigationStep({ tool: 'payroll_fraud', label: ForensicTools.registry.payroll_fraud.label, riskArea: 'personnel_payroll' }));
      }

      // Prior-case memory nudges priority ordering (learning signal), boosting
      // risk areas that historically corroborated for this industry.
      if (similarCases.length) {
        const priorRiskAreaHits = {};
        similarCases.forEach((c) => (c.risk_areas || []).forEach((ra) => { priorRiskAreaHits[ra] = (priorRiskAreaHits[ra] || 0) + 1; }));
        plan.steps.sort((a, b) => (priorRiskAreaHits[b.riskArea] || 0) - (priorRiskAreaHits[a.riskArea] || 0));
      }

      this.plansGenerated += 1;
      this.log('Planner', `Generated initial plan with ${plan.steps.length} steps across risk areas: ${riskAreas.join(', ') || 'general'}.`, 'success');
      return plan;
    }

    /** Replan: add targeted follow-up steps based on strong evidence found so far. */
    async replan(plan, strongEvidence) {
      const added = [];
      const areasCovered = new Set(strongEvidence.map((e) => e.riskArea));

      if (areasCovered.has('revenue_recognition') && !plan.steps.some((s) => s.tool === 'receivables' && s.status !== 'pending')) {
        // already covered — instead deepen with a second-pass DSO/related-party cross-check
      }
      if (areasCovered.has('related_parties') && !plan.steps.some((s) => s.tool === 'jurisdiction_risk')) {
        added.push(plan.addStep(new InvestigationStep({ tool: 'jurisdiction_risk', label: ForensicTools.registry.jurisdiction_risk.label, riskArea: 'aml_jurisdiction' })));
      }
      if (areasCovered.has('earnings_quality') && !plan.steps.some((s) => s.tool === 'receivables')) {
        added.push(plan.addStep(new InvestigationStep({ tool: 'receivables', label: `${ForensicTools.registry.receivables.label} (follow-up)`, riskArea: 'revenue_recognition' })));
      }

      plan.iteration += 1;
      if (added.length === 0) {
        // No genuinely new follow-up step exists for the current evidence — every
        // tool that could corroborate these risk areas has already run. Re-running
        // an identical tool on identical, unchanged data would only produce a
        // duplicate Evidence entry (same finding, same confidence), which inflates
        // "corroboration" without adding real signal. Instead we deliberately add
        // NOTHING and let the reflexion loop advance on its existing evidence: the
        // Critic will re-evaluate on the next pass and, per the documented
        // escalation policy ("max iterations reached without hitting the 80%
        // confidence threshold"), naturally escalate for human review once
        // MAX_ITERATIONS is reached — rather than fabricating false confirmation.
        this.log('Planner', `Replan iteration ${plan.iteration}: no new corroborating tool available for [${Array.from(areasCovered).join(', ')}] — no follow-up step added; will escalate if confidence does not improve by max iterations.`, 'warn');
      } else {
        this.log('Planner', `Replan iteration ${plan.iteration}: added ${added.length} follow-up step(s) targeting [${Array.from(areasCovered).join(', ')}].`, 'info');
      }
      return plan;
    }
  }

  // --------------------------------------------------------------------
  // Executor Agent
  // --------------------------------------------------------------------
  class ExecutorAgent {
    constructor(log) {
      this.log = log || (() => {});
      this.stepsExecuted = 0;
    }

    async executePlan(plan, data, onStepUpdate) {
      let ready = plan.getReadySteps();
      let guard = 0;
      while (ready.length > 0 && guard < 50) {
        guard += 1;
        for (const step of ready) {
          await this._runStep(plan, step, data, onStepUpdate);
        }
        ready = plan.getReadySteps();
      }
      return plan;
    }

    async _runStep(plan, step, data, onStepUpdate) {
      step.status = 'running';
      step.startedAt = performance.now();
      onStepUpdate && onStepUpdate(step);
      this.log('Executor', `Running "${step.label}"...`, 'info');

      // Small artificial delay so the UI can visibly show progress —
      // real computation below is synchronous and fast.
      await sleep(250 + Math.random() * 350);

      try {
        const evidenceList = ForensicTools.run(step.tool, data, step.params);
        evidenceList.forEach((ev) => {
          plan.recordEvidence(ev);
          step.evidenceIds.push(ev.id);
        });
        step.status = 'completed';
        this.stepsExecuted += 1;
        this.log('Executor', `"${step.label}" completed — ${evidenceList.length} evidence item(s) recorded.`, 'success');
      } catch (err) {
        step.status = 'failed';
        step.error = String(err && err.message || err);
        this.log('Executor', `"${step.label}" failed: ${step.error}`, 'error');
      } finally {
        step.finishedAt = performance.now();
        step.executionMs = Math.round(step.finishedAt - step.startedAt);
        onStepUpdate && onStepUpdate(step);
      }
    }
  }

  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  // --------------------------------------------------------------------
  // Critic Agent
  // --------------------------------------------------------------------
  class CriticAgent {
    constructor(log) {
      this.log = log || (() => {});
    }

    async critique(plan) {
      const evidence = plan.evidence;
      if (evidence.length === 0) {
        return new CritiqueResult({ overallConfidence: 0, decision: 'continue', rationale: ['No evidence collected yet.'] });
      }

      const strong = evidence.filter((e) => e.effectiveConfidence >= 0.65 && e.weight >= 0.55);
      const weak = evidence.filter((e) => !strong.includes(e));
      const corroborated = plan.corroboratedEvidence;

      // Weighted average confidence, corroboration-boosted, weighted by severity.
      const totalWeight = evidence.reduce((s, e) => s + e.weight, 0) || 1;
      const overallConfidence = evidence.reduce((s, e) => s + e.effectiveConfidence * e.weight, 0) / totalWeight;

      const criticalFindings = evidence.filter((e) => e.severity === 'critical');
      const falsePositiveRisk = strong.length === 0 ? 0.8 : Math.max(0.1, 1 - corroborated.length / Math.max(1, evidence.length));

      const rationale = [];
      rationale.push(`${evidence.length} total evidence item(s); ${strong.length} strong signal(s); ${corroborated.length} corroborated by ≥1 independent tool.`);
      if (criticalFindings.length) rationale.push(`${criticalFindings.length} CRITICAL-severity finding(s) present (e.g. circular flows, distress zone).`);
      rationale.push(`Weighted overall confidence: ${(overallConfidence * 100).toFixed(1)}%.`);

      let decision;
      if (overallConfidence >= CONFIDENCE_DONE_THRESHOLD) {
        decision = 'done';
        rationale.push('Confidence at or above 80% threshold — investigation concluded.');
      } else if (strong.length === 0) {
        decision = 'stop';
        rationale.push('No strong signals identified — likely false positive; stopping without escalation.');
      } else if (plan.iteration >= MAX_ITERATIONS) {
        decision = 'escalate';
        rationale.push(`Reached max iterations (${MAX_ITERATIONS}) without reaching confidence threshold — escalating to human reviewer.`);
      } else if (overallConfidence < CONFIDENCE_ESCALATE_THRESHOLD && criticalFindings.length > 0) {
        decision = 'escalate';
        rationale.push('Critical-severity finding(s) present alongside sub-60% confidence — escalating immediately per policy.');
      } else {
        decision = 'continue';
        rationale.push('Confidence below threshold but strong signals exist — replanning for deeper corroboration.');
      }

      const result = new CritiqueResult({
        overallConfidence,
        strongSignals: strong.map((e) => e.id),
        weakSignals: weak.map((e) => e.id),
        falsePositiveRisk,
        rationale,
        decision
      });

      this.log('Critic', rationale.join(' '), decision === 'done' ? 'success' : decision === 'escalate' ? 'error' : decision === 'stop' ? 'warn' : 'info');
      return result;
    }
  }

  // --------------------------------------------------------------------
  // Orchestrator — runs the full reflexion loop end-to-end.
  // --------------------------------------------------------------------
  class InvestigationOrchestrator {
    constructor(log, hooks) {
      this.log = log || (() => {});
      this.hooks = hooks || {};
      this.memory = new MemoryStore();
      this.planner = new PlannerAgent(this.memory, this.log);
      this.executor = new ExecutorAgent(this.log);
      this.critic = new CriticAgent(this.log);
      this.maxIterations = MAX_ITERATIONS;
    }

    /** Quick pre-scan used to seed the Planner's initial step selection. */
    triage(data) {
      const out = {};
      ['beneish', 'altman', 'benford'].forEach((tool) => {
        try { out[tool] = ForensicTools.run(tool, data); } catch (e) { out[tool] = []; }
      });
      return out;
    }

    async investigate(caseId, entityName, industry, riskAreas, data) {
      this.hooks.onAgentStatus && this.hooks.onAgentStatus('planner', 'planning');
      this.log('System', `Investigation started for "${entityName}" (${industry || 'unknown industry'}).`, 'info');

      const triage = this.triage(data);
      Object.entries(triage).forEach(([tool, evs]) => {
        evs.forEach((e) => this.log('Triage', `[${tool}] ${e.finding}`, e.severity === 'high' || e.severity === 'critical' ? 'warn' : 'info'));
      });

      let plan = await this.planner.createPlan(caseId, entityName, industry, riskAreas, triage, data);
      this.hooks.onPlanUpdate && this.hooks.onPlanUpdate(plan);

      let critique = null;
      while (plan.iteration < this.maxIterations + 1) {
        this.hooks.onAgentStatus && this.hooks.onAgentStatus('executor', 'executing');
        plan = await this.executor.executePlan(plan, data, (step) => this.hooks.onStepUpdate && this.hooks.onStepUpdate(plan, step));
        this.hooks.onPlanUpdate && this.hooks.onPlanUpdate(plan);

        this.hooks.onAgentStatus && this.hooks.onAgentStatus('critic', 'critiquing');
        critique = await this.critic.critique(plan);
        this.hooks.onCritique && this.hooks.onCritique(plan, critique);

        if (critique.decision === 'done' || critique.decision === 'stop' || critique.decision === 'escalate') break;

        // continue -> replan
        this.hooks.onAgentStatus && this.hooks.onAgentStatus('planner', 'planning');
        const strongEvidence = plan.evidence.filter((e) => critique.strongSignals.includes(e.id));
        plan = await this.planner.replan(plan, strongEvidence);
        this.hooks.onPlanUpdate && this.hooks.onPlanUpdate(plan);
      }

      this.hooks.onAgentStatus && this.hooks.onAgentStatus('planner', 'idle');
      this.hooks.onAgentStatus && this.hooks.onAgentStatus('executor', 'idle');
      this.hooks.onAgentStatus && this.hooks.onAgentStatus('critic', 'idle');

      const report = this._buildReport(plan, critique);
      this.log('System', `Investigation concluded — confidence ${(report.confidence * 100).toFixed(1)}%, ${report.requiresHumanReview ? 'ESCALATED for human review' : 'no escalation required'}.`,
        report.requiresHumanReview ? 'error' : 'success');

      await this.memory.saveCase({
        case_id: caseId,
        entity_name: entityName,
        industry: industry || 'unknown',
        risk_areas: riskAreas,
        iterations: plan.iteration + 1,
        confidence: report.confidence,
        requires_human_review: report.requiresHumanReview,
        key_findings: report.keyFindings,
        recommendations: report.recommendations,
        evidence_summary: plan.evidence.map((e) => ({ tool: e.sourceTool, finding: e.finding, severity: e.severity, confidence: round2(e.effectiveConfidence) }))
      });

      return { plan, critique, report };
    }

    _buildReport(plan, critique) {
      const strong = plan.evidence.filter((e) => critique.strongSignals.includes(e.id));
      const sorted = [...strong].sort((a, b) => b.effectiveConfidence - a.effectiveConfidence);
      const keyFindings = sorted.slice(0, 6).map((e) => e.finding);
      // Human review is only warranted when the Critic actually escalates.
      // A "stop" decision means the Critic found no strong signals — a confident
      // negative/false-positive conclusion — and should NOT be flagged for
      // human review just because overall confidence also happens to be low
      // (low confidence is expected and correct in a clean-company case).
      const requiresHumanReview = critique.decision === 'escalate';

      const recommendations = [];
      const areas = new Set(strong.map((e) => e.riskArea));
      if (areas.has('revenue_recognition')) recommendations.push('Engage external forensic accountants to perform receivables confirmations with customers.');
      if (areas.has('related_parties')) recommendations.push('Commission a detailed investigation into related-party and circular payment chains.');
      if (areas.has('aml_jurisdiction')) recommendations.push('Escalate high-risk-jurisdiction transactions to AML/compliance and legal counsel.');
      if (areas.has('going_concern')) recommendations.push('Assess going-concern disclosures and liquidity contingency plans with management.');
      if (areas.has('earnings_quality')) recommendations.push('Reconcile accrual-based earnings against operating cash flow with the audit committee.');
      if (areas.has('financial_health')) recommendations.push('Review liquidity and leverage trends with treasury/finance leadership and stress-test near-term obligations.');
      if (areas.has('purchases_payments')) recommendations.push('Audit the vendor master file and payment-approval workflow for duplicate-invoice controls.');
      if (areas.has('personnel_payroll')) recommendations.push('Reconcile the payroll register against HR termination records and verify SSN/bank-account uniqueness per employee.');
      if (areas.has('transaction_integrity')) recommendations.push('Pull manual journal-entry and approval logs for the flagged transactions to confirm business purpose and authorization.');
      if (areas.has('capital_expenditures')) recommendations.push('Obtain board/lender authorization documentation for financing transactions and verify borrowed funds were used for their stated purpose.');
      if (requiresHumanReview) recommendations.push('Escalate to a senior forensic examiner / legal counsel for human review before drawing conclusions.');
      if (recommendations.length === 0) recommendations.push('No material red flags found — proceed with standard audit procedures.');

      return {
        caseId: plan.caseId,
        entityName: plan.entityName,
        confidence: critique.overallConfidence,
        iterations: plan.iteration + 1,
        decision: critique.decision,
        requiresHumanReview,
        keyFindings,
        recommendations,
        totalEvidence: plan.evidence.length,
        strongEvidence: strong.length,
        corroboratedEvidence: plan.corroboratedEvidence.length,
        falsePositiveRisk: critique.falsePositiveRisk
      };
    }
  }

  function round2(n) { return Math.round(n * 100) / 100; }

  global.ForensicAgents = { PlannerAgent, ExecutorAgent, CriticAgent, InvestigationOrchestrator, MemoryStore };
})(window);
