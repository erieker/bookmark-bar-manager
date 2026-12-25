// Bookmark Bar Manager - Options & Side Panel Script
// Version: 1.2.3

let barGroups = [];
let outsideItems = [];
let orphans = [];
let storageInfo = null;
let statusTimer = null;
let reloadTimer = null;
let reloadPending = false;
let liveTimer = null;
let highlightTimer = null;
let pendingUndo = null;
let lastFocusKey = null;
let busy = false;
let searchQuery = '';
let statusFilter = 'all';
let activeDrag = null;
let kbGrab = null;

const NARROW_QUERY = '(max-width: 520px)'; // side panel, same value as in options.html
const NOTICE_KEY = 'bbm_ui_notice_dismissed';
const MAX_BANNER_NAMES = 5;

function t(key, ...subs) {
  if (chrome.i18n && typeof chrome.i18n.getMessage === 'function') {
    const msg = chrome.i18n.getMessage(key, subs.map(String));
    if (msg) return msg;
  }
  return key;
}

function applyI18n() {
  const uiLang = chrome.i18n && chrome.i18n.getUILanguage ? chrome.i18n.getUILanguage() : 'en';
  document.documentElement.lang = uiLang.startsWith('de') ? 'de' : 'en';
  document.title = t('optionsTitle');
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  });
  document.querySelectorAll('[data-i18n-title]').forEach((el) => {
    el.title = t(el.dataset.i18nTitle);
  });
  document.querySelectorAll('[data-i18n-aria-label]').forEach((el) => {
    el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel));
  });
}

function showStatus(msg, opts = false) {
  const isError = typeof opts === 'boolean' ? opts : !!(opts && opts.isError);
  const undoFn = (opts && typeof opts === 'object' && typeof opts.undo === 'function') ? opts.undo : null;
  pendingUndo = undoFn ? { fn: undoFn, focusKey: lastFocusKey } : null;

  const el = document.getElementById('status-msg');
  const textSpan = document.createElement('span');
  textSpan.textContent = msg;
  const nodes = [textSpan];
  if (undoFn) {
    const undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.className = 'status-undo-btn';
    undoBtn.textContent = t('undoBtn');
    undoBtn.title = t('undoKeyHint', undoKeyLabel());
    undoBtn.addEventListener('click', runUndo);
    nodes.push(undoBtn);
  }
  el.replaceChildren(...nodes);
  el.classList.toggle('error', isError);
  el.classList.toggle('has-undo', !!undoFn);
  el.classList.add('show');
  announce(undoFn ? `${msg}. ${t('undoKeyHint', undoKeyLabel())}` : msg, isError);
  startStatusTimer(undoFn ? 10000 : (isError ? 4200 : 2600));
}

function startStatusTimer(duration) {
  clearTimeout(statusTimer);
  statusTimer = setTimeout(hideStatus, duration);
}

function hideStatus() {
  pendingUndo = null;
  clearTimeout(statusTimer);
  document.getElementById('status-msg').classList.remove('show', 'has-undo');
}

function undoKeyLabel() {
  if (/Mac/i.test(navigator.platform)) return '⌘Z';
  return document.documentElement.lang === 'de' ? 'Strg+Z' : 'Ctrl+Z';
}

function runUndo() {
  if (busy || !pendingUndo) return;
  const { fn, focusKey } = pendingUndo;
  hideStatus();
  focusByKey(focusKey);
  fn();
}

function announce(msg, isError = false) {
  const region = document.getElementById('live-region');
  if (!region) return;
  region.setAttribute('aria-live', isError ? 'assertive' : 'polite');
  region.textContent = '';
  clearTimeout(liveTimer);
  liveTimer = setTimeout(() => { region.textContent = msg; }, 120);
}

function sendMsg(payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(payload, (response) => {
      if (chrome.runtime.lastError || !response) reject(new Error(t('statusNoResponse')));
      else if (!response.success) reject(new Error(response.error || t('statusUnknownError')));
      else resolve(response.data);
    });
  });
}

function openDialog({ title, message, okLabel, list = [], infoOnly = false }) {
  const dialog = document.getElementById('confirm-dialog');
  document.getElementById('confirm-title').textContent = title;
  document.getElementById('confirm-message').textContent = message;
  const listEl = document.getElementById('confirm-list');
  listEl.hidden = list.length === 0;
  listEl.replaceChildren(...list.map((text) => {
    const li = document.createElement('li');
    li.textContent = text;
    return li;
  }));
  document.getElementById('confirm-cancel-btn').hidden = infoOnly;
  const okBtn = document.getElementById('confirm-ok-btn');
  okBtn.textContent = okLabel;
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      const val = dialog.returnValue;
      dialog.returnValue = '';
      resolve(val === 'confirm');
    }, { once: true });
    dialog.showModal();
    if (infoOnly) okBtn.focus();
  });
}

function askConfirm(title, message, okLabel, list) {
  return openDialog({ title, message, okLabel, list });
}

// ---------- Keyboard focus ----------

// Every action redraws the list. Controls carry a key that stays the same, so the focus can return to its place.
function focusKeyOf(el) {
  if (!el || el === document.body) return null;
  if (el.dataset.focusKey) return el.dataset.focusKey;
  return el.id && el.closest('.toolbar-card, .refresh-card') ? `#${el.id}` : null;
}

function focusByKey(key) {
  if (!key) return;
  const el = key.startsWith('#')
    ? document.getElementById(key.slice(1))
    : document.querySelector(`[data-focus-key="${CSS.escape(key)}"]`);
  (el || document.getElementById('bars-container')).focus({ preventScroll: true });
}

// One tab stop per group of small buttons; arrow keys, Home and End move inside the group.
function makeToolbar(group, label) {
  group.setAttribute('role', 'toolbar');
  group.setAttribute('aria-label', label);
  group.querySelectorAll('button').forEach((btn, i) => { btn.tabIndex = i === 0 ? 0 : -1; });
}

function onToolbarFocusIn(e) {
  const group = e.target.closest('[role="toolbar"]');
  if (!group) return;
  group.querySelectorAll('button').forEach((btn) => { btn.tabIndex = btn === e.target ? 0 : -1; });
}

function onToolbarKeyDown(e) {
  const group = e.target.closest('[role="toolbar"]');
  if (!group || e.ctrlKey || e.metaKey || e.altKey) return;
  const buttons = Array.from(group.querySelectorAll('button'));
  const index = buttons.indexOf(e.target);
  const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: buttons.length - 1 }[e.key];
  if (next === undefined) return;
  e.preventDefault();
  if (buttons[next]) buttons[next].focus();
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const val = (bytes / 1024).toFixed(1);
  return `${document.documentElement.lang === 'de' ? val.replace('.', ',') : val} KB`;
}

function isFiltered() {
  return searchQuery.trim() !== '' || statusFilter !== 'all';
}

function separatorSearchTokens(type) {
  const base = ['trenner', 'separator', sepTypeLabel(type).toLowerCase()];
  if (type === 'bar') base.push('linie', 'line', 'vertikal', 'vertical', 'bar');
  else if (type === 'dot') base.push('punkt', 'dot');
  else if (type === 'wide') base.push('breit', 'wide', 'leerraum', 'space', 'blank');
  else base.push('leerraum', 'space', 'blank', 'gap');
  return base;
}

