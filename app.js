(() => {
  'use strict';

  const DB_NAME = 'rpg-bookkeeping-db';
  const DB_VERSION = 1;
  const STORE_RECORDS = 'records';
  const STORE_ATTACHMENTS = 'attachments';
  const STORE_META = 'meta';

  const DEFAULT_ACTIVITIES = [
    { id: 'gallery', name: 'Gallery' },
    { id: 'glass-art', name: 'Glass Art' },
    { id: 'dnd-gm', name: 'D&D GM' },
    { id: 'game-supplies', name: 'Game Supplies' },
    { id: 'shared-overhead', name: 'Shared / Overhead' }
  ];

  const DEFAULT_EXPENSE_CATEGORIES = [
    'Cost of Goods Sold','Supplies','Art materials and supplies','Glass and lampworking materials','Glass Studio Materials','Packaging & Shipping','Packaging and shipping supplies','Office Expenses','Office supplies','Equipment','Equipment and tools','Repairs and maintenance','Artist Payments / Commissions','Exhibit Expenses','Opening Reception Costs','Display Materials','Gallery/display fixtures','Rent','Rent / studio / gallery space','Utilities','Internet / phone','Software / subscriptions','Marketing / Advertising','Advertising and marketing','Website / hosting / domain','Payment processing fees','Professional Services','Professional services','Legal / accounting / tax prep','Insurance','Travel','Meals','Meals (business)','Vehicle / mileage','Education / workshops / training','Event / convention / market fees','D&D supplies and props','Game inventory / resale inventory','Printing and signage','Cleaning / janitorial','Licenses / permits','Bank fees / interest','Taxes paid / sales tax notes','Payroll / contractors','Miscellaneous business expense'
  ];

  const DEFAULT_INCOME_CATEGORIES = [
    'Gallery artwork sales','Glass artwork sales','Custom commissions','Class/workshop income','D&D game mastering income','Game supplies sales','Vendor booth/event income','Consignment income','Online sales','Miscellaneous business income'
  ];

  const PAYMENT_METHODS = ['Cash','Check','Card','Square','Bank transfer','PayPal','Venmo','Other'];

  const META_DEFAULTS = {
    settings: {
      businessName: 'The Rising Phoenix Gallery',
      defaultYear: new Date().getFullYear(),
      currency: 'USD',
      theme: 'dark',
      accountantLabel: 'Accountant notes'
    },
    categories: {
      expense: DEFAULT_EXPENSE_CATEGORIES.slice(),
      income: DEFAULT_INCOME_CATEGORIES.slice()
    },
    activities: DEFAULT_ACTIVITIES.slice(),
    rules: [],
    templates: []
  };

  const state = {
    db: null,
    records: [],
    attachments: new Map(),
    meta: structuredClone(META_DEFAULTS),
    activeView: 'dashboard',
    filters: { quick: null },
    currentEditId: null,
    lineItems: [],
    attachmentDrafts: [],
    importPreview: null,
    selectedRecordIds: new Set(),
    reportHtml: '',
    reportTitle: 'Report output'
  };

  const els = {};
  const $ = (id) => document.getElementById(id);
  const money = (v) => new Intl.NumberFormat(undefined, { style: 'currency', currency: state.meta.settings.currency || 'USD' }).format(Number(v || 0));
  const fmtDate = (v) => v ? new Date(`${v}T00:00:00`).toLocaleDateString() : '—';
  const monthName = (m) => new Date(2000, m - 1, 1).toLocaleString(undefined, { month: 'short' });
  const escapeHtml = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));

  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 11);
  }

  function stableStringify(value) {
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
    if (value && typeof value === 'object') {
      return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
    }
    return JSON.stringify(value);
  }

  async function sha256(text) {
    const bytes = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  async function buildFingerprint(record) {
    const core = {
      type: record.type,
      date: record.date,
      party: normalizeText(record.party),
      amount: Number(record.amount || 0).toFixed(2),
      taxAmount: Number(record.taxAmount || 0).toFixed(2),
      category: normalizeText(record.category),
      primaryActivity: record.primaryActivity,
      description: normalizeText(record.description),
      paymentMethod: normalizeText(record.paymentMethod),
      incomeCategory: normalizeText(record.incomeCategory),
      lineItems: (record.lineItems || []).map(li => ({
        description: normalizeText(li.description),
        category: normalizeText(li.category),
        activity: li.activity,
        amount: Number(li.amount || 0).toFixed(2)
      }))
    };
    return sha256(stableStringify(core));
  }

  function normalizeText(v) {
    return String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function flagsForRecord(record) {
    const out = [];
    if (!record.category) out.push('uncategorized');
    if (!record.notes?.trim() || !record.description?.trim()) out.push('missingInfo');
    if ((record.type === 'expense') && !(record.attachments || []).length) out.push('missingReceipt');
    if (record.photoReview) out.push('photoQueue');
    if (record.reimbursable) out.push('reimbursable');
    if (record.duplicateCandidate) out.push('duplicates');
    return out;
  }

  function createMetaDefaultsIfMissing() {
    state.meta = {
      settings: { ...META_DEFAULTS.settings, ...(state.meta.settings || {}) },
      categories: {
        expense: dedupeStrings([...(state.meta.categories?.expense || []), ...DEFAULT_EXPENSE_CATEGORIES]),
        income: dedupeStrings([...(state.meta.categories?.income || []), ...DEFAULT_INCOME_CATEGORIES])
      },
      activities: state.meta.activities?.length ? state.meta.activities : structuredClone(DEFAULT_ACTIVITIES),
      rules: Array.isArray(state.meta.rules) ? state.meta.rules : [],
      templates: Array.isArray(state.meta.templates) ? state.meta.templates : []
    };
  }

  function dedupeStrings(values) {
    return [...new Set(values.map(v => String(v).trim()).filter(Boolean))];
  }

  function normalizeRecord(record) {
    const clean = { ...record };
    clean.id = clean.id || uuid();
    clean.type = clean.type === 'income' ? 'income' : 'expense';
    clean.date = clean.date || new Date().toISOString().slice(0, 10);
    clean.party = clean.party || '';
    clean.paymentMethod = clean.paymentMethod || '';
    clean.amount = Number(clean.amount || 0);
    clean.taxAmount = Number(clean.taxAmount || 0);
    clean.category = clean.category || '';
    clean.incomeCategory = clean.incomeCategory || '';
    clean.primaryActivity = clean.primaryActivity || 'shared-overhead';
    clean.activityTags = Array.isArray(clean.activityTags) && clean.activityTags.length ? clean.activityTags : [clean.primaryActivity];
    clean.description = clean.description || '';
    clean.notes = clean.notes || '';
    clean.taxNotes = clean.taxNotes || '';
    clean.paperOriginal = !!clean.paperOriginal;
    clean.photoReview = !!clean.photoReview;
    clean.reimbursable = !!clean.reimbursable;
    clean.suggestedCategory = clean.suggestedCategory || '';
    clean.suggestionSource = clean.suggestionSource || '';
    clean.attachments = Array.isArray(clean.attachments) ? clean.attachments : [];
    clean.lineItems = Array.isArray(clean.lineItems) ? clean.lineItems.map(li => ({
      id: li.id || uuid(),
      description: li.description || '',
      category: li.category || clean.category || '',
      activity: li.activity || clean.primaryActivity,
      amount: Number(li.amount || 0)
    })) : [];
    clean.auditTrail = Array.isArray(clean.auditTrail) ? clean.auditTrail : [];
    clean.createdAt = clean.createdAt || new Date().toISOString();
    clean.updatedAt = new Date().toISOString();
    clean.fingerprint = clean.fingerprint || '';
    clean.flags = flagsForRecord(clean);
    return clean;
  }

  async function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STORE_RECORDS)) {
          const store = db.createObjectStore(STORE_RECORDS, { keyPath: 'id' });
          store.createIndex('date', 'date', { unique: false });
          store.createIndex('type', 'type', { unique: false });
          store.createIndex('fingerprint', 'fingerprint', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_ATTACHMENTS)) {
          db.createObjectStore(STORE_ATTACHMENTS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function tx(storeNames, mode = 'readonly') {
    const transaction = state.db.transaction(storeNames, mode);
    return { transaction, stores: Object.fromEntries(storeNames.map(name => [name, transaction.objectStore(name)])) };
  }

  async function getAll(storeName) {
    return new Promise((resolve, reject) => {
      const { stores } = tx([storeName]);
      const req = stores[storeName].getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function put(storeName, value) {
    return new Promise((resolve, reject) => {
      const { stores, transaction } = tx([storeName], 'readwrite');
      stores[storeName].put(value);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  }

  async function del(storeName, key) {
    return new Promise((resolve, reject) => {
      const { stores, transaction } = tx([storeName], 'readwrite');
      stores[storeName].delete(key);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  }

  async function bulkPut(storeName, values) {
    return new Promise((resolve, reject) => {
      const { stores, transaction } = tx([storeName], 'readwrite');
      values.forEach(v => stores[storeName].put(v));
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  }

  async function clearStore(storeName) {
    return new Promise((resolve, reject) => {
      const { stores, transaction } = tx([storeName], 'readwrite');
      stores[storeName].clear();
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  }

  async function saveMeta() {
    await put(STORE_META, { key: 'meta', value: state.meta });
  }

  async function loadState() {
    state.records = (await getAll(STORE_RECORDS)).map(normalizeRecord);
    const attachments = await getAll(STORE_ATTACHMENTS);
    state.attachments = new Map(attachments.map(a => [a.id, a]));
    const metaRec = (await getAll(STORE_META)).find(r => r.key === 'meta');
    state.meta = metaRec?.value || structuredClone(META_DEFAULTS);
    createMetaDefaultsIfMissing();
    await saveMeta();
  }

  function cacheEls() {
    [
      'dashboardYear','dashboardYear','reportYear','reportOutput','reportTitle','reportMeta','recordType','recordDate','recordParty','recordPaymentMethod','recordAmount','recordTaxAmount','recordCategory','recordIncomeCategory','recordPrimaryActivity','recordDescription','recordNotes','recordTaxNotes','recordPaperOriginal','recordPhotoReview','recordReimbursable','recordSuggestedCategory','activityCheckboxes','lineItemsBody','attachmentPreview','recordId','formStatus','filterSearch','filterType','filterYear','filterMonth','filterCategory','filterActivity','filterParty','filterAmountMin','filterAmountMax','filterFlags','filterSort','recordsTableBody','recordCountBadge','mergePreview','storageStats','ruleCategory','ruleActivity','templateCategory','templateActivity','settingBusinessName','settingDefaultYear','settingCurrency','settingTheme','settingAccountantLabel','activityLegend','expenseCategoryList','incomeCategoryList','rulesList','templateList'
    ].forEach(id => els[id] = $(id));
  }

  function setTheme(theme) {
    const resolved = theme === 'system'
      ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : theme;
    document.documentElement.dataset.theme = resolved;
  }

  function populateYearSelect(select, includeAll = false) {
    const years = new Set([new Date().getFullYear(), ...state.records.map(r => new Date(`${r.date}T00:00:00`).getFullYear())]);
    const sorted = [...years].sort((a, b) => b - a);
    select.innerHTML = includeAll ? '<option value="all">All</option>' : '';
    sorted.forEach(year => {
      const option = document.createElement('option');
      option.value = year;
      option.textContent = year;
      select.appendChild(option);
    });
  }

  function populateCategorySelect(select, type, includeBlank = false, includeAll = false) {
    const categories = state.meta.categories[type] || [];
    select.innerHTML = '';
    if (includeAll) select.appendChild(new Option('All', 'all'));
    if (includeBlank) select.appendChild(new Option('Select', ''));
    categories.forEach(c => select.appendChild(new Option(c, c)));
  }

  function populateActivitySelect(select, includeAll = false, includeBlank = false) {
    select.innerHTML = '';
    if (includeAll) select.appendChild(new Option('All', 'all'));
    if (includeBlank) select.appendChild(new Option('Select', ''));
    state.meta.activities.forEach(a => select.appendChild(new Option(a.name, a.id)));
  }

  function renderActivityCheckboxes(selected = ['shared-overhead']) {
    els.activityCheckboxes.innerHTML = state.meta.activities.map(a => `
      <label><input type="checkbox" value="${escapeHtml(a.id)}" ${selected.includes(a.id) ? 'checked' : ''}/> ${escapeHtml(a.name)}</label>
    `).join('');
  }

  function getActivityLabels(ids = []) {
    const map = new Map(state.meta.activities.map(a => [a.id, a.name]));
    return ids.map(id => map.get(id) || id);
  }

  function summarizeYear(year) {
    const records = state.records.filter(r => new Date(`${r.date}T00:00:00`).getFullYear() === Number(year));
    const income = sum(records.filter(r => r.type === 'income').map(r => r.amount));
    const expense = sum(records.filter(r => r.type === 'expense').map(r => r.amount));
    return { records, income, expense, net: income - expense };
  }

  function sum(values) { return values.reduce((a, b) => a + Number(b || 0), 0); }

  function renderDashboard() {
    populateYearSelect(els.dashboardYear);
    if (!els.dashboardYear.value) els.dashboardYear.value = String(state.meta.settings.defaultYear || new Date().getFullYear());
    const year = Number(els.dashboardYear.value);
    const { records, income, expense, net } = summarizeYear(year);
    $('statIncome').textContent = money(income);
    $('statExpense').textContent = money(expense);
    $('statNet').textContent = money(net);
    $('statNeedsReview').textContent = records.filter(r => flagsForRecord(r).length).length;

    const actWrap = $('activityTotals');
    actWrap.innerHTML = '';
    const max = Math.max(1, ...state.meta.activities.map(a => {
      const total = sum(records.filter(r => r.activityTags.includes(a.id)).map(r => r.amount));
      return total;
    }));
    state.meta.activities.forEach(a => {
      const related = records.filter(r => r.activityTags.includes(a.id));
      const incomeTotal = sum(related.filter(r => r.type === 'income').map(r => r.amount));
      const expenseTotal = sum(related.filter(r => r.type === 'expense').map(r => r.amount));
      const total = incomeTotal + expenseTotal;
      const row = document.createElement('div');
      row.className = 'activity-row';
      row.innerHTML = `
        <div class="activity-row-head"><strong>${escapeHtml(a.name)}</strong><span>${money(incomeTotal - expenseTotal)} net</span></div>
        <div class="progress"><span style="width:${Math.max(5, (total / max) * 100)}%"></span></div>
        <div class="muted">Income ${money(incomeTotal)} · Expense ${money(expenseTotal)}</div>
      `;
      actWrap.appendChild(row);
    });

    const trendWrap = $('monthlyTrend');
    trendWrap.innerHTML = '';
    const months = Array.from({ length: 12 }, (_, i) => i + 1).map(month => {
      const mRecords = records.filter(r => Number(r.date.slice(5, 7)) === month);
      const netMonth = sum(mRecords.filter(r => r.type === 'income').map(r => r.amount)) - sum(mRecords.filter(r => r.type === 'expense').map(r => r.amount));
      return { month, value: netMonth };
    });
    const trendMax = Math.max(1, ...months.map(m => Math.abs(m.value)));
    months.forEach(m => {
      const row = document.createElement('div');
      row.className = 'mini-bar-row';
      row.innerHTML = `<span>${monthName(m.month)}</span><div class="mini-bar-track"><div class="mini-bar-fill" style="width:${(Math.abs(m.value)/trendMax)*100}%"></div></div><span>${money(m.value)}</span>`;
      trendWrap.appendChild(row);
    });

    renderList($('recentEntries'), state.records.sort((a,b)=>b.date.localeCompare(a.date)).slice(0,7), recordListItem);

    const review = records.filter(r => flagsForRecord(r).length).slice(0,10);
    renderList($('reviewQueues'), review, r => {
      const flags = flagsForRecord(r).map(flagPill).join('');
      return `<div class="list-item"><h4>${escapeHtml(r.party || 'Untitled')} · ${money(r.amount)}</h4><p>${fmtDate(r.date)} · ${escapeHtml(r.category || 'No category')}</p><div class="flag-list top-gap">${flags}</div></div>`;
    });

    const topCats = Object.entries(groupTotals(records.filter(r => r.type === 'expense'), r => r.category || 'Uncategorized')).sort((a,b)=>b[1]-a[1]).slice(0,8);
    renderList($('topExpenseCategories'), topCats, ([name, total]) => `<div class="list-item"><div class="topline"><strong>${escapeHtml(name)}</strong><span>${money(total)}</span></div></div>`);

    const vendors = Object.entries(groupCount(records, r => normalizeText(r.party))).filter(([name,count]) => name && count > 1).sort((a,b)=>b[1]-a[1]).slice(0,8);
    renderList($('recurringVendors'), vendors, ([name,count]) => `<div class="list-item"><div class="topline"><strong>${escapeHtml(name)}</strong><span>${count} records</span></div></div>`);

    const photoQueue = records.filter(r => r.photoReview).slice(0,8);
    renderList($('photoQueue'), photoQueue, r => `<div class="list-item"><h4>${escapeHtml(r.party)}</h4><p>${fmtDate(r.date)} · ${(r.attachments||[]).length} image(s)</p></div>`);
  }

  function flagPill(flag) {
    const labels = {
      uncategorized:['Uncategorized','warning'], missingInfo:['Missing info','danger'], missingReceipt:['Missing receipt','danger'], photoQueue:['Photo queue','neutral'], reimbursable:['Reimbursable','success'], duplicates:['Possible duplicate','warning']
    };
    const [label, cls] = labels[flag] || [flag, 'neutral'];
    return `<span class="pill ${cls}">${label}</span>`;
  }

  function recordListItem(r) {
    return `<div class="list-item"><h4>${escapeHtml(r.party || 'Untitled')} <span class="muted">${money(r.amount)}</span></h4><p>${fmtDate(r.date)} · ${escapeHtml(r.type)} · ${escapeHtml(r.category || 'No category')}</p></div>`;
  }

  function renderList(container, items, itemRenderer) {
    if (!items.length) {
      container.innerHTML = document.getElementById('listEmptyTemplate').innerHTML;
      return;
    }
    container.innerHTML = items.map(itemRenderer).join('');
  }

  function groupTotals(arr, keyFn) {
    return arr.reduce((acc, item) => {
      const key = keyFn(item);
      acc[key] = (acc[key] || 0) + Number(item.amount || 0);
      return acc;
    }, {});
  }

  function groupCount(arr, keyFn) {
    return arr.reduce((acc, item) => {
      const key = keyFn(item);
      acc[key] = (acc[key] || 0) + 1;
      return acc;
    }, {});
  }

  function readFormRecord() {
    const selectedActivities = [...els.activityCheckboxes.querySelectorAll('input[type="checkbox"]:checked')].map(i => i.value);
    const record = normalizeRecord({
      id: els.recordId.value || uuid(),
      type: els.recordType.value,
      date: els.recordDate.value,
      party: els.recordParty.value.trim(),
      paymentMethod: els.recordPaymentMethod.value,
      amount: Number(els.recordAmount.value || 0),
      taxAmount: Number(els.recordTaxAmount.value || 0),
      category: els.recordCategory.value,
      incomeCategory: els.recordIncomeCategory.value,
      primaryActivity: els.recordPrimaryActivity.value,
      activityTags: selectedActivities.length ? selectedActivities : [els.recordPrimaryActivity.value],
      description: els.recordDescription.value.trim(),
      notes: els.recordNotes.value.trim(),
      taxNotes: els.recordTaxNotes.value.trim(),
      paperOriginal: els.recordPaperOriginal.checked,
      photoReview: els.recordPhotoReview.checked,
      reimbursable: els.recordReimbursable.checked,
      suggestedCategory: els.recordSuggestedCategory.value.trim(),
      attachments: state.attachmentDrafts.map(a => a.id),
      lineItems: state.lineItems.slice(),
      auditTrail: state.records.find(r => r.id === els.recordId.value)?.auditTrail || []
    });
    return record;
  }

  function setFormRecord(record = null) {
    const r = record || normalizeRecord({ type: 'expense', primaryActivity: 'gallery', activityTags: ['gallery'], amount: 0, taxAmount: 0 });
    state.currentEditId = r.id || null;
    els.recordId.value = r.id || '';
    els.recordType.value = r.type;
    els.recordDate.value = r.date || new Date().toISOString().slice(0,10);
    els.recordParty.value = r.party || '';
    els.recordPaymentMethod.value = r.paymentMethod || '';
    els.recordAmount.value = r.amount || '';
    els.recordTaxAmount.value = r.taxAmount || 0;
    refreshRecordCategoryOptions();
    els.recordCategory.value = r.category || '';
    els.recordIncomeCategory.value = r.incomeCategory || '';
    els.recordPrimaryActivity.value = r.primaryActivity || 'shared-overhead';
    renderActivityCheckboxes(r.activityTags || [r.primaryActivity || 'shared-overhead']);
    els.recordDescription.value = r.description || '';
    els.recordNotes.value = r.notes || '';
    els.recordTaxNotes.value = r.taxNotes || '';
    els.recordPaperOriginal.checked = !!r.paperOriginal;
    els.recordPhotoReview.checked = !!r.photoReview;
    els.recordReimbursable.checked = !!r.reimbursable;
    els.recordSuggestedCategory.value = r.suggestedCategory || '';
    state.lineItems = (r.lineItems || []).map(li => ({ ...li }));
    state.attachmentDrafts = (r.attachments || []).map(id => state.attachments.get(id)).filter(Boolean).map(a => ({ ...a, persisted: true }));
    renderLineItems();
    renderAttachmentDrafts();
    applyRuleSuggestion();
    $('formStatus').textContent = r.id ? `Editing record ${r.id.slice(0,8)}…` : 'New record';
  }

  function refreshRecordCategoryOptions() {
    populateCategorySelect(els.recordCategory, els.recordType.value === 'income' ? 'income' : 'expense', true, false);
    populateCategorySelect(els.recordIncomeCategory, 'income', true, false);
  }

  async function saveRecord(record) {
    record.flags = flagsForRecord(record);
    const existing = state.records.find(r => r.id === record.id);
    const originalSnapshot = existing ? JSON.parse(JSON.stringify(existing)) : null;
    record.fingerprint = await buildFingerprint(record);
    const auditEvent = {
      id: uuid(),
      at: new Date().toISOString(),
      action: existing ? 'edited' : 'created',
      originalCategory: originalSnapshot?.category || '',
      finalCategory: record.category,
      originalSnapshot,
      editedSnapshot: JSON.parse(JSON.stringify(record))
    };
    record.auditTrail = [...(existing?.auditTrail || record.auditTrail || []), auditEvent];

    for (const attachment of state.attachmentDrafts) {
      await put(STORE_ATTACHMENTS, attachment);
      state.attachments.set(attachment.id, attachment);
    }
    await put(STORE_RECORDS, record);
    const idx = state.records.findIndex(r => r.id === record.id);
    if (idx >= 0) state.records[idx] = record; else state.records.push(record);
    setFormRecord(null);
    renderAll();
  }

  function renderLineItems() {
    if (!state.lineItems.length) {
      els.lineItemsBody.innerHTML = '<tr><td colspan="5" class="muted">No line items</td></tr>';
      return;
    }
    els.lineItemsBody.innerHTML = state.lineItems.map(li => `
      <tr>
        <td><input class="inline-input line-desc" data-id="${li.id}" value="${escapeHtml(li.description)}" /></td>
        <td><select class="inline-input line-category" data-id="${li.id}">${(state.meta.categories[els.recordType.value] || []).map(c => `<option ${c===li.category?'selected':''}>${escapeHtml(c)}</option>`).join('')}</select></td>
        <td><select class="inline-input line-activity" data-id="${li.id}">${state.meta.activities.map(a => `<option value="${a.id}" ${a.id===li.activity?'selected':''}>${escapeHtml(a.name)}</option>`).join('')}</select></td>
        <td><input class="inline-input line-amount" data-id="${li.id}" type="number" step="0.01" value="${li.amount}" /></td>
        <td><button class="btn small danger remove-line" data-id="${li.id}" type="button">Remove</button></td>
      </tr>`).join('');
  }

  function renderAttachmentDrafts() {
    if (!state.attachmentDrafts.length) {
      els.attachmentPreview.innerHTML = '<div class="empty-state">No images attached.</div>';
      return;
    }
    els.attachmentPreview.innerHTML = state.attachmentDrafts.map(att => `
      <div class="attachment-card">
        <img src="${att.dataUrl}" style="transform: rotate(${att.rotation || 0}deg)" alt="Receipt image" />
        <div class="attachment-tools">
          <button type="button" class="rotate-attachment" data-id="${att.id}">Rotate</button>
          <button type="button" class="remove-attachment" data-id="${att.id}">Remove</button>
        </div>
        <div class="attachment-meta">${escapeHtml(att.name || 'receipt')} · ${Math.round((att.size || 0)/1024)} KB</div>
      </div>
    `).join('');
  }

  function applyRuleSuggestion() {
    const type = els.recordType.value;
    refreshRecordCategoryOptions();
    const party = normalizeText(els.recordParty.value);
    const description = normalizeText(`${els.recordDescription.value} ${els.recordNotes.value}`);
    const rules = state.meta.rules.filter(rule => rule.appliesTo === type || rule.appliesTo === 'both');
    const hit = rules.find(rule => {
      const needle = normalizeText(rule.matchValue);
      return rule.matchType === 'vendor' ? party.includes(needle) : description.includes(needle);
    });
    if (hit) {
      els.recordSuggestedCategory.value = hit.category || '';
      if (!els.recordCategory.value) els.recordCategory.value = hit.category || '';
      if (!els.recordPrimaryActivity.value && hit.activity) els.recordPrimaryActivity.value = hit.activity;
    } else {
      els.recordSuggestedCategory.value = '';
    }
  }

  function renderRecords() {
    populateYearSelect(els.filterYear, true);
    populateCategorySelect(els.filterCategory, els.filterType.value === 'income' ? 'income' : 'expense', false, true);
    populateActivitySelect(els.filterActivity, true);

    let rows = state.records.slice();
    const q = normalizeText(els.filterSearch.value);
    if (q) rows = rows.filter(r => normalizeText(`${r.party} ${r.description} ${r.notes} ${r.category} ${r.incomeCategory} ${r.taxNotes} ${r.fingerprint}`).includes(q));
    if (els.filterType.value !== 'all') rows = rows.filter(r => r.type === els.filterType.value);
    if (els.filterYear.value !== 'all') rows = rows.filter(r => r.date.slice(0,4) === els.filterYear.value);
    if (els.filterMonth.value !== 'all') rows = rows.filter(r => String(Number(r.date.slice(5,7))) === els.filterMonth.value);
    if (els.filterCategory.value !== 'all') rows = rows.filter(r => (r.category || r.incomeCategory) === els.filterCategory.value);
    if (els.filterActivity.value !== 'all') rows = rows.filter(r => r.activityTags.includes(els.filterActivity.value));
    if (els.filterParty.value.trim()) rows = rows.filter(r => normalizeText(r.party).includes(normalizeText(els.filterParty.value)));
    if (els.filterAmountMin.value) rows = rows.filter(r => r.amount >= Number(els.filterAmountMin.value));
    if (els.filterAmountMax.value) rows = rows.filter(r => r.amount <= Number(els.filterAmountMax.value));
    if (els.filterFlags.value !== 'all') rows = rows.filter(r => flagsForRecord(r).includes(els.filterFlags.value));
    if (state.filters.quick) rows = applyQuickFilter(rows, state.filters.quick);
    rows = sortRows(rows, els.filterSort.value);
    $('recordCountBadge').textContent = String(rows.length);

    if (!rows.length) {
      els.recordsTableBody.innerHTML = '<tr><td colspan="9" class="muted">No matching records.</td></tr>';
      return;
    }

    els.recordsTableBody.innerHTML = rows.map(r => {
      const flags = flagsForRecord(r).map(flagPill).join('');
      return `<tr>
        <td><input type="checkbox" class="record-select" value="${r.id}" ${state.selectedRecordIds.has(r.id) ? 'checked' : ''}></td>
        <td>${fmtDate(r.date)}</td>
        <td>${escapeHtml(r.type)}</td>
        <td><div class="record-title">${escapeHtml(r.party || 'Untitled')}</div><div class="muted">${escapeHtml(r.description || '')}</div></td>
        <td>${escapeHtml(r.category || r.incomeCategory || '—')}</td>
        <td>${escapeHtml(getActivityLabels([r.primaryActivity])[0] || '—')}</td>
        <td>${money(r.amount)}</td>
        <td><div class="flag-list">${flags || '<span class="muted">—</span>'}</div></td>
        <td><button class="btn small secondary open-record" data-id="${r.id}" type="button">Open</button></td>
      </tr>`;
    }).join('');
  }

  function applyQuickFilter(rows, filter) {
    switch (filter) {
      case 'uncategorized': return rows.filter(r => !r.category);
      case 'missingInfo': return rows.filter(r => flagsForRecord(r).includes('missingInfo'));
      case 'missingReceipt': return rows.filter(r => flagsForRecord(r).includes('missingReceipt'));
      case 'photoQueue': return rows.filter(r => r.photoReview);
      case 'sharedOverhead': return rows.filter(r => r.primaryActivity === 'shared-overhead' || r.activityTags.includes('shared-overhead'));
      default: return rows;
    }
  }

  function sortRows(rows, sortValue) {
    const arr = rows.slice();
    switch (sortValue) {
      case 'date_asc': return arr.sort((a,b)=>a.date.localeCompare(b.date));
      case 'amount_desc': return arr.sort((a,b)=>b.amount-a.amount);
      case 'amount_asc': return arr.sort((a,b)=>a.amount-b.amount);
      case 'party_asc': return arr.sort((a,b)=>a.party.localeCompare(b.party));
      case 'category_asc': return arr.sort((a,b)=>(a.category||'').localeCompare(b.category||''));
      default: return arr.sort((a,b)=>b.date.localeCompare(a.date) || b.updatedAt.localeCompare(a.updatedAt));
    }
  }

  function renderCategories() {
    const render = (container, type) => {
      container.innerHTML = (state.meta.categories[type] || []).map(cat => `
        <div class="editable-item">
          <div><h4>${escapeHtml(cat)}</h4><p>${type === 'expense' ? 'Expense' : 'Income'} category</p></div>
          <div class="editable-actions">
            <button class="btn small ghost rename-category" data-type="${type}" data-value="${escapeHtml(cat)}" type="button">Rename</button>
            <button class="btn small danger delete-category" data-type="${type}" data-value="${escapeHtml(cat)}" type="button">Delete</button>
          </div>
        </div>`).join('') || '<div class="empty-state">No categories</div>';
    };
    render(els.expenseCategoryList, 'expense');
    render(els.incomeCategoryList, 'income');
  }

  function renderRules() {
    if (!state.meta.rules.length) {
      els.rulesList.innerHTML = '<div class="empty-state">No rules yet.</div>';
      return;
    }
    els.rulesList.innerHTML = state.meta.rules.map(rule => `
      <div class="editable-item">
        <div>
          <h4>${escapeHtml(rule.name)}</h4>
          <p>${escapeHtml(rule.matchType)} contains “${escapeHtml(rule.matchValue)}” → ${escapeHtml(rule.category || 'No category')} · ${escapeHtml(getActivityLabels([rule.activity])[0] || 'No activity')}</p>
        </div>
        <div class="editable-actions"><button class="btn small danger delete-rule" data-id="${rule.id}" type="button">Delete</button></div>
      </div>`).join('');
  }

  function renderTemplates() {
    if (!state.meta.templates.length) {
      els.templateList.innerHTML = '<div class="empty-state">No templates yet.</div>';
      return;
    }
    els.templateList.innerHTML = state.meta.templates.map(t => `
      <div class="editable-item">
        <div>
          <h4>${escapeHtml(t.name)}</h4>
          <p>${escapeHtml(t.type)} · ${escapeHtml(t.party || 'No party')} · ${t.amount ? money(t.amount) : 'No amount'} · ${escapeHtml(t.category || '')}</p>
        </div>
        <div class="editable-actions">
          <button class="btn small secondary use-template" data-id="${t.id}" type="button">Use</button>
          <button class="btn small danger delete-template" data-id="${t.id}" type="button">Delete</button>
        </div>
      </div>`).join('');
  }

  function renderActivityLegend() {
    els.activityLegend.innerHTML = state.meta.activities.map(a => `<div class="list-item"><strong>${escapeHtml(a.name)}</strong></div>`).join('');
  }

  function renderReport(type = 'profitLoss') {
    populateYearSelect(els.reportYear);
    if (!els.reportYear.value) els.reportYear.value = String(state.meta.settings.defaultYear);
    const year = Number(els.reportYear.value);
    const records = state.records.filter(r => Number(r.date.slice(0,4)) === year);
    let title = 'Report output';
    let html = '';

    if (type === 'profitLoss') {
      const income = sum(records.filter(r => r.type === 'income').map(r => r.amount));
      const expense = sum(records.filter(r => r.type === 'expense').map(r => r.amount));
      title = 'Profit / loss summary';
      html = `<table class="report-table"><tr><th>Metric</th><th>Amount</th></tr><tr><td>Total income</td><td>${money(income)}</td></tr><tr><td>Total expenses</td><td>${money(expense)}</td></tr><tr><td>Net</td><td>${money(income-expense)}</td></tr></table>`;
    }
    if (type === 'monthlyExpense' || type === 'monthlyIncome') {
      const targetType = type === 'monthlyExpense' ? 'expense' : 'income';
      title = `${targetType === 'expense' ? 'Monthly expense' : 'Monthly income'} summary`;
      const monthly = Array.from({ length: 12 }, (_, i) => i + 1).map(m => ({ month: monthName(m), total: sum(records.filter(r => r.type === targetType && Number(r.date.slice(5,7)) === m).map(r => r.amount)) }));
      html = reportTable(['Month','Total'], monthly.map(r => [r.month, money(r.total)]));
    }
    if (type === 'annualExpense' || type === 'annualIncome') {
      const targetType = type === 'annualExpense' ? 'expense' : 'income';
      title = `${targetType === 'expense' ? 'Annual expense' : 'Annual income'} summary`;
      const totals = Object.entries(groupTotals(records.filter(r => r.type === targetType), r => targetType === 'expense' ? (r.category || 'Uncategorized') : (r.incomeCategory || r.category || 'Uncategorized'))).sort((a,b)=>b[1]-a[1]);
      html = reportTable(['Category','Total'], totals.map(([k,v]) => [k, money(v)]));
    }
    if (type === 'categoryTotals') {
      title = 'Totals by category';
      const totals = Object.entries(groupTotals(records, r => r.category || r.incomeCategory || 'Uncategorized')).sort((a,b)=>b[1]-a[1]);
      html = reportTable(['Category','Total'], totals.map(([k,v]) => [k, money(v)]));
    }
    if (type === 'activityTotals') {
      title = 'Totals by business activity';
      const rows = state.meta.activities.map(a => {
        const income = sum(records.filter(r => r.type === 'income' && r.activityTags.includes(a.id)).map(r => r.amount));
        const expense = sum(records.filter(r => r.type === 'expense' && r.activityTags.includes(a.id)).map(r => r.amount));
        return [a.name, money(income), money(expense), money(income-expense)];
      });
      html = reportTable(['Activity','Income','Expense','Net'], rows);
    }
    if (type === 'uncategorized') {
      title = 'Uncategorized report';
      const rows = records.filter(r => !r.category).map(r => [fmtDate(r.date), r.type, r.party, money(r.amount)]);
      html = reportTable(['Date','Type','Vendor / Customer','Amount'], rows);
    }
    if (type === 'missingReceipt') {
      title = 'Missing receipt report';
      const rows = records.filter(r => flagsForRecord(r).includes('missingReceipt')).map(r => [fmtDate(r.date), r.party, r.category, money(r.amount)]);
      html = reportTable(['Date','Vendor','Category','Amount'], rows);
    }
    if (type === 'audit') {
      title = 'Audit review report';
      const auditRows = records.flatMap(r => (r.auditTrail || []).map(a => [fmtDate(a.at.slice(0,10)), r.party, a.action, a.originalCategory || '—', a.finalCategory || '—']));
      html = reportTable(['Date','Record','Action','Original category','Final category'], auditRows);
    }
    if (type === 'taxYear') {
      title = 'Tax-year summary';
      const income = sum(records.filter(r => r.type === 'income').map(r => r.amount));
      const expense = sum(records.filter(r => r.type === 'expense').map(r => r.amount));
      const uncategorized = records.filter(r => !r.category).length;
      const missing = records.filter(r => flagsForRecord(r).includes('missingReceipt')).length;
      html = `
        <div class="stack compact">
          <div class="list-item"><h4>${year} tax-year summary</h4><p>Income ${money(income)} · Expenses ${money(expense)} · Net ${money(income-expense)}</p></div>
          ${reportTable(['Check','Value'], [['Uncategorized records', uncategorized], ['Missing receipts', missing], ['Records needing review', records.filter(r => flagsForRecord(r).length).length]])}
        </div>`;
    }

    state.reportTitle = title;
    state.reportHtml = html || '<div class="empty-state">No rows for this report.</div>';
    els.reportTitle.textContent = title;
    els.reportMeta.textContent = `${year}`;
    els.reportOutput.innerHTML = state.reportHtml;
  }

  function reportTable(headers, rows) {
    if (!rows.length) return '<div class="empty-state">No rows.</div>';
    return `<table class="report-table"><thead><tr>${headers.map(h => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(cell => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  }

  function renderStorageStats() {
    const attachmentBytes = [...state.attachments.values()].reduce((a,b)=>a + Number(b.size||0),0);
    els.storageStats.innerHTML = `Records: ${state.records.length}<br>Attachments: ${state.attachments.size}<br>Approx. attachment storage: ${(attachmentBytes/1024/1024).toFixed(2)} MB`;
  }

  function exportFilename(prefix, ext) {
    return `${prefix}-${new Date().toISOString().slice(0,19).replace(/[:T]/g,'-')}.${ext}`;
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  async function exportJsonBackup() {
    const payload = {
      app: 'rpg-bookkeeping',
      version: 1,
      exportedAt: new Date().toISOString(),
      meta: state.meta,
      records: state.records,
      attachments: [...state.attachments.values()]
    };
    downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), exportFilename('rpg-bookkeeping-backup', 'json'));
  }

  function exportCsv(records = state.records) {
    const headers = ['id','date','type','party','description','category','incomeCategory','primaryActivity','activityTags','paymentMethod','amount','taxAmount','paperOriginal','photoReview','reimbursable','notes','taxNotes','fingerprint'];
    const rows = records.map(r => headers.map(h => {
      const val = h === 'activityTags' ? (r.activityTags || []).join('|') : (r[h] ?? '');
      return `"${String(val).replace(/"/g,'""')}"`;
    }).join(','));
    const csv = [headers.join(','), ...rows].join('\n');
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), exportFilename('rpg-bookkeeping-records', 'csv'));
  }

  function exportHtmlReport() {
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(state.reportTitle)}</title><style>body{font-family:Arial,sans-serif;padding:24px;color:#222}table{width:100%;border-collapse:collapse}th,td{padding:8px;border-bottom:1px solid #ccc;text-align:left}h1{margin-top:0}</style></head><body><h1>${escapeHtml(state.reportTitle)}</h1>${state.reportHtml}</body></html>`;
    downloadBlob(new Blob([html], { type: 'text/html' }), exportFilename('rpg-bookkeeping-report', 'html'));
  }

  async function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  async function onAttachmentFiles(files) {
    const uploads = [];
    for (const file of files) {
      const dataUrl = await fileToDataUrl(file);
      uploads.push({ id: uuid(), name: file.name || 'receipt', type: file.type, size: file.size, createdAt: new Date().toISOString(), dataUrl, rotation: 0 });
    }
    state.attachmentDrafts.push(...uploads);
    renderAttachmentDrafts();
  }

  async function previewImport(file) {
    if (!file) return null;
    const text = await file.text();
    const payload = JSON.parse(text);
    const preview = await analyzeImport(payload);
    state.importPreview = { payload, preview };
    renderImportPreview();
    return preview;
  }

  async function analyzeImport(payload) {
    const currentById = new Map(state.records.map(r => [r.id, r]));
    const currentByFp = new Map(state.records.map(r => [r.fingerprint, r]));
    const incomingRecords = (payload.records || []).map(normalizeRecord);
    let identicalById = 0;
    let identicalByFingerprint = 0;
    let newRecords = 0;
    const duplicateCandidates = [];
    for (const rec of incomingRecords) {
      rec.fingerprint = rec.fingerprint || await buildFingerprint(rec);
      if (currentById.has(rec.id)) { identicalById++; continue; }
      if (currentByFp.has(rec.fingerprint)) { identicalByFingerprint++; duplicateCandidates.push({ incoming: rec, existing: currentByFp.get(rec.fingerprint) }); continue; }
      const near = state.records.find(existing => existing.date === rec.date && normalizeText(existing.party) === normalizeText(rec.party) && Math.abs(existing.amount - rec.amount) < 0.009);
      if (near) duplicateCandidates.push({ incoming: rec, existing: near }); else newRecords++;
    }
    return { incomingRecords, identicalById, identicalByFingerprint, newRecords, duplicateCandidates, attachments: payload.attachments || [], meta: payload.meta || {} };
  }

  function renderImportPreview() {
    if (!state.importPreview) {
      els.mergePreview.innerHTML = '<div class="empty-state">No import file loaded.</div>';
      return;
    }
    const p = state.importPreview.preview;
    els.mergePreview.innerHTML = `
      <div class="stack compact">
        <div class="list-item"><h4>Import summary</h4><p>Incoming records: ${p.incomingRecords.length} · New records: ${p.newRecords} · Same ID: ${p.identicalById} · Same fingerprint: ${p.identicalByFingerprint} · Duplicate candidates: ${p.duplicateCandidates.length}</p></div>
        <div class="list-item"><h4>Duplicate candidates</h4>${p.duplicateCandidates.length ? p.duplicateCandidates.slice(0,25).map(pair => `<p>${escapeHtml(pair.incoming.party)} · ${fmtDate(pair.incoming.date)} · ${money(pair.incoming.amount)}</p>`).join('') : '<p>No duplicate candidates.</p>'}</div>
      </div>`;
  }

  async function mergeImport(replaceAll = false) {
    if (!state.importPreview) return;
    const { payload, preview } = state.importPreview;
    if (replaceAll) {
      await clearStore(STORE_RECORDS); await clearStore(STORE_ATTACHMENTS); await clearStore(STORE_META);
      state.records = [];
      state.attachments.clear();
      state.meta = structuredClone(META_DEFAULTS);
    }

    const existingFp = new Set(state.records.map(r => r.fingerprint));
    const existingIds = new Set(state.records.map(r => r.id));
    const toInsert = [];
    for (const rec of preview.incomingRecords) {
      rec.fingerprint = rec.fingerprint || await buildFingerprint(rec);
      const near = state.records.find(existing => existing.date === rec.date && normalizeText(existing.party) === normalizeText(rec.party) && Math.abs(existing.amount - rec.amount) < 0.009);
      if (existingIds.has(rec.id)) continue;
      if (existingFp.has(rec.fingerprint)) continue;
      if (near) {
        rec.duplicateCandidate = true;
        near.duplicateCandidate = true;
        await put(STORE_RECORDS, near);
      }
      toInsert.push(rec);
      existingFp.add(rec.fingerprint);
      existingIds.add(rec.id);
    }
    if (toInsert.length) await bulkPut(STORE_RECORDS, toInsert);
    toInsert.forEach(rec => state.records.push(rec));

    const incomingAttachments = payload.attachments || [];
    const newAtts = incomingAttachments.filter(a => !state.attachments.has(a.id));
    if (newAtts.length) await bulkPut(STORE_ATTACHMENTS, newAtts);
    newAtts.forEach(a => state.attachments.set(a.id, a));

    state.meta.categories.expense = dedupeStrings([...(state.meta.categories.expense || []), ...(payload.meta?.categories?.expense || [])]);
    state.meta.categories.income = dedupeStrings([...(state.meta.categories.income || []), ...(payload.meta?.categories?.income || [])]);
    state.meta.rules = mergeById(state.meta.rules, payload.meta?.rules || []);
    state.meta.templates = mergeById(state.meta.templates, payload.meta?.templates || []);
    await saveMeta();
    state.importPreview = null;
    renderImportPreview();
    renderAll();
  }

  function mergeById(existing, incoming) {
    const map = new Map(existing.map(v => [v.id, v]));
    incoming.forEach(v => { if (!map.has(v.id)) map.set(v.id, v); });
    return [...map.values()];
  }

  function buildRecordDetailHtml(record) {
    const attachments = (record.attachments || []).map(id => state.attachments.get(id)).filter(Boolean);
    return `
      <div class="modal-head"><h3>${escapeHtml(record.party || 'Record')}</h3><button class="btn ghost" data-close-modal="1">Close</button></div>
      <div class="modal-body stack">
        <div class="list-item"><div class="topline"><strong>${escapeHtml(record.type)}</strong><span>${money(record.amount)}</span></div><p>${fmtDate(record.date)} · ${escapeHtml(record.category || record.incomeCategory || 'No category')} · ${escapeHtml(getActivityLabels([record.primaryActivity])[0] || '')}</p></div>
        <div class="list-item"><h4>Notes</h4><p class="prewrap">${escapeHtml(record.notes || '—')}</p></div>
        <div class="list-item"><h4>Tax notes</h4><p class="prewrap">${escapeHtml(record.taxNotes || '—')}</p></div>
        <div class="list-item"><h4>Audit trail</h4>${(record.auditTrail || []).slice(-10).reverse().map(a => `<p>${fmtDate(a.at.slice(0,10))} · ${escapeHtml(a.action)} · ${escapeHtml(a.originalCategory || '—')} → ${escapeHtml(a.finalCategory || '—')}</p>`).join('') || '<p>—</p>'}</div>
        <div class="list-item"><h4>Attachments</h4>${attachments.length ? `<div class="attachment-grid">${attachments.map(a => `<div class="attachment-card"><img src="${a.dataUrl}" alt="Receipt"></div>`).join('')}</div>` : '<p>None</p>'}</div>
      </div>
      <div class="modal-foot"><button class="btn secondary edit-record" data-id="${record.id}">Edit</button><button class="btn danger delete-record" data-id="${record.id}">Delete</button></div>`;
  }

  function openRecordDetail(id) {
    const record = state.records.find(r => r.id === id);
    if (!record) return;
    const dialog = $('recordDetailDialog');
    dialog.innerHTML = buildRecordDetailHtml(record);
    dialog.showModal();
  }

  async function deleteRecord(id) {
    const record = state.records.find(r => r.id === id);
    if (!record) return;
    for (const attId of (record.attachments || [])) {
      const stillUsed = state.records.some(r => r.id !== id && (r.attachments || []).includes(attId));
      if (!stillUsed) {
        await del(STORE_ATTACHMENTS, attId);
        state.attachments.delete(attId);
      }
    }
    await del(STORE_RECORDS, id);
    state.records = state.records.filter(r => r.id !== id);
    renderAll();
  }

  function makeConfirm(title, message, actions) {
    const dialog = $('confirmDialog');
    dialog.innerHTML = `
      <div class="modal-head"><h3>${escapeHtml(title)}</h3></div>
      <div class="modal-body"><p class="prewrap">${escapeHtml(message)}</p></div>
      <div class="modal-foot">${actions.map(a => `<button class="btn ${a.className || 'secondary'}" data-confirm-action="${a.id}">${escapeHtml(a.label)}</button>`).join('')}</div>`;
    dialog.showModal();
    return new Promise(resolve => {
      dialog.onclick = (e) => {
        const btn = e.target.closest('[data-confirm-action]');
        if (!btn) return;
        const action = actions.find(a => a.id === btn.dataset.confirmAction);
        dialog.close();
        resolve(action?.id || null);
      };
    });
  }

  async function handleBulkAssign() {
    const ids = [...state.selectedRecordIds];
    if (!ids.length) return;
    const category = prompt('Assign category to selected records:');
    if (!category) return;
    for (const id of ids) {
      const record = state.records.find(r => r.id === id);
      if (!record) continue;
      record.category = category;
      record.updatedAt = new Date().toISOString();
      record.flags = flagsForRecord(record);
      record.fingerprint = await buildFingerprint(record);
      await put(STORE_RECORDS, record);
    }
    renderAll();
  }

  async function markSelectedReviewed() {
    for (const id of state.selectedRecordIds) {
      const record = state.records.find(r => r.id === id);
      if (!record) continue;
      record.photoReview = false;
      if (!record.notes) record.notes = 'Reviewed';
      record.flags = flagsForRecord(record);
      await put(STORE_RECORDS, record);
    }
    renderAll();
  }

  async function deleteSelected() {
    const ids = [...state.selectedRecordIds];
    if (!ids.length) return;
    const choice = await makeConfirm('Delete selected records', `Delete ${ids.length} selected record(s)? This cannot be undone.`, [
      { id: 'cancel', label: 'Cancel', className: 'ghost' },
      { id: 'delete', label: 'Delete', className: 'danger' }
    ]);
    if (choice !== 'delete') return;
    for (const id of ids) await deleteRecord(id);
    state.selectedRecordIds.clear();
    renderAll();
  }

  async function renameCategory(type, oldName) {
    const next = prompt('Rename category', oldName);
    if (!next || next === oldName) return;
    state.meta.categories[type] = state.meta.categories[type].map(c => c === oldName ? next : c);
    state.records.forEach(r => { if (r.category === oldName) r.category = next; if (r.incomeCategory === oldName) r.incomeCategory = next; });
    await saveMeta();
    await bulkPut(STORE_RECORDS, state.records);
    renderAll();
  }

  async function deleteCategory(type, name) {
    state.meta.categories[type] = state.meta.categories[type].filter(c => c !== name);
    await saveMeta();
    renderAll();
  }

  async function addCategory(type) {
    const value = prompt(`New ${type} category name:`);
    if (!value) return;
    state.meta.categories[type] = dedupeStrings([...(state.meta.categories[type] || []), value]);
    await saveMeta();
    renderAll();
  }

  async function saveRule(form) {
    const rule = {
      id: uuid(),
      name: $('ruleName').value.trim(),
      matchType: $('ruleMatchType').value,
      matchValue: $('ruleMatchValue').value.trim(),
      appliesTo: $('ruleAppliesTo').value,
      category: $('ruleCategory').value,
      activity: $('ruleActivity').value,
      note: $('ruleNote').value.trim()
    };
    state.meta.rules.push(rule);
    await saveMeta();
    form.reset();
    renderAll();
  }

  async function saveTemplate(form) {
    const template = {
      id: uuid(),
      name: $('templateName').value.trim(),
      type: $('templateType').value,
      party: $('templateParty').value.trim(),
      amount: Number($('templateAmount').value || 0),
      category: $('templateCategory').value,
      primaryActivity: $('templateActivity').value,
      notes: $('templateNotes').value.trim()
    };
    state.meta.templates.push(template);
    await saveMeta();
    form.reset();
    renderAll();
  }

  function useTemplate(id) {
    const t = state.meta.templates.find(t => t.id === id);
    if (!t) return;
    setView('capture');
    setFormRecord(normalizeRecord({
      type: t.type,
      date: new Date().toISOString().slice(0,10),
      party: t.party,
      amount: t.amount,
      category: t.category,
      incomeCategory: t.type === 'income' ? t.category : '',
      primaryActivity: t.primaryActivity,
      activityTags: [t.primaryActivity],
      notes: t.notes,
      taxAmount: 0
    }));
  }

  function setView(name) {
    state.activeView = name;
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === `view-${name}`));
    document.querySelectorAll('.nav-btn').forEach(btn => btn.classList.toggle('active', btn.dataset.view === name));
  }

  function renderAll() {
    createMetaDefaultsIfMissing();
    renderActivityLegend();
    renderDashboard();
    renderRecords();
    renderCategories();
    renderRules();
    renderTemplates();
    renderReport(state.reportTitle === 'Report output' ? 'profitLoss' : reportActionNameFromTitle(state.reportTitle));
    renderStorageStats();
    populateAllSelects();
  }

  function reportActionNameFromTitle(title) {
    const map = {
      'Profit / loss summary': 'profitLoss','Monthly expense summary':'monthlyExpense','Monthly income summary':'monthlyIncome','Annual expense summary':'annualExpense','Annual income summary':'annualIncome','Totals by category':'categoryTotals','Totals by business activity':'activityTotals','Uncategorized report':'uncategorized','Missing receipt report':'missingReceipt','Audit review report':'audit','Tax-year summary':'taxYear'
    };
    return map[title] || 'profitLoss';
  }

  function populateAllSelects() {
    populateCategorySelect(els.recordCategory, els.recordType.value === 'income' ? 'income' : 'expense', true, false);
    populateCategorySelect(els.recordIncomeCategory, 'income', true, false);
    populateActivitySelect(els.recordPrimaryActivity, false, true);
    populateCategorySelect(els.ruleCategory, 'expense', true, false);
    populateActivitySelect(els.ruleActivity, false, true);
    populateCategorySelect(els.templateCategory, $('templateType')?.value === 'income' ? 'income' : 'expense', true, false);
    populateActivitySelect(els.templateActivity, false, true);
    populateYearSelect($('settingDefaultYear'));
    $('settingBusinessName').value = state.meta.settings.businessName || '';
    $('settingDefaultYear').value = String(state.meta.settings.defaultYear || new Date().getFullYear());
    $('settingCurrency').value = state.meta.settings.currency || 'USD';
    $('settingTheme').value = state.meta.settings.theme || 'system';
    $('settingAccountantLabel').value = state.meta.settings.accountantLabel || '';
  }

  async function rebuildFingerprints() {
    for (const record of state.records) {
      record.fingerprint = await buildFingerprint(record);
      await put(STORE_RECORDS, record);
    }
    renderAll();
  }

  async function loadSampleData() {
    const today = new Date();
    const y = today.getFullYear();
    const sample = [
      { type:'income', date:`${y}-01-12`, party:'Gallery customer', amount:950, category:'Gallery artwork sales', incomeCategory:'Gallery artwork sales', primaryActivity:'gallery', activityTags:['gallery'], paymentMethod:'Square', description:'Featured exhibit sale', notes:'Paid in full', taxNotes:'Check consignment treatment where applicable', paperOriginal:false, photoReview:false, taxAmount:57 },
      { type:'expense', date:`${y}-01-15`, party:'Northstar Glass', amount:184.33, category:'Glass and lampworking materials', primaryActivity:'glass-art', activityTags:['glass-art'], paymentMethod:'Card', description:'Color rod and clear stock', notes:'Kiln work supply order', paperOriginal:true, photoReview:true, taxAmount:11.06 },
      { type:'income', date:`${y}-02-03`, party:'Thursday RPG Table', amount:180, category:'D&D game mastering income', incomeCategory:'D&D game mastering income', primaryActivity:'dnd-gm', activityTags:['dnd-gm'], paymentMethod:'Cash', description:'Weekly campaign sessions', notes:'Six players', paperOriginal:false, photoReview:false, taxAmount:0 },
      { type:'expense', date:`${y}-02-07`, party:'Uline', amount:128.44, category:'Packaging and shipping supplies', primaryActivity:'shared-overhead', activityTags:['gallery','glass-art','shared-overhead'], paymentMethod:'Card', description:'Boxes, wrap, labels', notes:'Shared overhead', paperOriginal:true, photoReview:false, taxAmount:7.71 },
      { type:'income', date:`${y}-03-11`, party:'Convention booth', amount:420, category:'Vendor booth/event income', incomeCategory:'Vendor booth/event income', primaryActivity:'game-supplies', activityTags:['game-supplies'], paymentMethod:'Square', description:'Weekend game inventory sales', notes:'Regional convention', paperOriginal:false, photoReview:false, taxAmount:0 },
      { type:'expense', date:`${y}-03-13`, party:'Square', amount:22.81, category:'Payment processing fees', primaryActivity:'shared-overhead', activityTags:['gallery','glass-art','game-supplies','shared-overhead'], paymentMethod:'Square', description:'Processing fees', notes:'System fee', paperOriginal:false, photoReview:false, taxAmount:0 }
    ];
    for (const s of sample) {
      const record = normalizeRecord(s);
      record.fingerprint = await buildFingerprint(record);
      record.flags = flagsForRecord(record);
      await put(STORE_RECORDS, record);
      state.records.push(record);
    }
    renderAll();
  }

  function bindEvents() {
    document.querySelectorAll('.nav-btn').forEach(btn => btn.addEventListener('click', () => setView(btn.dataset.view)));
    $('themeToggle').addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      state.meta.settings.theme = next;
      setTheme(next);
      saveMeta();
    });
    $('dashboardYear').addEventListener('change', renderDashboard);
    $('reportYear').addEventListener('change', () => renderReport(reportActionNameFromTitle(state.reportTitle)));
    document.querySelectorAll('.report-action').forEach(btn => btn.addEventListener('click', () => renderReport(btn.dataset.report)));
    $('quickBackupBtn').addEventListener('click', exportJsonBackup);
    $('exportJsonBtn').addEventListener('click', exportJsonBackup);
    $('backupExportBtn').addEventListener('click', exportJsonBackup);
    $('backupCsvBtn').addEventListener('click', () => exportCsv());
    $('exportCsvBtn').addEventListener('click', () => exportCsv());
    $('exportFilteredCsvBtn').addEventListener('click', () => {
      const rows = [...els.recordsTableBody.querySelectorAll('tr')];
      if (!rows.length) return;
      const visibleIds = [...els.recordsTableBody.querySelectorAll('.open-record')].map(b => b.dataset.id);
      exportCsv(state.records.filter(r => visibleIds.includes(r.id)));
    });
    $('exportHtmlReportBtn').addEventListener('click', exportHtmlReport);
    $('printReportBtn').addEventListener('click', () => window.print());

    $('recordForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const record = readFormRecord();
      if (!record.party || !record.date || !record.amount) return;
      await saveRecord(record);
      setView('records');
    });
    $('recordAttachments').addEventListener('change', async (e) => onAttachmentFiles([...e.target.files]));
    $('recordType').addEventListener('change', () => { refreshRecordCategoryOptions(); applyRuleSuggestion(); renderLineItems(); });
    ['recordParty','recordDescription','recordNotes'].forEach(id => $(id).addEventListener('input', applyRuleSuggestion));
    $('newExpenseBtn').addEventListener('click', () => setFormRecord(normalizeRecord({ type:'expense', primaryActivity:'gallery', activityTags:['gallery'], date:new Date().toISOString().slice(0,10), taxAmount:0 })));
    $('newIncomeBtn').addEventListener('click', () => setFormRecord(normalizeRecord({ type:'income', primaryActivity:'gallery', activityTags:['gallery'], date:new Date().toISOString().slice(0,10), taxAmount:0 })));
    $('clearFormBtn').addEventListener('click', () => setFormRecord(null));

    $('addLineItemBtn').addEventListener('click', () => {
      state.lineItems.push({ id: uuid(), description: '', category: els.recordCategory.value || '', activity: els.recordPrimaryActivity.value || 'shared-overhead', amount: 0 });
      renderLineItems();
    });
    $('splitEvenlyBtn').addEventListener('click', () => {
      if (!state.lineItems.length) return;
      const each = Number(els.recordAmount.value || 0) / state.lineItems.length;
      state.lineItems = state.lineItems.map(li => ({ ...li, amount: Number(each.toFixed(2)) }));
      renderLineItems();
    });
    els.lineItemsBody.addEventListener('input', (e) => {
      const id = e.target.dataset.id;
      const item = state.lineItems.find(li => li.id === id);
      if (!item) return;
      if (e.target.classList.contains('line-desc')) item.description = e.target.value;
      if (e.target.classList.contains('line-category')) item.category = e.target.value;
      if (e.target.classList.contains('line-activity')) item.activity = e.target.value;
      if (e.target.classList.contains('line-amount')) item.amount = Number(e.target.value || 0);
    });
    els.lineItemsBody.addEventListener('click', (e) => {
      const btn = e.target.closest('.remove-line');
      if (!btn) return;
      state.lineItems = state.lineItems.filter(li => li.id !== btn.dataset.id);
      renderLineItems();
    });
    els.attachmentPreview.addEventListener('click', (e) => {
      const rotate = e.target.closest('.rotate-attachment');
      const remove = e.target.closest('.remove-attachment');
      if (rotate) {
        const att = state.attachmentDrafts.find(a => a.id === rotate.dataset.id);
        if (att) att.rotation = ((att.rotation || 0) + 90) % 360;
        renderAttachmentDrafts();
      }
      if (remove) {
        state.attachmentDrafts = state.attachmentDrafts.filter(a => a.id !== remove.dataset.id);
        renderAttachmentDrafts();
      }
    });

    ['filterSearch','filterType','filterYear','filterMonth','filterCategory','filterActivity','filterParty','filterAmountMin','filterAmountMax','filterFlags','filterSort'].forEach(id => $(id).addEventListener('input', renderRecords));
    $('clearFiltersBtn').addEventListener('click', () => {
      ['filterSearch','filterParty','filterAmountMin','filterAmountMax'].forEach(id => $(id).value = '');
      ['filterType','filterYear','filterMonth','filterCategory','filterActivity','filterFlags'].forEach(id => $(id).value = 'all');
      $('filterSort').value = 'date_desc';
      state.filters.quick = null;
      renderRecords();
    });
    document.querySelectorAll('.quick-filter').forEach(btn => btn.addEventListener('click', () => { state.filters.quick = btn.dataset.quickfilter; setView('records'); renderRecords(); }));

    $('recordsTableBody').addEventListener('click', (e) => {
      const open = e.target.closest('.open-record');
      if (open) openRecordDetail(open.dataset.id);
    });
    $('recordsTableBody').addEventListener('change', (e) => {
      const cb = e.target.closest('.record-select');
      if (!cb) return;
      if (cb.checked) state.selectedRecordIds.add(cb.value); else state.selectedRecordIds.delete(cb.value);
    });
    $('selectAllRecords').addEventListener('change', (e) => {
      const checked = e.target.checked;
      state.selectedRecordIds.clear();
      [...els.recordsTableBody.querySelectorAll('.record-select')].forEach(cb => { cb.checked = checked; if (checked) state.selectedRecordIds.add(cb.value); });
    });
    $('bulkAssignBtn').addEventListener('click', handleBulkAssign);
    $('bulkReviewBtn').addEventListener('click', markSelectedReviewed);
    $('bulkDeleteBtn').addEventListener('click', deleteSelected);
    $('openDedupBtn').addEventListener('click', () => { $('filterFlags').value = 'duplicates'; renderRecords(); });

    document.body.addEventListener('click', async (e) => {
      const target = e.target;
      if (target.matches('[data-add-category]')) await addCategory(target.dataset.addCategory);
      if (target.matches('.rename-category')) await renameCategory(target.dataset.type, target.dataset.value);
      if (target.matches('.delete-category')) await deleteCategory(target.dataset.type, target.dataset.value);
      if (target.matches('.delete-rule')) { state.meta.rules = state.meta.rules.filter(r => r.id !== target.dataset.id); await saveMeta(); renderAll(); }
      if (target.matches('.use-template')) useTemplate(target.dataset.id);
      if (target.matches('.delete-template')) { state.meta.templates = state.meta.templates.filter(t => t.id !== target.dataset.id); await saveMeta(); renderAll(); }
      if (target.matches('[data-close-modal]')) target.closest('dialog').close();
      if (target.matches('.edit-record')) {
        const dialog = target.closest('dialog'); dialog.close();
        const rec = state.records.find(r => r.id === target.dataset.id); if (rec) { setView('capture'); setFormRecord(rec); }
      }
      if (target.matches('.delete-record')) { const id = target.dataset.id; target.closest('dialog').close(); await deleteRecord(id); }
    });

    $('ruleForm').addEventListener('submit', async (e) => { e.preventDefault(); await saveRule(e.target); });
    $('templateForm').addEventListener('submit', async (e) => { e.preventDefault(); await saveTemplate(e.target); });
    $('templateType').addEventListener('change', () => populateCategorySelect(els.templateCategory, $('templateType').value === 'income' ? 'income' : 'expense', true, false));

    $('backupImportInput').addEventListener('change', () => { state.importPreview = null; renderImportPreview(); });
    $('previewImportBtn').addEventListener('click', async () => { const file = $('backupImportInput').files[0]; if (file) await previewImport(file); });
    $('mergeImportBtn').addEventListener('click', async () => { const file = $('backupImportInput').files[0]; if (!file) return; if (!state.importPreview) await previewImport(file); await mergeImport(false); });
    $('replaceImportBtn').addEventListener('click', async () => {
      const file = $('backupImportInput').files[0]; if (!file) return;
      const choice = await makeConfirm('Replace all data', 'This will erase the current local database and replace it with the imported backup.', [{id:'cancel',label:'Cancel',className:'ghost'},{id:'replace',label:'Replace',className:'danger'}]);
      if (choice !== 'replace') return;
      if (!state.importPreview) await previewImport(file);
      await mergeImport(true);
    });

    $('settingsForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      state.meta.settings = {
        businessName: $('settingBusinessName').value.trim() || META_DEFAULTS.settings.businessName,
        defaultYear: Number($('settingDefaultYear').value || new Date().getFullYear()),
        currency: ($('settingCurrency').value.trim() || 'USD').toUpperCase(),
        theme: $('settingTheme').value,
        accountantLabel: $('settingAccountantLabel').value.trim() || 'Accountant notes'
      };
      await saveMeta();
      setTheme(state.meta.settings.theme);
      renderAll();
    });

    $('seedDemoBtn').addEventListener('click', loadSampleData);
    $('rebuildFingerprintsBtn').addEventListener('click', rebuildFingerprints);
    $('clearAllDataBtn').addEventListener('click', async () => {
      const choice = await makeConfirm('Delete all local data', 'Erase all records, attachments, categories, rules, templates, and settings from this browser?', [{id:'cancel',label:'Cancel',className:'ghost'},{id:'delete',label:'Delete everything',className:'danger'}]);
      if (choice !== 'delete') return;
      await clearStore(STORE_RECORDS); await clearStore(STORE_ATTACHMENTS); await clearStore(STORE_META);
      state.records = []; state.attachments.clear(); state.meta = structuredClone(META_DEFAULTS); await saveMeta(); setFormRecord(null); renderAll();
    });
  }

  async function init() {
    state.db = await openDb();
    cacheEls();
    await loadState();
    setTheme(state.meta.settings.theme || 'system');
    populateAllSelects();
    setFormRecord(null);
    renderImportPreview();
    bindEvents();
    renderAll();
  }

  init().catch((error) => {
    console.error(error);
    document.body.innerHTML = `<main style="padding:24px;font-family:sans-serif"><h1>App failed to load</h1><pre>${escapeHtml(error?.stack || error?.message || String(error))}</pre></main>`;
  });
})();
