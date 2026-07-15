/**
 * ForensicIQ Pro v5.0 — Core Data Models
 * ---------------------------------------------------------------------------
 * "Plans as data, never prose." Every object here is a typed, inspectable
 * structure — never a free-text blob — so the UI, the agents, and the
 * corroboration engine can all reason over the same structured state.
 */
(function (global) {
  'use strict';

  const SEVERITY_WEIGHT = { critical: 1.0, high: 0.8, medium: 0.55, low: 0.3 };

  let _idCounter = 0;
  function nextId(prefix) {
    _idCounter += 1;
    return `${prefix}_${Date.now().toString(36)}_${_idCounter}`;
  }

  /** A single, structured, typed finding produced by a forensic tool. */
  class Evidence {
    /**
     * @param {Object} p
     * @param {string} p.sourceTool   e.g. 'beneish', 'benford', 'related_party'
     * @param {string} p.finding      short human-readable statement
     * @param {'critical'|'high'|'medium'|'low'} p.severity
     * @param {number} p.confidence   0..1
     * @param {Object} [p.supportingData] raw numeric/context data backing the finding
     * @param {string} [p.riskArea]   which risk area this evidence belongs to
     */
    constructor(p) {
      this.id = nextId('ev');
      this.sourceTool = p.sourceTool;
      this.finding = p.finding;
      this.severity = p.severity || 'medium';
      this.confidence = clamp01(p.confidence ?? 0.5);
      this.supportingData = p.supportingData || {};
      this.riskArea = p.riskArea || 'general';
      this.corroborationCount = 0;
      this.corroboratedBy = []; // ids of evidence that corroborate this one
      this.createdAt = new Date().toISOString();
    }

    /** Confidence boosted by corroboration — never allowed to exceed 0.97. */
    get effectiveConfidence() {
      const boost = Math.min(this.corroborationCount * 0.08, 0.25);
      return Math.min(0.97, this.confidence + boost);
    }

    get weight() {
      return SEVERITY_WEIGHT[this.severity] ?? 0.5;
    }
  }

  /** One atomic, testable, single-purpose unit of investigative work. */
  class InvestigationStep {
    /**
     * @param {Object} p
     * @param {string} p.id
     * @param {string} p.tool         key into the tool registry (tools.js)
     * @param {string} p.label        human label for UI
     * @param {string} p.riskArea
     * @param {string[]} [p.dependsOn] ids of steps that must complete first
     * @param {Object} [p.params]     extra params passed to the tool
     */
    constructor(p) {
      this.id = p.id || nextId('step');
      this.tool = p.tool;
      this.label = p.label;
      this.riskArea = p.riskArea || 'general';
      this.dependsOn = p.dependsOn || [];
      this.params = p.params || {};
      this.status = 'pending'; // pending | running | completed | failed | skipped
      this.startedAt = null;
      this.finishedAt = null;
      this.executionMs = null;
      this.error = null;
      this.evidenceIds = [];
    }

    isReady(plan) {
      if (this.status !== 'pending') return false;
      return this.dependsOn.every((depId) => {
        const dep = plan.steps.find((s) => s.id === depId);
        return dep && (dep.status === 'completed' || dep.status === 'skipped' || dep.status === 'failed');
      });
    }
  }

  /** The full, structured investigation plan — the Planner's sole output. */
  class InvestigationPlan {
    constructor(caseId, entityName, industry, riskAreas) {
      this.caseId = caseId;
      this.entityName = entityName;
      this.industry = industry;
      this.riskAreas = riskAreas || [];
      /** @type {InvestigationStep[]} */
      this.steps = [];
      /** @type {Evidence[]} */
      this.evidence = [];
      this.iteration = 0;
      this.createdAt = new Date().toISOString();
    }

    addStep(step) {
      this.steps.push(step);
      return step;
    }

    getReadySteps() {
      return this.steps.filter((s) => s.status === 'pending' && s.isReady(this));
    }

    getStep(id) {
      return this.steps.find((s) => s.id === id);
    }

    /**
     * Record a new piece of evidence and automatically check whether it
     * corroborates — or is corroborated by — existing evidence.
     * Rule: the SAME tool can never corroborate itself; corroboration
     * requires an independent tool whose finding shares ≥2 significant
     * keywords (or the same riskArea) with this one.
     */
    recordEvidence(evidence) {
      this.evidence.forEach((existing) => {
        if (this._corroborates(existing, evidence)) {
          existing.corroborationCount += 1;
          evidence.corroborationCount += 1;
          existing.corroboratedBy.push(evidence.id);
          evidence.corroboratedBy.push(existing.id);
        }
      });
      this.evidence.push(evidence);
      return evidence;
    }

    _corroborates(e1, e2) {
      if (e1.sourceTool === e2.sourceTool) return false; // same tool ≠ corroboration
      if (e1.riskArea === e2.riskArea) return true; // independent tools, same risk area

      const bag = (e) => {
        const words = [e.finding, ...Object.values(e.supportingData).map(String)].join(' ');
        return words.toLowerCase().split(/[^a-z0-9%.]+/i).filter((w) => w.length > 4);
      };
      const kw1 = bag(e1);
      const text2 = bag(e2).join(' ');
      const overlap = kw1.filter((k) => text2.includes(k));
      return overlap.length >= 2;
    }

    get strongEvidence() {
      return this.evidence.filter((e) => e.effectiveConfidence >= 0.7 && e.weight >= 0.55);
    }

    get corroboratedEvidence() {
      return this.evidence.filter((e) => e.corroborationCount > 0);
    }
  }

  /** The Critic's structured verdict for one iteration of the reflexion loop. */
  class CritiqueResult {
    constructor(p) {
      this.overallConfidence = clamp01(p.overallConfidence ?? 0);
      this.strongSignals = p.strongSignals || []; // evidence ids
      this.weakSignals = p.weakSignals || []; // evidence ids
      this.falsePositiveRisk = p.falsePositiveRisk ?? 0.5; // 0..1
      this.rationale = p.rationale || [];
      this.decision = p.decision || 'continue'; // done | continue | stop | escalate
      this.createdAt = new Date().toISOString();
    }
  }

  function clamp01(n) {
    return Math.max(0, Math.min(1, Number(n) || 0));
  }

  global.ForensicModels = {
    Evidence,
    InvestigationStep,
    InvestigationPlan,
    CritiqueResult,
    nextId,
    clamp01
  };
})(window);