function matchesFilter(bm) {
  if (statusFilter === 'hidden' && !bm.isHidden) return false;
  if (statusFilter === 'visible' && (bm.isHidden || bm.isMissingName || bm.isSeparator)) return false;
  if (statusFilter === 'missing' && !bm.isMissingName) return false;
  if (statusFilter === 'folder' && !bm.isFolder) return false;
  if (statusFilter === 'separator' && !bm.isSeparator) return false;

  const q = searchQuery.trim().toLowerCase();
  if (!q) return true;
  if (bm.isSeparator) {
    const terms = q.split(/\s+/).filter(Boolean);
    const tokens = separatorSearchTokens(bm.separatorType);
    return terms.every((term) => tokens.some((tok) => tok.includes(term)));
  }
  const haystack = `${bm.originalTitle || ''} ${bm.title || ''} ${bm.url || ''}`.toLowerCase();
  return haystack.includes(q);
}

function messageBox(text, isError) {
  const div = document.createElement('div');
  div.className = 'loading' + (isError ? ' error' : '');
  div.textContent = text;
  return div;
}

function makeCard(headerText, badgeText, isLocalBadge, bodyNodes) {
  const card = document.createElement('div');
  card.className = 'card';

  const header = document.createElement('div');
  header.className = 'card-header';
  const heading = document.createElement('h2');
  heading.textContent = headerText;
  header.appendChild(heading);

  if (badgeText) {
    const badge = document.createElement('span');
    badge.className = 'bar-badge' + (isLocalBadge ? ' local' : '');
    badge.textContent = badgeText;
    header.appendChild(badge);
  }

  card.appendChild(header);
  card.append(...bodyNodes);
  return card;
}

function faviconUrl(pageUrl) {
  const u = new URL(chrome.runtime.getURL('/_favicon/'));
  u.searchParams.set('pageUrl', pageUrl);
  u.searchParams.set('size', '32');
  return u.toString();
}

function makeFolderSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.color = 'var(--text-muted)';
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z');
  svg.appendChild(path);
  return svg;
}

function makeEditSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', 'M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z');
  svg.appendChild(p);
  return svg;
}

const KNOWN_SITE_NAMES = {
  'github.com': 'GitHub',
  'youtube.com': 'YouTube',
  'linkedin.com': 'LinkedIn',
  'stackoverflow.com': 'Stack Overflow',
  'wikipedia.org': 'Wikipedia',
  'reddit.com': 'Reddit',
  'mail.google.com': 'Gmail',
  'drive.google.com': 'Drive',
  'docs.google.com': 'Docs',
  'calendar.google.com': 'Calendar',
  'portal.azure.com': 'Azure',
  'vscode.dev': 'VS Code',
  'chatgpt.com': 'ChatGPT',
  'claude.ai': 'Claude',
  'notion.so': 'Notion',
  'figma.com': 'Figma',
  'localhost': 'Localhost'
};

function suggestNameFromUrl(url) {
  const host = hostOf(url).toLowerCase().replace(/^www\./, '');
  if (!host) return '';
  if (KNOWN_SITE_NAMES[host]) return KNOWN_SITE_NAMES[host];
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('[')) return '';
  if (host.startsWith('gitlab.')) return 'GitLab';
  const parts = host.split('.').filter(Boolean);
  if (!parts.length) return '';
  const main = parts.length >= 3 && ['co', 'com', 'org', 'net'].includes(parts[parts.length - 2])
    ? parts[parts.length - 3]
    : parts[0];
  return main.charAt(0).toUpperCase() + main.slice(1);
}

function sepTypeLabel(type) {
  if (type === 'bar') return t('sepTypeBar');
  if (type === 'dot') return t('sepTypeDot');
  if (type === 'wide') return t('sepTypeWide');
  return t('sepTypeGap');
}

function sepStatusKey(type) {
  if (type === 'bar') return 'statusLineAdded';
  if (type === 'dot') return 'statusDotAdded';
  if (type === 'wide') return 'statusWideAdded';
  return 'statusGapAdded';
}

function sepPreviewClass(type, forStrip = false) {
  const prefix = forStrip ? 'preview-sep-' : 'sep-preview-';
  if (type === 'bar') return prefix + 'line';
  if (type === 'dot') return prefix + 'dot';
  if (type === 'wide') return prefix + 'wide';
  return prefix + 'gap';
}

function hostOf(url) {
  try { return new URL(url).hostname; } catch (_) { return ''; }
}

function updateStorageMeta() {
  const metaEl = document.getElementById('storage-meta');
  const fillEl = document.getElementById('storage-fill');
  if (!metaEl) return;
  if (!storageInfo) {
    metaEl.textContent = '';
    if (fillEl) fillEl.style.width = '0%';
    return;
  }
  // Whichever limit is reached first counts.
  const { bytesUsed, bytesQuota, itemsUsed, itemsQuota } = storageInfo;
  const pct = Math.min(100, Math.ceil(Math.max(bytesUsed / bytesQuota, itemsUsed / itemsQuota) * 100));
  if (fillEl) fillEl.style.width = `${pct > 0 ? Math.max(4, pct) : 0}%`;
  metaEl.textContent = t('storageUsed', pct);
  metaEl.title = t('storageDetails', itemsUsed, itemsQuota, formatBytes(bytesUsed), formatBytes(bytesQuota));
}

async function loadBookmarks({ silent = false } = {}) {
  reloadPending = false;
  const container = document.getElementById('bars-container');
  if (!silent) {
    container.replaceChildren(
      makeCard(t('defaultBarTitle'), null, false, [messageBox(t('loadingBookmarks'), false)])
    );
  }
  try {
    const data = await sendMsg({ action: 'getBookmarks' });
    barGroups = Array.isArray(data && data.bars) ? data.bars : [];
    outsideItems = Array.isArray(data && data.outside) ? data.outside : [];
    orphans = Array.isArray(data && data.orphans) ? data.orphans : [];
    storageInfo = (data && data.storage) || null;
    const shortcutsToggle = document.getElementById('shortcuts-toggle');
    if (shortcutsToggle && data && data.settings) {
      shortcutsToggle.checked = data.settings.shortcutsEnabled === true;
    }
    updateStorageMeta();
    renderBars();
  } catch (e) {
    container.replaceChildren(
      makeCard(t('defaultBarTitle'), null, false, [messageBox(t('statusErrorPrefix', e.message), true)])
    );
  }
}

function isEditingList() {
  return !!(busy || activeDrag || kbGrab || document.querySelector('.inline-name-form'));
}

function scheduleLiveReload() {
  reloadPending = true;
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(flushLiveReload, 150);
}

// Changes made in Chrome wait while the user edits a name or moves an item, and are caught up right after.
function flushLiveReload() {
  if (!reloadPending || isEditingList()) return;
  loadBookmarks({ silent: true });
}

