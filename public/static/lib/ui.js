/**
 * ForensicIQ Pro v5.0 — UI Rendering Helpers
 * ---------------------------------------------------------------------------
 * Pure DOM rendering functions, kept separate from orchestration logic in
 * app.js. Everything here just reads structured state (InvestigationPlan,
 * Evidence[], CritiqueResult, report) and paints it.
 */
(function (global) {
  'use strict';

  function el(id) { return document.getElementById(id); }
  function show(id) { const e = el(id); if (e) e.classList.remove('hidden'); }
  function hide(id) { const e = el(id); if (e) e.classList.add('hidden'); }

  function fmtPct(n) { return `${Math.round((n || 0) * 100)}%`; }
  function fmtTime() {
    const d = new Date();
    return d.toLocaleTimeString('en-US', { hour12: false });
  }

  function appendLog(agent, message, level) {
    const container = el('system-log');
    if (!container) return;
    const line = document.createElement('div');
    line.className = 'log-line';
    line.dataset.level = level || 'info';
    line.innerHTML = `<span class="log-time">[${fmtTime()}]</span> <span class="log-agent">${escapeHtml(agent)}:</span> <span class="log-msg">${escapeHtml(message)}</span>`;
    container.appendChild(line);
    container.scrollTop = container.scrollHeight;
  }

  function setAgentStatus(agent, status) {
    const card = el(`agent-card-${agent}`);
    if (!card) return;
    card.dataset.status = status;
    const pill = card.querySelector('.agent-status-pill');
    if (pill) pill.textContent = status;
  }

  function setAgentMetric(agent, text) {
    const card = el(`agent-card-${agent}`);
    if (!card) return;
    const metric = card.querySelector('.agent-metric');
    if (metric) metric.textContent = text;
  }

  const STATUS_ICON = {
    pending: 'fa-hourglass-half text-slate-500',
    running: 'fa-spinner fa-spin text-amber-400',
    completed: 'fa-circle-check text-emerald-400',
    failed: 'fa-circle-xmark text-red-400',
    skipped: 'fa-forward text-slate-500'
  };

  function renderSteps(plan) {
    const container = el('steps-list');
    if (!container) return;
    container.innerHTML = '';
    plan.steps.forEach((step) => {
      const card = document.createElement('div');
      card.className = 'step-card bg-slate-800/50 rounded-xl p-3';
      card.dataset.status = step.status;
      const depsText = step.dependsOn.length ? `<p class="text-[11px] text-slate-500 mt-1">Depends on: ${step.dependsOn.join(', ')}</p>` : '';
      const timeText = step.executionMs != null ? `<span class="text-[11px] text-slate-500">${step.executionMs}ms</span>` : '';
      card.innerHTML = `
        <div class="flex items-start justify-between gap-2">
          <p class="text-sm font-medium leading-snug">${escapeHtml(step.label)}</p>
          <i class="fas ${STATUS_ICON[step.status] || STATUS_ICON.pending} shrink-0 mt-0.5"></i>
        </div>
        <div class="flex items-center justify-between mt-2">
          <span class="text-[11px] px-2 py-0.5 rounded-full bg-slate-700/60 text-slate-300">${escapeHtml(step.riskArea)}</span>
          ${timeText}
        </div>
        ${depsText}
        ${step.error ? `<p class="text-[11px] text-red-400 mt-1">${escapeHtml(step.error)}</p>` : ''}
      `;
      container.appendChild(card);
    });
    const iterBadge = el('iteration-badge');
    if (iterBadge) iterBadge.textContent = `Iteration ${plan.iteration + 1}`;
  }

  function renderEvidence(plan) {
    const container = el('evidence-list');
    const badge = el('evidence-count-badge');
    if (!container) return;
    container.innerHTML = '';
    const sorted = [...plan.evidence].sort((a, b) => b.effectiveConfidence - a.effectiveConfidence);
    sorted.forEach((ev) => {
      const card = document.createElement('div');
      card.className = 'evidence-card bg-slate-800/50 rounded-xl p-3';
      card.dataset.severity = ev.severity;
      const corrob = ev.corroborationCount > 0
        ? `<p class="text-[11px] text-emerald-400 mt-1"><i class="fas fa-link mr-1"></i>Corroborated by ${ev.corroborationCount} other tool(s)</p>`
        : '';
      card.innerHTML = `
        <div class="flex items-center justify-between gap-2 mb-1">
          <span class="severity-badge ${ev.severity}">${ev.severity}</span>
          <span class="text-xs font-semibold text-slate-300">${fmtPct(ev.effectiveConfidence)}</span>
        </div>
        <p class="text-sm text-slate-200 leading-snug">${escapeHtml(ev.finding)}</p>
        <p class="text-[11px] text-slate-500 mt-1"><i class="fas fa-microchip mr-1"></i>${escapeHtml(ev.sourceTool)} · ${escapeHtml(ev.riskArea)}</p>
        ${corrob}
      `;
      container.appendChild(card);
    });
    if (badge) badge.textContent = String(plan.evidence.length);
  }

  function renderReport(report, plan) {
    const container = el('report-content');
    if (!container) return;

    const confColor = report.confidence >= 0.8 ? 'text-emerald-400' : report.confidence >= 0.6 ? 'text-amber-400' : 'text-red-400';
    const escalationBanner = report.requiresHumanReview
      ? `<div class="bg-red-500/10 border border-red-500/30 rounded-xl p-4 mb-4 flex items-start gap-3">
          <i class="fas fa-triangle-exclamation text-red-400 text-lg mt-0.5"></i>
          <div>
            <p class="font-semibold text-red-300 text-sm">Requires Human Review</p>
            <p class="text-xs text-red-300/80 mt-1">Confidence below escalation threshold, critical findings present, or max iterations reached. A qualified human examiner should review this case before any conclusions are acted upon.</p>
          </div>
        </div>`
      : `<div class="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-4 mb-4 flex items-start gap-3">
          <i class="fas fa-circle-check text-emerald-400 text-lg mt-0.5"></i>
          <p class="text-sm text-emerald-300">Investigation concluded with sufficient confidence — no immediate escalation required.</p>
        </div>`;

    container.innerHTML = `
      ${escalationBanner}
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-5">
        <div class="bg-slate-800/50 rounded-xl p-3 text-center">
          <p class="text-2xl font-bold ${confColor}">${fmtPct(report.confidence)}</p>
          <p class="text-[11px] text-slate-500 mt-1">Confidence</p>
        </div>
        <div class="bg-slate-800/50 rounded-xl p-3 text-center">
          <p class="text-2xl font-bold text-slate-200">${report.iterations}</p>
          <p class="text-[11px] text-slate-500 mt-1">Iterations</p>
        </div>
        <div class="bg-slate-800/50 rounded-xl p-3 text-center">
          <p class="text-2xl font-bold text-slate-200">${report.totalEvidence}</p>
          <p class="text-[11px] text-slate-500 mt-1">Evidence Items</p>
        </div>
        <div class="bg-slate-800/50 rounded-xl p-3 text-center">
          <p class="text-2xl font-bold text-slate-200">${report.corroboratedEvidence}</p>
          <p class="text-[11px] text-slate-500 mt-1">Corroborated</p>
        </div>
      </div>

      <h3 class="text-sm font-semibold mb-2"><i class="fas fa-list-check text-cyan-400 mr-1"></i>Key Findings</h3>
      <ul class="space-y-1.5 mb-5">
        ${report.keyFindings.map((f) => `<li class="text-sm text-slate-300 flex gap-2"><i class="fas fa-circle text-[6px] text-cyan-400 mt-2 shrink-0"></i><span>${escapeHtml(f)}</span></li>`).join('') || '<li class="text-sm text-slate-500">No high-confidence findings.</li>'}
      </ul>

      <h3 class="text-sm font-semibold mb-2"><i class="fas fa-lightbulb text-amber-400 mr-1"></i>Recommendations</h3>
      <ul class="space-y-1.5">
        ${report.recommendations.map((r) => `<li class="text-sm text-slate-300 flex gap-2"><i class="fas fa-circle text-[6px] text-amber-400 mt-2 shrink-0"></i><span>${escapeHtml(r)}</span></li>`).join('')}
      </ul>
    `;
  }

  function renderHistory(cases) {
    const container = el('history-list');
    if (!container) return;
    if (!cases.length) {
      container.innerHTML = '<p class="text-sm text-slate-500 text-center py-6">No prior cases recorded yet. Complete an investigation to build case memory.</p>';
      return;
    }
    container.innerHTML = cases.map((c) => `
      <div class="bg-slate-800/50 rounded-xl p-3">
        <div class="flex items-center justify-between">
          <p class="text-sm font-semibold truncate">${escapeHtml(c.entity_name)}</p>
          <span class="text-xs font-semibold ${c.confidence >= 0.8 ? 'text-emerald-400' : c.confidence >= 0.6 ? 'text-amber-400' : 'text-red-400'}">${fmtPct(c.confidence)}</span>
        </div>
        <p class="text-[11px] text-slate-500 mt-1">${escapeHtml(c.industry)} · ${c.iterations} iteration(s) · ${c.requires_human_review ? 'Escalated' : 'Resolved'}</p>
        <p class="text-[11px] text-slate-600 mt-1">${new Date(c.created_at || Date.now()).toLocaleString()}</p>
      </div>
    `).join('');
  }

  function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  global.ForensicUI = { el, show, hide, appendLog, setAgentStatus, setAgentMetric, renderSteps, renderEvidence, renderReport, renderHistory, escapeHtml, fmtPct };
})(window);
