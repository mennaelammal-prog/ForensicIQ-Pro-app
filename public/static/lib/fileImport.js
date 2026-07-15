/**
 * ForensicIQ Pro v5.0 — File Import Module
 * ---------------------------------------------------------------------------
 * Solves the "I can't find where to attach a file" problem by building a
 * real, always-visible import surface directly into the app:
 *   - Drag & drop zone
 *   - Click-to-browse (hidden <input type="file"> triggered by a button)
 *   - Paste-to-import (Ctrl+V a CSV/JSON blob anywhere on the page)
 *   - Parses CSV / XLSX / XLS / JSON client-side via SheetJS — no server upload
 *   - Manual entry form fallback
 *   - Built-in sample dataset for instant demo
 *
 * Expected input shapes (flexible column naming, case-insensitive):
 *   Financials sheet/CSV: year, revenue, cogs, sga, netIncome, totalAssets,
 *     currentAssets, currentLiabilities, totalLiabilities, receivables, ppe,
 *     depreciation, ltDebt, cashFlowOps, retainedEarnings, ebit, marketValueEquity
 *   Transactions sheet/CSV: date, description, counterparty, amount, account, isRelatedParty
 *   JSON: { entityName, industry, currency, years:[...], transactions:[...] }
 */
(function (global) {
  'use strict';

  const FIELD_ALIASES = {
    year: ['year', 'fiscalyear', 'fy'],
    revenue: ['revenue', 'sales', 'totalrevenue', 'netsales'],
    cogs: ['cogs', 'costofgoodssold', 'costofsales', 'costofrevenue'],
    sga: ['sga', 'sg&a', 'sellinggeneraladministrative', 'opex', 'operatingexpenses'],
    netIncome: ['netincome', 'ni', 'profit', 'netearnings'],
    totalAssets: ['totalassets', 'assets'],
    currentAssets: ['currentassets'],
    currentLiabilities: ['currentliabilities'],
    totalLiabilities: ['totalliabilities', 'liabilities'],
    receivables: ['receivables', 'accountsreceivable', 'ar', 'netreceivables'],
    ppe: ['ppe', 'propertyplantequipment', 'netppe'],
    depreciation: ['depreciation', 'depreciationamortization', 'da'],
    ltDebt: ['ltdebt', 'longtermdebt'],
    cashFlowOps: ['cashflowops', 'operatingcashflow', 'cfo', 'cashfromoperations'],
    retainedEarnings: ['retainedearnings'],
    ebit: ['ebit', 'operatingincome'],
    marketValueEquity: ['marketvalueequity', 'marketcap', 'marketcapitalization']
  };

  const TXN_ALIASES = {
    date: ['date', 'txndate', 'transactiondate'],
    description: ['description', 'memo', 'narrative', 'details'],
    counterparty: ['counterparty', 'vendor', 'payee', 'client', 'party'],
    amount: ['amount', 'value', 'total'],
    account: ['account', 'fromaccount', 'entity', 'source'],
    isRelatedParty: ['isrelatedparty', 'relatedparty', 'related']
  };

  function normalizeKey(k) {
    return String(k || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  function mapRow(row, aliasMap) {
    const normRow = {};
    Object.keys(row).forEach((k) => { normRow[normalizeKey(k)] = row[k]; });
    const out = {};
    Object.entries(aliasMap).forEach(([field, aliases]) => {
      for (const alias of aliases) {
        if (normRow[alias] !== undefined && normRow[alias] !== '') {
          out[field] = normRow[alias];
          break;
        }
      }
    });
    return out;
  }

  function toNumber(v) {
    if (typeof v === 'number') return v;
    if (v === undefined || v === null || v === '') return NaN;
    const cleaned = String(v).replace(/[$,%\s]/g, '').replace(/^\((.*)\)$/, '-$1');
    const n = Number(cleaned);
    return isNaN(n) ? NaN : n;
  }

  function rowsToYears(rows) {
    return rows.map((r) => {
      const m = mapRow(r, FIELD_ALIASES);
      const year = {};
      Object.keys(FIELD_ALIASES).forEach((f) => {
        year[f] = f === 'year' ? (toNumber(m.year) || new Date().getFullYear()) : toNumber(m[f]);
      });
      return year;
    }).filter((y) => !isNaN(y.year)).sort((a, b) => a.year - b.year);
  }

  function rowsToTransactions(rows) {
    return rows.map((r, i) => {
      const m = mapRow(r, TXN_ALIASES);
      return {
        id: `txn_${i}`,
        date: m.date || '',
        description: m.description || '',
        counterparty: m.counterparty || '',
        amount: toNumber(m.amount) || 0,
        account: m.account || 'ENTITY',
        isRelatedParty: /true|yes|1/i.test(String(m.isRelatedParty || ''))
      };
    }).filter((t) => t.amount !== 0 || t.description);
  }

  function sheetToRows(worksheet) {
    return XLSX.utils.sheet_to_json(worksheet, { defval: '' });
  }

  /** Parse a File (CSV/XLSX/XLS/JSON) into a partial FinancialData object. */
  async function parseFile(file) {
    const ext = file.name.split('.').pop().toLowerCase();
    if (ext === 'json') {
      const text = await file.text();
      const json = JSON.parse(text);
      return normalizeJsonInput(json);
    }

    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array', cellDates: true });
    const sheetNames = wb.SheetNames.map((n) => n.toLowerCase());

    let years = [];
    let transactions = [];

    // Heuristic: a sheet named like "financials"/"statements" or the FIRST
    // sheet is treated as financials; a sheet named like "transactions"/
    // "ledger"/"txns" (or the SECOND sheet) is treated as the ledger.
    const finIdx = sheetNames.findIndex((n) => /financ|statement|balance|income/.test(n));
    const txnIdx = sheetNames.findIndex((n) => /trans|ledger|txn|journal/.test(n));

    const finSheet = wb.Sheets[wb.SheetNames[finIdx >= 0 ? finIdx : 0]];
    if (finSheet) years = rowsToYears(sheetToRows(finSheet));

    if (wb.SheetNames.length > 1 || txnIdx >= 0) {
      const idx = txnIdx >= 0 ? txnIdx : 1;
      const txnSheet = wb.Sheets[wb.SheetNames[idx]];
      if (txnSheet) transactions = rowsToTransactions(sheetToRows(txnSheet));
    } else if (looksLikeTransactionRows(sheetToRows(finSheet))) {
      // Single-sheet CSV that's actually a transaction ledger, not financials.
      transactions = rowsToTransactions(sheetToRows(finSheet));
      years = [];
    }

    return { years, transactions, entityName: '', industry: '', currency: 'USD' };
  }

  function looksLikeTransactionRows(rows) {
    if (!rows.length) return false;
    const keys = Object.keys(rows[0]).map(normalizeKey);
    return keys.includes('amount') && (keys.includes('date') || keys.includes('description'));
  }

  function normalizeJsonInput(json) {
    return {
      entityName: json.entityName || json.entity_name || '',
      industry: json.industry || '',
      currency: json.currency || 'USD',
      years: Array.isArray(json.years) ? rowsToYears(json.years.map(stringifyValues)) : [],
      transactions: Array.isArray(json.transactions) ? rowsToTransactions(json.transactions.map(stringifyValues)) : []
    };
  }
  function stringifyValues(obj) {
    const out = {};
    Object.entries(obj).forEach(([k, v]) => { out[k] = v; });
    return out;
  }

  /** Merge multiple parsed partial datasets (e.g. financials.csv + transactions.csv uploaded separately). */
  function mergeDatasets(base, addition) {
    const merged = { ...base };
    if (addition.years && addition.years.length) merged.years = addition.years;
    if (addition.transactions && addition.transactions.length) merged.transactions = addition.transactions;
    if (addition.entityName) merged.entityName = addition.entityName;
    if (addition.industry) merged.industry = addition.industry;
    if (addition.currency) merged.currency = addition.currency;
    return merged;
  }

  // --------------------------------------------------------------------
  // Sample dataset — realistic multi-year financials + ledger with
  // deliberately seeded red flags (matches the walkthrough scenario).
  // --------------------------------------------------------------------
  function sampleDataset() {
    const years = [
      { year: 2023, revenue: 82_000_000, cogs: 49_000_000, sga: 14_500_000, netIncome: 7_200_000, totalAssets: 96_000_000, currentAssets: 41_000_000, currentLiabilities: 22_000_000, totalLiabilities: 51_000_000, receivables: 11_800_000, ppe: 38_000_000, depreciation: 4_100_000, ltDebt: 24_000_000, cashFlowOps: 9_800_000, retainedEarnings: 21_000_000, ebit: 10_900_000, marketValueEquity: 0 },
      { year: 2024, revenue: 95_000_000, cogs: 55_000_000, sga: 18_900_000, netIncome: 11_400_000, totalAssets: 118_000_000, currentAssets: 52_000_000, currentLiabilities: 26_000_000, totalLiabilities: 63_000_000, receivables: 16_300_000, ppe: 44_000_000, depreciation: 4_600_000, ltDebt: 29_000_000, cashFlowOps: 6_100_000, retainedEarnings: 27_500_000, ebit: 13_800_000, marketValueEquity: 0 }
    ];

    const counterparties = ['Nova Freight LLC', 'Atlas Components', 'Meridian Holdings Cayman', 'Brightline Supply', 'Kestrel Logistics BVI', 'Delta Manufacturing', 'Orion Retail Group', 'Vantage Consulting Ghana', 'Silverline Traders SXM', 'Meridian Global Holdings Inc.'];
    const accounts = ['ENTITY', 'Meridian Global Holdings Inc.', 'Nova Freight LLC', 'Atlas Components'];
    const rng = mulberry32(42);
    const transactions = [];
    for (let i = 0; i < 140; i++) {
      const digitSeed = rng();
      // Seed a mild Benford skew by biasing toward round/leading digits 4-9 occasionally.
      const biased = i % 5 === 0;
      const amount = biased
        ? Math.round((5000 + rng() * 4000) * (Math.floor(rng() * 9) + 1))
        : Math.round(200 + rng() * 480000);
      const cp = counterparties[Math.floor(rng() * counterparties.length)];
      transactions.push({
        id: `txn_${i}`,
        date: dayjs().subtract(Math.floor(rng() * 365), 'day').format('YYYY-MM-DD'),
        description: `Payment ${biased ? 'for consulting services' : 'for goods/services'} ref#${1000 + i}`,
        counterparty: cp,
        amount,
        account: accounts[Math.floor(rng() * accounts.length)],
        isRelatedParty: /meridian/i.test(cp)
      });
    }
    // Seed an explicit circular flow: A -> B -> C -> A
    transactions.push({ id: 'txn_circ1', date: '2024-03-01', description: 'Intercompany transfer', counterparty: 'Nova Freight LLC', amount: 480000, account: 'Meridian Global Holdings Inc.', isRelatedParty: true });
    transactions.push({ id: 'txn_circ2', date: '2024-03-04', description: 'Intercompany transfer', counterparty: 'Atlas Components', amount: 475000, account: 'Nova Freight LLC', isRelatedParty: true });
    transactions.push({ id: 'txn_circ3', date: '2024-03-08', description: 'Intercompany transfer', counterparty: 'Meridian Global Holdings Inc.', amount: 470000, account: 'Atlas Components', isRelatedParty: true });

    return {
      entityName: 'Meridian Global Holdings Inc.',
      industry: 'Logistics & Distribution',
      currency: 'USD',
      years,
      transactions
    };
  }

  function mulberry32(seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // --------------------------------------------------------------------
  // Wires up the always-visible drop zone + browse button + paste handler.
  // --------------------------------------------------------------------
  function initFileImport({ dropZoneEl, fileInputEl, browseButtonEl, onDataset, onError, onFilesReceived }) {
    let workingDataset = { entityName: '', industry: '', currency: 'USD', years: [], transactions: [] };

    async function handleFiles(fileList) {
      const files = Array.from(fileList || []);
      if (!files.length) return;
      onFilesReceived && onFilesReceived(files);
      for (const file of files) {
        try {
          const parsed = await parseFile(file);
          workingDataset = mergeDatasets(workingDataset, parsed);
        } catch (err) {
          onError && onError(`Failed to parse "${file.name}": ${err.message || err}`);
        }
      }
      onDataset && onDataset(workingDataset);
    }

    if (dropZoneEl) {
      ['dragenter', 'dragover'].forEach((evt) =>
        dropZoneEl.addEventListener(evt, (e) => { e.preventDefault(); e.stopPropagation(); dropZoneEl.classList.add('drop-active'); })
      );
      ['dragleave', 'drop'].forEach((evt) =>
        dropZoneEl.addEventListener(evt, (e) => { e.preventDefault(); e.stopPropagation(); dropZoneEl.classList.remove('drop-active'); })
      );
      dropZoneEl.addEventListener('drop', (e) => handleFiles(e.dataTransfer.files));
      dropZoneEl.addEventListener('click', () => fileInputEl && fileInputEl.click());
    }

    if (browseButtonEl && fileInputEl) {
      browseButtonEl.addEventListener('click', (e) => { e.stopPropagation(); fileInputEl.click(); });
    }
    if (fileInputEl) {
      fileInputEl.addEventListener('change', (e) => handleFiles(e.target.files));
    }

    // Paste-to-import: Ctrl+V anywhere with a text blob that looks like CSV/JSON.
    document.addEventListener('paste', (e) => {
      const text = e.clipboardData && e.clipboardData.getData('text');
      if (!text || text.length < 20) return;
      try {
        const json = JSON.parse(text);
        workingDataset = mergeDatasets(workingDataset, normalizeJsonInput(json));
        onDataset && onDataset(workingDataset);
      } catch (_) {
        if (text.includes(',') && text.includes('\n')) {
          const wb = XLSX.read(text, { type: 'string' });
          const rows = sheetToRows(wb.Sheets[wb.SheetNames[0]]);
          if (looksLikeTransactionRows(rows)) {
            workingDataset = mergeDatasets(workingDataset, { transactions: rowsToTransactions(rows) });
          } else {
            workingDataset = mergeDatasets(workingDataset, { years: rowsToYears(rows) });
          }
          onDataset && onDataset(workingDataset);
        }
      }
    });

    return {
      getDataset: () => workingDataset,
      setDataset: (d) => { workingDataset = d; onDataset && onDataset(workingDataset); },
      loadSample: () => { workingDataset = sampleDataset(); onDataset && onDataset(workingDataset); return workingDataset; },
      reset: () => { workingDataset = { entityName: '', industry: '', currency: 'USD', years: [], transactions: [] }; onDataset && onDataset(workingDataset); }
    };
  }

  global.FileImport = { parseFile, sampleDataset, mergeDatasets, initFileImport, normalizeJsonInput, rowsToYears, rowsToTransactions };
})(window);