function itemLabel(bm, index) {
  if (bm.isSeparator) return t('sepAtPosition', sepTypeLabel(bm.separatorType), index + 1);
  const name = bm.originalTitle || bm.title || (bm.isFolder ? t('folderUnnamed') : t('bookmarkUnnamed'));
  const host = bm.isMissingName && bm.url ? hostOf(bm.url) : '';
  return host ? `${name} (${host})` : name;
}

// Row with the insert buttons behind `prevItem` (null = first place).
function makeAddRow(barId, prevItem, position, alwaysVisible = false) {
  const addRow = document.createElement('li');
  addRow.className = 'add-sep-area' + (alwaysVisible ? ' always-visible' : '');

  const controls = document.createElement('div');
  controls.className = 'add-sep-controls';

  const defs = [
    { type: 'bar', cls: 'btn-sep-bar', label: t('addLine'), top: 'addLineTopTitle', after: 'addLineAfterTitle' },
    { type: 'dot', cls: 'btn-sep-bar', label: t('addDot'), top: 'addDotTopTitle', after: 'addDotAfterTitle' },
    { type: 'gap', cls: 'btn-sep-gap', label: t('addGap'), top: 'addGapTopTitle', after: 'addGapAfterTitle' },
    { type: 'wide', cls: 'btn-sep-gap', label: t('addWide'), top: 'addWideTopTitle', after: 'addWideAfterTitle' }
  ];

  const prevName = prevItem && (prevItem.isSeparator ? sepTypeLabel(prevItem.separatorType) : itemLabel(prevItem, position - 1));
  for (const def of defs) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `btn ${def.cls}`;
    btn.textContent = def.label;
    btn.title = prevItem ? t(def.after, prevName, position) : t(def.top);
    btn.setAttribute('aria-label', btn.title);
    btn.dataset.action = 'addSeparator';
    btn.dataset.barId = barId;
    btn.dataset.afterId = prevItem ? prevItem.id : '';
    btn.dataset.sepType = def.type;
    btn.dataset.focusKey = addFocusKey(barId, prevItem, def.type);
    controls.appendChild(btn);
  }
  makeToolbar(controls, t('insertToolbar'));

  addRow.appendChild(controls);
  return addRow;
}

function addFocusKey(barId, prevItem, sepType = 'bar') {
  return `add:${barId}:${prevItem ? prevItem.id : 'top'}:${sepType}`;
}

function makeDragHandle(bm, index, canDrag) {
  const handle = document.createElement('button');
  handle.type = 'button';
  handle.className = 'drag-handle';
  handle.textContent = '⋮⋮';
  handle.disabled = !canDrag;
  handle.setAttribute('aria-pressed', 'false');
  handle.dataset.focusKey = `move:${bm.id}`;
  handle.setAttribute('aria-label', t('dragAria', itemLabel(bm, index)));
  handle.title = canDrag ? t('dragTitle') : t('dragDisabledTitle');
  return handle;
}

function makeSeparatorRow(bm, barId, index, canDrag) {
  const li = document.createElement('li');
  li.className = 'bookmark-item is-separator';
  li.dataset.itemId = bm.id;
  li.dataset.barId = barId;
  li.dataset.index = String(index);

  const typeLabel = sepTypeLabel(bm.separatorType);
  li.appendChild(makeDragHandle(bm, index, canDrag));

  const preview = document.createElement('span');
  preview.className = 'sep-preview';
  preview.setAttribute('aria-hidden', 'true');
  const previewShape = document.createElement('span');
  previewShape.className = sepPreviewClass(bm.separatorType, false);
  preview.appendChild(previewShape);
  li.appendChild(preview);

  const labelEl = document.createElement('span');
  labelEl.className = 'separator-label';
  labelEl.textContent = t('sepLabel');

  const badgeEl = document.createElement('span');
  badgeEl.className = 'separator-type-badge';
  badgeEl.textContent = typeLabel;

  const actionsEl = document.createElement('div');
  actionsEl.className = 'actions';
  actionsEl.style.marginLeft = 'auto';
  if (bm.isOutdated) {
    const oldBadge = document.createElement('span');
    oldBadge.className = 'separator-outdated-badge';
    oldBadge.textContent = t('sepOutdatedBadge');
    oldBadge.title = t('sepOutdatedTitle');
    actionsEl.appendChild(oldBadge);
  }
  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'btn btn-remove';
  removeBtn.textContent = t('removeBtn');
  removeBtn.setAttribute('aria-label', t('removeAria', itemLabel(bm, index)));
  removeBtn.dataset.focusKey = `remove:${bm.id}`;
  removeBtn.dataset.action = 'removeSeparator';
  removeBtn.dataset.id = bm.id;
  actionsEl.appendChild(removeBtn);

  li.append(labelEl, badgeEl, actionsEl);
  return li;
}

