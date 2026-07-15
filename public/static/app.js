/**
 * ForensicIQ Pro v5.0 — App Bootstrap
 * ---------------------------------------------------------------------------
 * Wires together: file import UI, case setup form, manual entry modal,
 * the Planner-Executor-Critic orchestrator, and all rendering.
 */
(function () {
  'use strict';

  const UI = window.ForensicUI;
  const { InvestigationOrchestrator } = window.ForensicAgents;

  let currentDataset = { entityName: '', industry: '', currency: 'USD', years: [], transactions: [] };
  let isInvestigating = false;

  // -----------------------------------------------------------------
  // File import wiring
  // -----------------------------------------------------------------
  const importer = window.FileImport.initFileImport({
    dropZoneEl: document.getElementById('drop-zone'),
    fileInputEl: document.getElementById('file-input'),
    browseButtonEl: document.getElementById('btn-browse'),
    onFilesReceived: (files) => {
      setImportStatus(`Parsing ${files.length} file(s): ${files.map((f) => f.name).join(', ')}...`, 'info');
    },
    onDataset: (dataset) => {
      currentDataset = dataset;
      updateDatasetPreview();
    },
    onError: (msg) => setImportStatus(msg, 'error')
  });

  function setImportStatus(msg, level) {
    const box = document.getElementById('import-status');
    if (!box) return;
    const colors = { info: 'text-slate-400', success: 'text-emerald-400', error: 'text-red-400' };
    box.className = `mt-3 text-xs sm:text-sm ${colors[level] || colors.info}`;
    box.innerHTML = `<i class="fas ${level === 'error' ? 'fa-circle-exclamation' : level === 'success' ? 'fa-circle-check' : 'fa-info-circle'} mr-1"></i>${UI.escapeHtml(msg)}`;
  }

  function updateDatasetPreview() {
    const hasData = currentDataset.years.length > 0 || currentDataset.transactions.length > 0;
    const preview = document.getElementById('dataset-preview');
    if (hasData) {
      preview.classList.remove('hidden');
      document.getElementById('preview-entity').textContent = currentDataset.entityName || '(not set — fill in below)';
      document.getElementById('preview-years').textContent = currentDataset.years.length
        ? `${currentDataset.years.length} year(s): ${currentDataset.years.map((y) => y.year).join(', ')}`
        : 'None supplied';
      document.getElementById('preview-txns').textContent = currentDataset.transactions.length
        ? `${currentDataset.transactions.length} transaction(s)`
        : 'None supplied';
      setImportStatus(
        `Loaded ${currentDataset.years.length} year(s) of financials and ${currentDataset.transactions.length} transaction(s). Review Case Setup below, then Start Investigation.`,
        'success'
      );
      if (currentDataset.entityName) document.getElementById('input-entity-name').value = currentDataset.entityName;
      if (currentDataset.industry) document.getElementById('input-industry').value = currentDataset.industry;
    } else {
      preview.classList.add('hidden');
    }
    validateStartButton();
  }

  document.getElementById('btn-load-sample').addEventListener('click', () => {
    importer.loadSample();
  });

  document.getElementById('btn-reset-data').addEventListener('click', () => {
    importer.reset();
    document.getElementById('input-entity-name').value = '';
    document.getElementById('input-industry').value = '';
    document.getElementById('input-risk-areas').value = '';
    setImportStatus('Data cleared.', 'info');
    document.getElementById('dataset-preview').classList.add('hidden');
    validateStartButton();
  });

  // -----------------------------------------------------------------
  // Manual entry modal
  // -----------------------------------------------------------------
  const MANUAL_FIELDS = [
    ['revenue', 'Revenue'], ['cogs', 'Cost of Goods Sold'], ['sga', 'SG&A Expense'],
    ['netIncome', 'Net Income'], ['totalAssets', 'Total Assets'], ['currentAssets', 'Current Assets'],
    ['currentLiabilities', 'Current Liabilities'], ['totalLiabilities', 'Total Liabilities'],
    ['receivables', 'Accounts Receivable'], ['ppe', 'Net PP&E'], ['depreciation', 'Depreciation'],
    ['cashFlowOps', 'Operating Cash Flow'], ['retainedEarnings', 'Retained Earnings'], ['ebit', 'EBIT']
  ];

  function buildManualForm() {
    const body = document.getElementById('manual-form-body');
    const thisYear = new Date().getFullYear();
    body.innerHTML = [thisYear - 1, thisYear].map((yr, idx) => `
      <div class="border border-slate-800 rounded-xl p-3">
        <p class="text-xs font-semibold text-cyan-400 mb-2">Year ${idx + 1}</p>
        <div class="grid grid-cols-2 gap-2">
          <div class="col-span-2">
            <label class="text-[11px] text-slate-500">Fiscal Year</label>
            <input type="number" class="manual-input w-full bg-slate-800 border border-slate-700 rounded px-2 py-1 text-sm" data-year-idx="${idx}" data-field="year" value="${yr}" />
          </div>
          ${MANUAL_FIELDS.map(([field, label]) => `
            <div>
              <label class="text-[11px] text-slate-500">${label}</label>
              <input type="number" class="manual-input w-full bg-slate-800 border border-slate-700 rounded px-2 py-1 text-sm" data-year-idx="${idx}" data-field="${field}" placeholder="0" />
            </div>
          `).join('')}
        </div>
      </div>
    `).join('');
  }

  document.getElementById('btn-manual-entry').addEventListener('click', () => {
    buildManualForm();
    document.getElementById('manual-modal').classList.remove('hidden');
  });
  document.getElementById('btn-close-manual').addEventListener('click', () => document.getElementById('manual-modal').classList.add('hidden'));

  document.getElementById('btn-manual-submit').addEventListener('click', () => {
    const inputs = document.querySelectorAll('.manual-input');
    const years = [{}, {}];
    inputs.forEach((inp) => {
      const idx = Number(inp.dataset.yearIdx);
      const field = inp.dataset.field;
      years[idx][field] = field === 'year' ? Number(inp.value) : (inp.value === '' ? NaN : Number(inp.value));
    });
    currentDataset = window.FileImport.mergeDatasets(currentDataset, { years: years.filter((y) => y.year) });
    updateDatasetPreview();
    document.getElementById('manual-modal').classList.add('hidden');
  });

  // -----------------------------------------------------------------
  // Case setup validation + start
  // -----------------------------------------------------------------
  ['input-entity-name', 'input-industry'].forEach((id) => {
    document.getElementById(id).addEventListener('input', validateStartButton);
  });

  function validateStartButton() {
    const btn = document.getElementById('btn-start-investigation');
    const hasEntity = document.getElementById('input-entity-name').value.trim().length > 0;
    const hasData = currentDataset.years.length > 0 || currentDataset.transactions.length > 0;
    btn.disabled = !(hasEntity && hasData) || isInvestigating;
  }

  document.getElementById('btn-start-investigation').addEventListener('click', runInvestigation);

  async function runInvestigation() {
    if (isInvestigating) return;
    isInvestigating = true;
    validateStartButton();

    const entityName = document.getElementById('input-entity-name').value.trim();
    const industry = document.getElementById('input-industry').value.trim() || 'General';
    const riskAreas = document.getElementById('input-risk-areas').value
      .split(',').map((s) => s.trim()).filter(Boolean);

    currentDataset.entityName = entityName;
    currentDataset.industry = industry;

    // Reveal progress sections
    ['agents-section', 'progress-section', 'evidence-log-section'].forEach((id) => document.getElementById(id).classList.remove('hidden'));
    document.getElementById('report-section').classList.add('hidden');
    document.getElementById('system-log').innerHTML = '';
    document.getElementById('evidence-list').innerHTML = '';
    document.getElementById('steps-list').innerHTML = '';

    const log = (agent, message, level) => UI.appendLog(agent, message, level);

    const orchestrator = new InvestigationOrchestrator(log, {
      onAgentStatus: (agent, status) => {
        UI.setAgentStatus(agent, status);
        if (agent === 'planner') UI.setAgentMetric('planner', `${orchestrator.planner.plansGenerated} plan(s) generated`);
        if (agent === 'executor') UI.setAgentMetric('executor', `${orchestrator.executor.stepsExecuted} step(s) executed`);
      },
      onPlanUpdate: (plan) => { UI.renderSteps(plan); UI.renderEvidence(plan); },
      onStepUpdate: (plan) => { UI.renderSteps(plan); },
      onCritique: (plan, critique) => {
        UI.renderEvidence(plan);
        UI.setAgentMetric('critic', `Confidence ${UI.fmtPct(critique.overallConfidence)} · ${critique.decision.toUpperCase()}`);
      }
    });

    const caseId = `case_${Date.now().toString(36)}`;
    try {
      const { report, plan } = await orchestrator.investigate(caseId, entityName, industry, riskAreas, currentDataset);
      UI.renderReport(report, plan);
      document.getElementById('report-section').classList.remove('hidden');
      document.getElementById('report-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
      window.__lastReport = { report, plan: serializePlan(plan) };
    } catch (err) {
      UI.appendLog('System', `Fatal error: ${err.message || err}`, 'error');
      console.error(err);
    } finally {
      isInvestigating = false;
      validateStartButton();
    }
  }

  function serializePlan(plan) {
    return {
      caseId: plan.caseId,
      entityName: plan.entityName,
      industry: plan.industry,
      steps: plan.steps.map((s) => ({ id: s.id, tool: s.tool, label: s.label, status: s.status, riskArea: s.riskArea })),
      evidence: plan.evidence.map((e) => ({
        id: e.id, sourceTool: e.sourceTool, finding: e.finding, severity: e.severity,
        confidence: e.confidence, effectiveConfidence: e.effectiveConfidence,
        corroborationCount: e.corroborationCount, riskArea: e.riskArea, supportingData: e.supportingData
      }))
    };
  }

  document.getElementById('btn-export-report').addEventListener('click', () => {
    if (!window.__lastReport) return;
    const blob = new Blob([JSON.stringify(window.__lastReport, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `forensiciq-report-${window.__lastReport.report.caseId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  // -----------------------------------------------------------------
  // Case history modal
  // -----------------------------------------------------------------
  document.getElementById('btn-view-history').addEventListener('click', async () => {
    document.getElementById('history-modal').classList.remove('hidden');
    try {
      const res = await fetch('/api/memory/cases');
      const json = await res.json();
      UI.renderHistory(json.cases || []);
    } catch (e) {
      UI.renderHistory([]);
    }
  });
  document.getElementById('btn-close-history').addEventListener('click', () => document.getElementById('history-modal').classList.add('hidden'));

  // -----------------------------------------------------------------
  // DB status badge
  // -----------------------------------------------------------------
  (async function checkDbStatus() {
    const badge = document.getElementById('db-status-badge');
    try {
      const res = await fetch('/api/memory/cases');
      const json = await res.json();
      if (json.error) throw new Error(json.error);
      badge.innerHTML = '<i class="fas fa-database"></i> Memory: connected';
      badge.classList.remove('text-slate-400');
      badge.classList.add('text-emerald-400');
    } catch (e) {
      badge.innerHTML = '<i class="fas fa-database"></i> Memory: local fallback';
      badge.classList.add('text-amber-400');
    }
  })();

  UI.appendLog('System', 'ForensicIQ Pro v5.0 initialized — Autonomous Agent Edition. Import data to begin.', 'success');
})();