function makeBookmarkRow(bm, barId, index, canDrag) {
  const li = document.createElement('li');
  li.className = 'bookmark-item';
  li.dataset.itemId = bm.id;
  li.dataset.barId = barId;
  li.dataset.index = String(index);

  const displayName = bm.originalTitle || bm.title || (bm.isFolder ? t('folderUnnamed') : t('bookmarkUnnamed'));
  li.appendChild(makeDragHandle(bm, index, canDrag));

  const frame = document.createElement('span');
  frame.className = 'favicon-frame';
  if (bm.url) {
    const img = document.createElement('img');
    img.className = 'favicon';
    img.alt = '';
    img.addEventListener('error', () => {
      const ph = document.createElement('span');
      ph.className = 'favicon-placeholder';
      img.replaceWith(ph);
    }, { once: true });
    img.src = faviconUrl(bm.url);
    frame.appendChild(img);
  } else {
    frame.appendChild(makeFolderSvg());
  }
  li.appendChild(frame);

  const textWrap = document.createElement('div');
  textWrap.className = 'bookmark-text';

  const nameEl = document.createElement('span');
  nameEl.className = 'bookmark-name' + ((bm.isHidden || bm.isMissingName) ? ' hidden-label' : '');
  nameEl.title = displayName;
  // The name comes first, so that it stays readable in the narrow side panel.
  nameEl.textContent = displayName + (bm.isHidden ? t('hiddenSuffix') : '');
  textWrap.appendChild(nameEl);

  const metaParts = [];
  if (bm.isFolder) {
    metaParts.push(bm.isHidden ? t('metaFolderLocal') : t('metaFolder'));
  } else {
    const host = hostOf(bm.url);
    if (host) metaParts.push(host);
  }
  if (bm.fromLegacy) metaParts.push(t('metaLegacy'));
  else if (bm.isMissingName) metaParts.push(t('metaMissing'));
  if (metaParts.length > 0) {
    const metaEl = document.createElement('span');
    metaEl.className = 'bookmark-meta';
    metaEl.textContent = metaParts.join(' · ');
    textWrap.appendChild(metaEl);
  }
  li.appendChild(textWrap);

  if (bm.duplicateCount > 1) {
    const dupBadge = document.createElement('span');
    dupBadge.className = 'dup-badge';
    dupBadge.textContent = `×${bm.duplicateCount}`;
    dupBadge.title = t('duplicateBadgeTitle', bm.duplicateCount);
    li.appendChild(dupBadge);
  }

  const actionsEl = document.createElement('div');
  actionsEl.className = 'actions';

  if (bm.isMissingName) {
    const missingBadge = document.createElement('span');
    missingBadge.className = 'missing-name-label';
    missingBadge.textContent = t('missingBadge');

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn btn-neutral';
    editBtn.textContent = t('setNameBtn');
    editBtn.setAttribute('aria-label', `${t('setNameBtn')}: ${itemLabel(bm, index)}`);
    editBtn.dataset.focusKey = `edit:${bm.id}`;
    editBtn.dataset.action = 'openNameEditor';
    editBtn.dataset.id = bm.id;
    editBtn.dataset.initial = '';
    editBtn.dataset.wasHidden = '0';
    editBtn.dataset.url = bm.url || '';
    editBtn.dataset.host = bm.isFolder ? t('metaFolder') : hostOf(bm.url);

    actionsEl.append(missingBadge, editBtn);
  } else {
    const renameBtn = document.createElement('button');
    renameBtn.type = 'button';
    renameBtn.className = 'btn-icon-edit';
    renameBtn.title = t('editNameTitle');
    renameBtn.setAttribute('aria-label', t('editNameAria', displayName));
    renameBtn.dataset.focusKey = `edit:${bm.id}`;
    renameBtn.dataset.action = 'openNameEditor';
    renameBtn.dataset.id = bm.id;
    renameBtn.dataset.initial = bm.isHidden ? (bm.originalTitle || '') : (bm.title || '');
    renameBtn.dataset.wasHidden = bm.isHidden ? '1' : '0';
    renameBtn.dataset.url = bm.url || '';
    renameBtn.dataset.host = bm.isFolder ? t('metaFolder') : hostOf(bm.url);
    renameBtn.appendChild(makeEditSvg());

    const toggleLabelEl = document.createElement('span');
    toggleLabelEl.className = 'toggle-label';
    toggleLabelEl.setAttribute('aria-hidden', 'true');
    toggleLabelEl.textContent = bm.isHidden ? t('toggleOff') : t('toggleOn');

    const label = document.createElement('label');
    label.className = 'toggle';
    label.title = bm.isHidden ? t('toggleShowTitle') : t('toggleHideTitle');

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = !bm.isHidden;
    checkbox.dataset.action = 'toggleText';
    checkbox.dataset.id = bm.id;
    checkbox.dataset.focusKey = `toggle:${bm.id}`;
    checkbox.setAttribute('role', 'switch');
    checkbox.setAttribute('aria-label', t('toggleAria', displayName));

    const slider = document.createElement('span');
    slider.className = 'toggle-slider';

    label.append(checkbox, slider);
    actionsEl.append(renameBtn, toggleLabelEl, label);
  }
  li.appendChild(actionsEl);
  return li;
}

function prefersReducedMotion() {
  return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

function jumpToRow(itemId) {
  if (busy) return;
  const safeId = CSS.escape(itemId);
  let row = document.querySelector(`.bookmark-item[data-item-id="${safeId}"]`);
  if (!row && isFiltered()) {
    searchQuery = '';
    statusFilter = 'all';
    const searchEl = document.getElementById('search-input');
    const filterEl = document.getElementById('filter-select');
    if (searchEl) searchEl.value = '';
    if (filterEl) filterEl.value = 'all';
    renderBars();
    row = document.querySelector(`.bookmark-item[data-item-id="${safeId}"]`);
    if (row) showStatus(t('statusFilterCleared'));
  }
  if (!row) return;
  row.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
  document.querySelectorAll('.bookmark-item.is-highlight').forEach((el) => el.classList.remove('is-highlight'));
  row.classList.add('is-highlight');
  row.querySelector('button:not(:disabled), input').focus({ preventScroll: true });
  clearTimeout(highlightTimer);
  highlightTimer = setTimeout(() => row.classList.remove('is-highlight'), 1300);
}

function barLabel(bar) {
  return bar.syncing === true ? t('badgeAccount') : (bar.syncing === false ? t('badgeLocal') : bar.title);
}

function renderPreview() {
  const container = document.getElementById('preview-container');
  if (!container) return;
  if (!barGroups.length) {
    container.replaceChildren();
    return;
  }

  const card = document.createElement('div');
  card.className = 'preview-card';

  const header = document.createElement('h2');
  header.className = 'preview-header';
  header.textContent = t('previewTitle');
  card.appendChild(header);

  const showLabels = barGroups.length > 1;
  for (const bar of barGroups) {
    const wrap = document.createElement('div');
    wrap.className = 'preview-bar-wrap';

    if (showLabels) {
      const label = document.createElement('div');
      label.className = 'preview-bar-label';
      label.textContent = barLabel(bar);
      wrap.appendChild(label);
    }

    const strip = document.createElement('div');
    strip.className = 'preview-strip';
    if (!bar.items.length) {
      const empty = document.createElement('span');
      empty.className = 'preview-empty';
      empty.textContent = t('previewEmpty');
      strip.appendChild(empty);
    } else {
      bar.items.forEach((bm, index) => {
        if (bm.isSeparator) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'preview-sep-btn';
          btn.title = sepTypeLabel(bm.separatorType);
          btn.setAttribute('aria-label', itemLabel(bm, index));
          btn.dataset.focusKey = `preview:${bm.id}`;
          const shape = document.createElement('span');
          shape.className = sepPreviewClass(bm.separatorType, true);
          btn.appendChild(shape);
          btn.addEventListener('click', () => jumpToRow(bm.id));
          strip.appendChild(btn);
          return;
        }
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'preview-chip';
        chip.title = itemLabel(bm, index);
        chip.setAttribute('aria-label', chip.title);
        chip.dataset.focusKey = `preview:${bm.id}`;
        if (bm.url) {
          const img = document.createElement('img');
          img.alt = '';
          img.addEventListener('error', () => {
            const ph = document.createElement('span');
            ph.className = 'favicon-placeholder';
            img.replaceWith(ph);
          }, { once: true });
          img.src = faviconUrl(bm.url);
          chip.appendChild(img);
        } else {
          chip.appendChild(makeFolderSvg());
        }
        if (bm.title !== '') {
          const lbl = document.createElement('span');
          lbl.className = 'preview-chip-label';
          lbl.textContent = bm.title;
          chip.appendChild(lbl);
        }
        chip.addEventListener('click', () => jumpToRow(bm.id));
        strip.appendChild(chip);
      });
      makeToolbar(strip, showLabels ? `${t('previewTitle')}: ${barLabel(bar)}` : t('previewTitle'));
    }
    wrap.appendChild(strip);
    card.appendChild(wrap);
  }

  container.replaceChildren(card);
}

function makeBanner(text, btnClass, btnLabel, action) {
  const banner = document.createElement('div');
  banner.className = 'repair-banner';
  const textEl = document.createElement('span');
  textEl.textContent = text;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `btn ${btnClass}`;
  btn.textContent = btnLabel;
  btn.dataset.action = action;
  btn.dataset.focusKey = `banner:${action}`;
  banner.append(textEl, btn);
  return banner;
}

function outsideText() {
  const names = outsideItems.slice(0, MAX_BANNER_NAMES)
    .map(({ name, folder }) => (folder ? t('itemInFolder', name, folder) : name));
  const more = outsideItems.length - names.length;
  return t('outsideBanner', names.join(', ') + (more > 0 ? ` ${t('moreItems', more)}` : ''));
}

function orphanLabels() {
  return orphans.map(({ names, url }) => {
    const host = url ? hostOf(url) : '';
    return (names.join(', ') || t('orphanNoName')) + (host ? ` (${host})` : '');
  });
}

function renderBars() {
  const focusKey = focusKeyOf(document.activeElement);
  drawBars();
  if (document.activeElement === document.body) focusByKey(focusKey);
}

function drawBars() {
  renderPreview();
  const container = document.getElementById('bars-container');
  if (!barGroups.length) {
    container.replaceChildren(
      makeCard(t('defaultBarTitle'), null, false, [messageBox(t('emptyBar'), false)])
    );
    return;
  }

  const filtered = isFiltered();
  const canDrag = !filtered;
  const showBarBadges = barGroups.length > 1;
  const topNodes = [];

  const outdatedCount = barGroups.reduce(
    (sum, bar) => sum + bar.items.filter((item) => item.isOutdated).length,
    0
  );
  if (outdatedCount > 0) {
    topNodes.push(makeBanner(outdatedCount === 1 ? t('outdatedBannerOne') : t('outdatedBannerMany', outdatedCount), 'btn-repair', t('repairAllBtn'), 'repairSeparators'));
  }
  if (outsideItems.length > 0) {
    topNodes.push(makeBanner(outsideText(), 'btn-neutral', t('outsideShowBtn'), 'showOutside'));
  }
  if (orphans.length > 0) {
    topNodes.push(makeBanner(orphans.length === 1 ? t('orphanBannerOne') : t('orphanBannerMany', orphans.length), 'btn-neutral', t('cleanupBtn'), 'cleanupOrphans'));
  }

  const cards = barGroups.map((bar) => {
    const badgeText = !showBarBadges ? null
      : (bar.syncing === true ? t('badgeAccount') : (bar.syncing === false ? t('badgeLocal') : null));
    const isLocalBadge = bar.syncing === false;

    const visibleItems = filtered ? bar.items.filter(matchesFilter) : bar.items;
    const bodyNodes = [];

    if (!visibleItems.length) {
      bodyNodes.push(messageBox(filtered ? t('emptyFilter') : t('emptyBar'), false));
      if (!filtered) {
        const ul = document.createElement('ul');
        ul.className = 'bookmark-list';
        ul.dataset.barId = bar.id;
        ul.appendChild(makeAddRow(bar.id, null, 0, true));
        bodyNodes.push(ul);
      }
    } else {
      const ul = document.createElement('ul');
      ul.className = 'bookmark-list';
      ul.dataset.barId = bar.id;
      if (!filtered) ul.appendChild(makeAddRow(bar.id, null, 0));
      visibleItems.forEach((bm) => {
        const realIndex = bar.items.indexOf(bm);
        ul.appendChild(bm.isSeparator
          ? makeSeparatorRow(bm, bar.id, realIndex, canDrag)
          : makeBookmarkRow(bm, bar.id, realIndex, canDrag));
        if (!filtered) ul.appendChild(makeAddRow(bar.id, bm, realIndex + 1));
      });
      bodyNodes.push(ul);
    }

    return makeCard(bar.title || t('defaultBarTitle'), badgeText, isLocalBadge, bodyNodes);
  });

  container.replaceChildren(...topNodes, ...cards);
}

function setControlsDisabled(disabled, preserveEl = null) {
  document.querySelectorAll(
    '#preview-container button, #bars-container button, #bars-container input[type="checkbox"], .toolbar-card button, .toolbar-card input, .toolbar-card select, #refresh-btn'
  ).forEach((el) => {
    if (disabled && preserveEl && el === preserveEl) return;
    el.disabled = disabled;
  });
}

async function runAction(fn, opts = {}) {
  if (busy) return false;
  busy = true;
  // Disabled controls lose the focus, so remember its place first.
  const focusKey = opts.focusKey || focusKeyOf(document.activeElement);
  lastFocusKey = focusKey;
  setControlsDisabled(true, opts.preserveEl || null);
  let ok = false;
  try {
    await fn();
    ok = true;
  } catch (err) {
    showStatus(t('statusErrorPrefix', err.message), true);
  } finally {
    busy = false;
    await loadBookmarks({ silent: true });
    document.querySelectorAll('.toolbar-card button, .toolbar-card input, .toolbar-card select, #refresh-btn')
      .forEach((el) => { el.disabled = false; });
    if (document.activeElement === document.body) focusByKey(focusKey);
  }
  return ok;
}

// ---------- Inline name editor ----------

function cancelInlineNameEditor(id) {
  renderBars();
  focusByKey(`edit:${id}`);
  flushLiveReload();
}

function openInlineNameEditor(actionsEl, { id, host, initial, wasHidden, url }) {
  const wrap = document.createElement('div');
  wrap.className = 'inline-editor-wrap';

  const form = document.createElement('form');
  form.className = 'inline-name-form';
  form.dataset.action = 'saveName';
  form.dataset.id = id;
  form.dataset.prevTitle = initial || '';
  form.dataset.wasHidden = wasHidden ? '1' : '0';

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'inline-name-input';
  input.placeholder = host || t('namePlaceholder');
  input.setAttribute('aria-label', t('inlineNameAria', host || t('namePlaceholder')));
  input.value = initial || '';
  input.required = true;
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancelInlineNameEditor(id);
    }
  });

  const saveBtn = document.createElement('button');
  saveBtn.type = 'submit';
  saveBtn.className = 'btn btn-primary';
  saveBtn.textContent = t('saveBtn');

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'btn btn-neutral';
  cancelBtn.textContent = t('dialogCancel');
  cancelBtn.dataset.action = 'cancelNameEditor';
  cancelBtn.dataset.id = id;

  form.append(input, saveBtn, cancelBtn);
  wrap.appendChild(form);

  const suggestion = url ? suggestNameFromUrl(url) : '';
  if (suggestion && suggestion !== input.value) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'suggest-chip';
    chip.textContent = t('suggestChip', suggestion);
    chip.addEventListener('click', () => {
      input.value = suggestion;
      input.focus();
    });
    wrap.appendChild(chip);
  }

  actionsEl.closest('.bookmark-item').classList.add('is-editing');
  actionsEl.replaceChildren(wrap);
  input.focus();
  input.select();
}

// ---------- Pointer drag & drop reordering ----------

function updateDropMarker(list, items, dropSlot) {
  const listRect = list.getBoundingClientRect();
  let y;
  if (dropSlot === 0) {
    y = items[0].getBoundingClientRect().top;
  } else if (dropSlot >= items.length) {
    y = items[items.length - 1].getBoundingClientRect().bottom;
  } else {
    const prev = items[dropSlot - 1].getBoundingClientRect();
    const next = items[dropSlot].getBoundingClientRect();
    y = (prev.bottom + next.top) / 2;
  }
  list.setAttribute('data-drop', '');
  list.style.setProperty('--drop-x', `${listRect.left + 12}px`);
  list.style.setProperty('--drop-y', `${y}px`);
  list.style.setProperty('--drop-w', `${Math.max(40, listRect.width - 24)}px`);
}

function clearDropMarker(list) {
  list.removeAttribute('data-drop');
  list.style.removeProperty('--drop-x');
  list.style.removeProperty('--drop-y');
  list.style.removeProperty('--drop-w');
}

function finishDrag(commit) {
  if (!activeDrag) return;
  const d = activeDrag;
  activeDrag = null;
  document.documentElement.classList.remove('is-dragging');
  d.item.classList.remove('is-lifted');
  d.item.style.translate = '';
  clearDropMarker(d.list);
  document.removeEventListener('pointermove', onDragMove);
  document.removeEventListener('pointerup', onDragUp);
  document.removeEventListener('pointercancel', onDragCancel);
  document.removeEventListener('keydown', onDragKey);
  d.handle.removeEventListener('lostpointercapture', onDragLostCapture);
  window.removeEventListener('blur', onDragWindowBlur);
  try {
    if (d.handle.hasPointerCapture(d.pointerId)) {
      d.handle.releasePointerCapture(d.pointerId);
    }
  } catch (_) {}

  if (commit && d.dropSlot !== d.oldIndex && d.dropSlot !== d.oldIndex + 1) {
    const idBefore = (slot) => (slot === 0 ? null : d.items[slot - 1].dataset.itemId);
    const afterId = idBefore(d.dropSlot);
    const undoAfterId = idBefore(d.oldIndex);
    runAction(async () => {
      await sendMsg({ action: 'moveBookmark', bookmarkId: d.itemId, afterId });
      const shownPos = d.dropSlot > d.oldIndex ? d.dropSlot : d.dropSlot + 1;
      showStatus(t('movedToPos', shownPos), {
        undo: () => runAction(async () => {
          await sendMsg({ action: 'moveBookmark', bookmarkId: d.itemId, afterId: undoAfterId });
          showStatus(t('statusUndone'));
        })
      });
    });
  } else {
    if (!commit) announce(t('dragCancelled'));
    flushLiveReload();
  }
}

function onDragMove(e) {
  if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
  const d = activeDrag;
  const dy = (e.clientY - d.startY) + (window.scrollY - d.startScrollY);
  d.item.style.translate = `0 ${dy}px`;

  const listTop = d.list.getBoundingClientRect().top + d.list.clientTop;
  const clampedY = Math.max(listTop, Math.min(e.clientY, d.list.getBoundingClientRect().bottom));
  const localY = clampedY - listTop;

  let slot = d.items.length;
  for (let i = 0; i < d.items.length; i++) {
    const el = d.items[i];
    const mid = el.offsetTop + el.offsetHeight / 2;
    if (localY < mid) {
      slot = i;
      break;
    }
  }
  d.dropSlot = slot;
  if (slot === d.oldIndex || slot === d.oldIndex + 1) {
    clearDropMarker(d.list);
  } else {
    updateDropMarker(d.list, d.items, slot);
  }
}

function onDragUp(e) {
  if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
  finishDrag(true);
}

function onDragCancel(e) {
  if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
  finishDrag(false);
}

function onDragLostCapture(e) {
  if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
  finishDrag(false);
}

function onDragWindowBlur() {
  if (activeDrag) finishDrag(false);
}

function onDragKey(e) {
  if (e.key === 'Escape' && activeDrag) {
    e.preventDefault();
    finishDrag(false);
  }
}

function onHandlePointerDown(e) {
  if (e.button !== 0 || busy || isFiltered() || kbGrab || activeDrag) return;
  const handle = e.target.closest('.drag-handle');
  if (!handle || handle.disabled) return;
  const item = handle.closest('.bookmark-item');
  const list = item && item.closest('.bookmark-list');
  if (!item || !list) return;

  e.preventDefault();
  const items = Array.from(list.querySelectorAll('.bookmark-item'));
  const oldIndex = items.indexOf(item);
  if (oldIndex < 0) return;

  activeDrag = {
    pointerId: e.pointerId,
    handle,
    item,
    list,
    items,
    itemId: item.dataset.itemId,
    oldIndex,
    dropSlot: oldIndex,
    startY: e.clientY,
    startScrollY: window.scrollY
  };

  try { handle.setPointerCapture(e.pointerId); } catch (_) {}
  document.documentElement.classList.add('is-dragging');
  item.classList.add('is-lifted');
  document.addEventListener('pointermove', onDragMove);
  document.addEventListener('pointerup', onDragUp);
  document.addEventListener('pointercancel', onDragCancel);
  document.addEventListener('keydown', onDragKey);
  handle.addEventListener('lostpointercapture', onDragLostCapture);
  window.addEventListener('blur', onDragWindowBlur);
}

// ---------- Keyboard reordering ----------

function clearKbGrab(restoreFocus = false) {
  if (!kbGrab) return;
  const { handle, item } = kbGrab;
  kbGrab = null;
  handle.setAttribute('aria-pressed', 'false');
  item.classList.remove('is-lifted');
  if (restoreFocus && handle.isConnected) handle.focus({ preventScroll: true });
}

function onHandleKeyDown(e) {
  const handle = e.target.closest('.drag-handle');
  if (!handle || handle.disabled || isFiltered()) return;
  if (busy) {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === ' ') e.preventDefault();
    return;
  }
  const item = handle.closest('.bookmark-item');
  const list = item && item.closest('.bookmark-list');
  if (!item || !list) return;

  if (!kbGrab) {
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      kbGrab = { handle, item, itemId: item.dataset.itemId };
      handle.setAttribute('aria-pressed', 'true');
      item.classList.add('is-lifted');
      announce(t('dragGrabbed'));
    }
    return;
  }

  if (kbGrab.handle !== handle) return;

  if (e.key === ' ' || e.key === 'Enter' || e.key === 'Escape') {
    e.preventDefault();
    clearKbGrab(true);
    announce(e.key === 'Escape' ? t('dragCancelled') : t('dragDropped'));
    flushLiveReload();
    return;
  }

  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
  e.preventDefault();

  const bar = barGroups.find((b) => b.id === item.dataset.barId);
  if (!bar) return;
  const oldIndex = parseInt(item.dataset.index, 10);
  const targetSlot = e.key === 'ArrowUp' ? oldIndex - 1 : oldIndex + 2;
  if (targetSlot < 0 || targetSlot > bar.items.length) return;
  const afterId = targetSlot === 0 ? null : bar.items[targetSlot - 1].id;

  const movedId = item.dataset.itemId;
  clearKbGrab(false);
  hideStatus(); // undo must not reach past this move
  runAction(async () => {
    await sendMsg({ action: 'moveBookmark', bookmarkId: movedId, afterId });
    const newPos = e.key === 'ArrowUp' ? oldIndex : oldIndex + 2;
    announce(t('movedToPos', newPos));
  }, { preserveEl: handle }).then((ok) => {
    if (!ok) return;
    const newItem = document.querySelector(`.bookmark-item[data-item-id="${CSS.escape(movedId)}"]`);
    const newHandle = newItem && newItem.querySelector('.drag-handle');
    if (newHandle && !newHandle.disabled) {
      newItem.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      kbGrab = { handle: newHandle, item: newItem, itemId: movedId };
      newHandle.setAttribute('aria-pressed', 'true');
      newItem.classList.add('is-lifted');
      newHandle.focus({ preventScroll: true });
    }
  });
}

// ---------- Backup export / import ----------

async function handleExport() {
  try {
    const data = await sendMsg({ action: 'exportBackup' });
    const json = JSON.stringify(data, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const stamp = new Date().toISOString().slice(0, 10);
    a.download = `bookmark-bar-manager-backup-${stamp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    const total = data.entries.length + (Array.isArray(data.folders) ? data.folders.length : 0);
    showStatus(total === 1 ? t('statusBackupExportedOne') : t('statusBackupExportedMany', total));
  } catch (err) {
    showStatus(t('statusErrorPrefix', err.message), true);
  }
}

function rejectReason(reason) {
  if (reason === 'folderNotFound') return t('rejectFolderNotFound');
  if (reason === 'tooLarge') return t('rejectTooLarge');
  if (reason === 'quota') return t('rejectQuota');
  return t('rejectInvalid');
}

async function handleImportFile(file) {
  if (!file) return;
  if (file.size > 1024 * 1024) {
    showStatus(t('statusErrorPrefix', t('statusBackupTooLarge')), true);
    return;
  }
  try {
    const text = await file.text();
    const payload = JSON.parse(text);
    let rejected = [];
    await runAction(async () => {
      const res = await sendMsg({ action: 'importBackup', payload });
      const parts = [t('statusImported', res.imported)];
      if (res.skipped > 0) parts.push(t('statusSkipped', res.skipped));
      if (res.rejected.length > 0) parts.push(t('statusRejected', res.rejected.length));
      showStatus(t('statusBackupSummary', parts.join(', ')));
      rejected = res.rejected;
    });
    if (rejected.length > 0) {
      await openDialog({
        title: t('importRejectedTitle'),
        message: t('importRejectedMsg'),
        okLabel: t('dialogClose'),
        list: rejected.map(({ name, reason }) => t('rejectedEntry', name || t('orphanNoName'), rejectReason(reason))),
        infoOnly: true
      });
    }
  } catch (_) {
    showStatus(t('statusErrorPrefix', t('errInvalidBackup')), true);
  }
}

// ---------- Event handlers ----------

function findItemMeta(id) {
  for (const bar of barGroups) {
    const idx = bar.items.findIndex((it) => it.id === id);
    if (idx >= 0) return { barId: bar.id, item: bar.items[idx], prevItem: bar.items[idx - 1] || null };
  }
  return null;
}

function handleClick(e) {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  if (action === 'openNameEditor') {
    const itemId = btn.dataset.id;
    const props = {
      id: itemId,
      host: btn.dataset.host,
      initial: btn.dataset.initial || '',
      wasHidden: btn.dataset.wasHidden === '1',
      url: btn.dataset.url || ''
    };
    let actionsEl = btn.closest('.actions');
    if (document.querySelector('.inline-name-form')) {
      renderBars();
      actionsEl = document.querySelector(`.bookmark-item[data-item-id="${CSS.escape(itemId)}"] .actions`);
    }
    if (actionsEl) {
      openInlineNameEditor(actionsEl, props);
    }
  } else if (action === 'cancelNameEditor') {
    cancelInlineNameEditor(btn.dataset.id);
  } else if (action === 'removeSeparator') {
    const meta = findItemMeta(btn.dataset.id);
    const prevItem = meta && meta.prevItem;
    runAction(async () => {
      await sendMsg({ action: 'removeSeparator', bookmarkId: btn.dataset.id });
      const undo = meta ? () => runAction(async () => {
        await sendMsg({
          action: 'addSeparator',
          barId: meta.barId,
          afterId: prevItem ? prevItem.id : null,
          separatorType: meta.item.separatorType
        });
        showStatus(t('statusUndone'));
      }) : null;
      showStatus(t('statusSeparatorRemoved'), { undo });
    }, { focusKey: meta ? addFocusKey(meta.barId, prevItem) : null });
  } else if (action === 'addSeparator') {
    runAction(async () => {
      const { sepType, barId, afterId } = btn.dataset;
      await sendMsg({ action: 'addSeparator', barId, afterId: afterId || null, separatorType: sepType });
      showStatus(t(sepStatusKey(sepType)));
    });
  } else if (action === 'repairSeparators') {
    runAction(async () => {
      const res = await sendMsg({ action: 'repairSeparators' });
      const count = (res && res.repaired) || 0;
      showStatus(count === 1 ? t('statusRepairedOne') : t('statusRepairedMany', count));
    });
  } else if (action === 'showOutside') {
    const bookmarkIds = outsideItems.map((item) => item.id);
    runAction(async () => {
      const res = await sendMsg({ action: 'showManyText', bookmarkIds });
      showStatus(restoredText(res), res.failed > 0 && res.restored === 0);
    });
  } else if (action === 'cleanupOrphans') {
    cleanUp();
  }
}

function restoredText(res) {
  return t('statusShowAllDone', res.restored) + failedText(res);
}

function failedText({ failed, reason }) {
  if (!failed) return '';
  return reason ? t('statusFailedReason', failed, reason) : t('statusFailedSuffix', failed);
}

async function cleanUp() {
  const keys = orphans.map((orphan) => orphan.key);
  const ok = await askConfirm(t('confirmCleanupTitle'), t('confirmCleanupMsg'), t('confirmCleanupOk'), orphanLabels());
  if (!ok) return;
  runAction(async () => {
    const { removed } = await sendMsg({ action: 'cleanupOrphans', keys });
    showStatus(removed === 1 ? t('statusCleanedOne') : t('statusCleanedMany', removed));
  });
}

function handleSubmit(e) {
  const form = e.target.closest('form[data-action="saveName"]');
  if (!form) return;
  e.preventDefault();
  const input = form.querySelector('.inline-name-input');
  const title = input ? input.value.trim() : '';
  if (!title) {
    showStatus(t('statusErrorPrefix', t('statusNameEmpty')), true);
    return;
  }
  const bookmarkId = form.dataset.id;
  const prevTitle = form.dataset.prevTitle || '';
  runAction(async () => {
    await sendMsg({ action: 'setTitle', bookmarkId, title });
    const undo = (prevTitle && prevTitle !== title) ? () => runAction(async () => {
      await sendMsg({ action: 'setTitle', bookmarkId, title: prevTitle });
      showStatus(t('statusUndone'));
    }) : null;
    showStatus(t('statusNameSaved'), { undo });
  }, { focusKey: `edit:${bookmarkId}` });
}

function handleChange(e) {
  const el = e.target;
  if (el.dataset.action !== 'toggleText') return;
  const bookmarkId = el.dataset.id;
  const showText = el.checked;
  runAction(async () => {
    if (showText) {
      await sendMsg({ action: 'showText', bookmarkId });
      showStatus(t('statusTextRestored'), {
        undo: () => runAction(async () => {
          await sendMsg({ action: 'hideText', bookmarkId });
          showStatus(t('statusUndone'));
        })
      });
    } else {
      await sendMsg({ action: 'hideText', bookmarkId });
      showStatus(t('statusTextHidden'), {
        undo: () => runAction(async () => {
          await sendMsg({ action: 'showText', bookmarkId });
          showStatus(t('statusUndone'));
        })
      });
    }
  });
}

// ---------- Keyboard shortcuts, notice, side panel layout ----------

// Chrome decides which suggested keys it really assigns, and users can change them. So show what is set right now.
function updateShortcutHint() {
  if (!chrome.commands || !chrome.commands.getAll) return;
  chrome.commands.getAll((commands) => {
    const labels = {
      'add-separator-bar': t('shortcutBar'),
      'add-separator-gap': t('shortcutGap'),
      'open-side-panel': t('shortcutPanel')
    };
    document.getElementById('shortcuts-hint').textContent = (commands || [])
      .filter((command) => labels[command.name])
      .map((command) => (command.shortcut
        ? t('shortcutAssigned', command.shortcut, labels[command.name])
        : t('shortcutUnassigned', labels[command.name])))
      .join(', ');
  });
}

function initNotice() {
  const notice = document.getElementById('notice');
  chrome.storage.local.get(NOTICE_KEY, (data) => {
    notice.hidden = !chrome.runtime.lastError && data[NOTICE_KEY] === true;
  });
  document.getElementById('notice-close').addEventListener('click', () => {
    notice.hidden = true;
    chrome.storage.local.set({ [NOTICE_KEY]: true }, () => { void chrome.runtime.lastError; });
    document.getElementById('search-input').focus({ preventScroll: true });
  });
}

// In the narrow side panel the tools are folded away, so the bookmarks start further up.
function initTools() {
  const tools = document.getElementById('tools');
  const narrow = window.matchMedia(NARROW_QUERY);
  const apply = () => { tools.open = !narrow.matches; };
  narrow.addEventListener('change', apply);
  apply();
}

function onUndoKey(e) {
  if (e.key.toLowerCase() !== 'z' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || !pendingUndo) return;
  if (e.target.closest('input:not([type="checkbox"]), dialog')) return;
  e.preventDefault();
  runUndo();
}

document.addEventListener('DOMContentLoaded', () => {
  applyI18n();
  initNotice();
  initTools();
  updateShortcutHint();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) updateShortcutHint(); });
  document.addEventListener('focusin', onToolbarFocusIn);
  document.addEventListener('pointermove', () => { document.documentElement.classList.add('uses-mouse'); });
  document.addEventListener('keydown', () => { document.documentElement.classList.remove('uses-mouse'); }, true);
  document.addEventListener('keydown', onToolbarKeyDown);
  document.addEventListener('keydown', onUndoKey);
  document.getElementById('shortcuts-change-btn').addEventListener('click', () => {
    chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }, () => { void chrome.runtime.lastError; });
  });
  const toast = document.getElementById('status-msg');
  const holdToast = () => { if (pendingUndo) clearTimeout(statusTimer); };
  const releaseToast = () => { if (pendingUndo) startStatusTimer(5000); };
  toast.addEventListener('mouseenter', holdToast);
  toast.addEventListener('focusin', holdToast);
  toast.addEventListener('mouseleave', releaseToast);
  toast.addEventListener('focusout', releaseToast);
  const versionEl = document.getElementById('version');
  if (versionEl) versionEl.textContent = 'v' + chrome.runtime.getManifest().version;

  const container = document.getElementById('bars-container');
  container.addEventListener('click', handleClick);
  container.addEventListener('change', handleChange);
  container.addEventListener('submit', handleSubmit);
  container.addEventListener('pointerdown', onHandlePointerDown);
  container.addEventListener('keydown', onHandleKeyDown);
  container.addEventListener('focusout', (e) => {
    if (kbGrab && e.target === kbGrab.handle) {
      clearKbGrab(false);
      flushLiveReload();
    }
  });

  document.getElementById('search-input').addEventListener('input', (e) => {
    searchQuery = e.target.value;
    renderBars();
  });
  document.getElementById('filter-select').addEventListener('change', (e) => {
    statusFilter = e.target.value;
    renderBars();
  });

  document.getElementById('hide-all-btn').addEventListener('click', async () => {
    const ok = await askConfirm(
      t('confirmHideAllTitle'),
      t('confirmHideAllMsg'),
      t('hideAllBtn')
    );
    if (!ok) return;
    runAction(async () => {
      const res = await sendMsg({ action: 'hideAllText' });
      const msg = t('statusHideAllDone', res.hidden) + failedText(res);
      const ids = Array.isArray(res.hiddenIds) ? res.hiddenIds : [];
      showStatus(msg, {
        isError: res.failed > 0 && res.hidden === 0,
        undo: ids.length > 0 ? () => runAction(async () => {
          await sendMsg({ action: 'showManyText', bookmarkIds: ids });
          showStatus(t('statusUndone'));
        }) : null
      });
    });
  });

  document.getElementById('show-all-btn').addEventListener('click', async () => {
    const ok = await askConfirm(
      t('confirmShowAllTitle'),
      t('confirmShowAllMsg'),
      t('showAllBtn')
    );
    if (!ok) return;
    runAction(async () => {
      const res = await sendMsg({ action: 'showAllText' });
      const ids = res.restoredIds;
      showStatus(restoredText(res), {
        isError: res.failed > 0 && res.restored === 0,
        undo: ids.length > 0 ? () => runAction(async () => {
          await sendMsg({ action: 'hideManyText', bookmarkIds: ids });
          showStatus(t('statusUndone'));
        }) : null
      });
    });
  });

  document.getElementById('export-btn').addEventListener('click', handleExport);

  const importFile = document.getElementById('import-file');
  document.getElementById('import-btn').addEventListener('click', () => {
    importFile.value = '';
    importFile.click();
  });
  importFile.addEventListener('change', () => {
    handleImportFile(importFile.files && importFile.files[0]);
  });

  document.getElementById('refresh-btn').addEventListener('click', () => loadBookmarks());

  document.getElementById('shortcuts-toggle').addEventListener('change', (e) => {
    const enabled = e.target.checked;
    runAction(async () => {
      await sendMsg({ action: 'setSettings', settings: { shortcutsEnabled: enabled } });
      showStatus(enabled ? t('statusShortcutsOn') : t('statusShortcutsOff'));
    });
  });

  if (chrome.bookmarks) {
    chrome.bookmarks.onCreated.addListener(scheduleLiveReload);
    chrome.bookmarks.onRemoved.addListener(scheduleLiveReload);
    chrome.bookmarks.onChanged.addListener(scheduleLiveReload);
    chrome.bookmarks.onMoved.addListener(scheduleLiveReload);
    chrome.bookmarks.onChildrenReordered.addListener(scheduleLiveReload);
  }
  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'sync' || area === 'local') {
        if (area === 'local' && Object.keys(changes).every((k) => k.startsWith('bbm_sep_cached_') || k.startsWith('bbm_ui_'))) return;
        scheduleLiveReload();
      }
    });
  }

  loadBookmarks();
});
