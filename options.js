// Bookmark Bar Manager - Options Page Script
// Author: Eugen Rieker
// Version: 1.2.0

let barGroups = [];
let storageInfo = null;
let statusTimer = null;
let reloadTimer = null;
let liveTimer = null;
let busy = false;
let searchQuery = '';
let statusFilter = 'all';
let activeDrag = null;
let kbGrab = null;

function showStatus(msg, isError = false) {
  const el = document.getElementById('status-msg');
  el.textContent = msg;
  el.classList.toggle('error', !!isError);
  el.classList.add('show');
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => el.classList.remove('show'), isError ? 4200 : 2600);
}

function announce(msg) {
  const region = document.getElementById('live-region');
  if (!region) return;
  region.textContent = '';
  clearTimeout(liveTimer);
  liveTimer = setTimeout(() => { region.textContent = msg; }, 120);
}

function sendMsg(payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(payload, (response) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else if (!response) reject(new Error('Keine Antwort von der Erweiterung'));
      else if (!response.success) reject(new Error(response.error || 'Unbekannter Fehler'));
      else resolve(response.data);
    });
  });
}

function askConfirm(title, message, okLabel) {
  const dialog = document.getElementById('confirm-dialog');
  document.getElementById('confirm-title').textContent = title;
  document.getElementById('confirm-message').textContent = message;
  document.getElementById('confirm-ok-btn').textContent = okLabel || 'Bestätigen';
  return new Promise((resolve) => {
    const onClose = () => {
      dialog.removeEventListener('close', onClose);
      const val = dialog.returnValue;
      dialog.returnValue = '';
      resolve(val === 'confirm');
    };
    dialog.addEventListener('close', onClose);
    dialog.showModal();
  });
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1).replace('.', ',')} KB`;
}

function isFiltered() {
  return searchQuery.trim() !== '' || statusFilter !== 'all';
}

function matchesFilter(bm) {
  if (statusFilter === 'hidden' && !bm.isHidden) return false;
  if (statusFilter === 'visible' && (bm.isHidden || bm.isMissingName || bm.isSeparator)) return false;
  if (statusFilter === 'missing' && !bm.isMissingName) return false;
  if (statusFilter === 'separator' && !bm.isSeparator) return false;

  const q = searchQuery.trim().toLowerCase();
  if (!q) return true;
  if (bm.isSeparator) return 'trenner separator linie leerraum'.includes(q);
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
  const titleSpan = document.createElement('span');
  titleSpan.textContent = headerText;
  header.appendChild(titleSpan);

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
  const pct = Math.min(100, Math.round((storageInfo.bytesUsed / Math.max(1, storageInfo.bytesQuota)) * 100));
  if (fillEl) fillEl.style.width = `${Math.max(storageInfo.bytesUsed > 0 ? 4 : 0, pct)}%`;
  metaEl.textContent = `${formatBytes(storageInfo.bytesUsed)} / ${formatBytes(storageInfo.bytesQuota)} · ${storageInfo.itemsUsed}/${storageInfo.itemsQuota}`;
}

async function loadBookmarks({ silent = false } = {}) {
  const container = document.getElementById('bars-container');
  if (!silent) {
    container.replaceChildren(
      makeCard('Bookmarks Leiste', null, false, [messageBox('Lade Bookmarks…', false)])
    );
  }
  try {
    const data = await sendMsg({ action: 'getBookmarks' });
    barGroups = Array.isArray(data && data.bars) ? data.bars : [];
    storageInfo = (data && data.storage) || null;
    updateStorageMeta();
    renderBars();
  } catch (e) {
    container.replaceChildren(
      makeCard('Bookmarks Leiste', null, false, [messageBox('Fehler: ' + e.message, true)])
    );
  }
}

function scheduleLiveReload() {
  if (busy || activeDrag || kbGrab || document.querySelector('.inline-name-form')) return;
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    if (!busy && !activeDrag && !kbGrab && !document.querySelector('.inline-name-form')) {
      loadBookmarks({ silent: true });
    }
  }, 150);
}

function makeAddRow(barId, position, alwaysVisible = false) {
  const addRow = document.createElement('li');
  addRow.className = 'add-sep-area' + (alwaysVisible ? ' always-visible' : '');

  const controls = document.createElement('div');
  controls.className = 'add-sep-controls';

  const addBarBtn = document.createElement('button');
  addBarBtn.type = 'button';
  addBarBtn.className = 'btn btn-sep-bar';
  addBarBtn.textContent = '+ Linie';
  addBarBtn.title = position === 0 ? 'Linie ganz oben einfügen' : `Linie nach Position ${position} einfügen`;
  addBarBtn.dataset.action = 'addSeparator';
  addBarBtn.dataset.barId = barId;
  addBarBtn.dataset.index = String(position);
  addBarBtn.dataset.sepType = 'bar';

  const addGapBtn = document.createElement('button');
  addGapBtn.type = 'button';
  addGapBtn.className = 'btn btn-sep-gap';
  addGapBtn.textContent = '+ Leerraum';
  addGapBtn.title = position === 0 ? 'Leerraum ganz oben einfügen' : `Leerraum nach Position ${position} einfügen`;
  addGapBtn.dataset.action = 'addSeparator';
  addGapBtn.dataset.barId = barId;
  addGapBtn.dataset.index = String(position);
  addGapBtn.dataset.sepType = 'gap';

  controls.append(addBarBtn, addGapBtn);
  addRow.appendChild(controls);
  return addRow;
}

function makeDragHandle(itemLabel, canDrag) {
  const handle = document.createElement('button');
  handle.type = 'button';
  handle.className = 'drag-handle';
  handle.textContent = '⋮⋮';
  handle.disabled = !canDrag;
  handle.setAttribute('aria-pressed', 'false');
  handle.setAttribute(
    'aria-label',
    `${itemLabel} verschieben (Ziehen oder Leertaste + Pfeiltasten)`
  );
  handle.title = canDrag
    ? 'Ziehen zum Umsortieren (oder Leertaste + ↑/↓)'
    : 'Filter leeren, um die Reihenfolge zu ändern';
  return handle;
}

function makeSeparatorRow(bm, barId, index, canDrag) {
  const li = document.createElement('li');
  li.className = 'bookmark-item is-separator';
  li.dataset.itemId = bm.id;
  li.dataset.barId = barId;
  li.dataset.index = String(index);

  const typeLabel = bm.separatorType === 'bar' ? 'Vertikale Linie' : 'Leerraum-Trenner';
  li.appendChild(makeDragHandle(typeLabel, canDrag));

  const preview = document.createElement('span');
  preview.className = 'sep-preview';
  preview.setAttribute('aria-hidden', 'true');
  const previewShape = document.createElement('span');
  previewShape.className = bm.separatorType === 'bar' ? 'sep-preview-line' : 'sep-preview-gap';
  preview.appendChild(previewShape);
  li.appendChild(preview);

  const labelEl = document.createElement('span');
  labelEl.className = 'separator-label';
  labelEl.textContent = 'Trenner';

  const badgeEl = document.createElement('span');
  badgeEl.className = 'separator-type-badge';
  badgeEl.textContent = typeLabel;

  const actionsEl = document.createElement('div');
  actionsEl.className = 'actions';
  actionsEl.style.marginLeft = 'auto';
  if (bm.isOutdated) {
    const oldBadge = document.createElement('span');
    oldBadge.className = 'separator-outdated-badge';
    oldBadge.textContent = 'Veraltet';
    oldBadge.title = 'Nutzt noch eine alte Extension-URL statt der iconfreien Trenner-Seite';
    actionsEl.appendChild(oldBadge);
  }
  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'btn btn-remove';
  removeBtn.textContent = 'Entfernen';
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

  const displayName = bm.isFolder
    ? (bm.title || '(Ordner ohne Name)')
    : (bm.originalTitle || '(kein Name)');
  li.appendChild(makeDragHandle(displayName, canDrag));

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
    const ph = document.createElement('span');
    ph.className = 'favicon-placeholder';
    frame.appendChild(ph);
  }
  li.appendChild(frame);

  const textWrap = document.createElement('div');
  textWrap.className = 'bookmark-text';

  const nameEl = document.createElement('span');
  nameEl.className = 'bookmark-name' + ((bm.isHidden || bm.isMissingName) ? ' hidden-label' : '');
  nameEl.title = displayName;
  nameEl.textContent = (bm.isHidden ? '(versteckt) ' : '') + displayName;
  textWrap.appendChild(nameEl);

  const metaText = bm.isFolder ? 'Ordner' : hostOf(bm.url);
  const metaExtra = bm.fromLegacy
    ? ' · aus alter Sicherung, bitte Namen prüfen'
    : (bm.isMissingName ? ' · ohne gesicherten Namen (z. B. nach Neuinstallation)' : '');
  if (metaText || metaExtra) {
    const metaEl = document.createElement('span');
    metaEl.className = 'bookmark-meta';
    metaEl.textContent = metaText + metaExtra;
    textWrap.appendChild(metaEl);
  }
  li.appendChild(textWrap);

  const actionsEl = document.createElement('div');
  actionsEl.className = 'actions';

  if (!bm.isFolder && bm.isMissingName) {
    const missingBadge = document.createElement('span');
    missingBadge.className = 'missing-name-label';
    missingBadge.textContent = 'Kein Name';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn btn-neutral';
    editBtn.textContent = 'Name setzen';
    editBtn.dataset.action = 'openNameEditor';
    editBtn.dataset.id = bm.id;
    editBtn.dataset.host = hostOf(bm.url);

    actionsEl.append(missingBadge, editBtn);
  } else if (!bm.isFolder) {
    const toggleLabelEl = document.createElement('span');
    toggleLabelEl.className = 'toggle-label';
    toggleLabelEl.textContent = bm.isHidden ? 'Text aus' : 'Text an';

    const label = document.createElement('label');
    label.className = 'toggle';
    label.title = bm.isHidden ? 'Text einblenden' : 'Text ausblenden';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = !bm.isHidden;
    checkbox.dataset.action = 'toggleText';
    checkbox.dataset.id = bm.id;
    checkbox.setAttribute('aria-label', `${displayName}: Text ${bm.isHidden ? 'einblenden' : 'ausblenden'}`);

    const slider = document.createElement('span');
    slider.className = 'toggle-slider';

    label.append(checkbox, slider);
    actionsEl.append(toggleLabelEl, label);
  }
  li.appendChild(actionsEl);
  return li;
}

function renderBars() {
  const container = document.getElementById('bars-container');
  if (!barGroups.length) {
    container.replaceChildren(
      makeCard('Bookmarks Leiste', null, false, [messageBox('Keine Bookmarks in der Leiste gefunden.', false)])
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
    const banner = document.createElement('div');
    banner.className = 'repair-banner';
    const text = document.createElement('span');
    text.textContent = `${outdatedCount} veraltete${outdatedCount === 1 ? 'r' : ''} Trenner gefunden (alte Extension-URL). Mit „Alle reparieren“ werden sie auf iconfreie Trenner umgestellt.`;
    const repairBtn = document.createElement('button');
    repairBtn.type = 'button';
    repairBtn.className = 'btn btn-repair';
    repairBtn.textContent = 'Alle reparieren';
    repairBtn.dataset.action = 'repairSeparators';
    banner.append(text, repairBtn);
    topNodes.push(banner);
  }

  if (storageInfo && storageInfo.orphanCount > 0) {
    const orphanBanner = document.createElement('div');
    orphanBanner.className = 'repair-banner';
    const text = document.createElement('span');
    text.textContent = `${storageInfo.orphanCount} verwaiste Sicherung${storageInfo.orphanCount === 1 ? '' : 'en'} gefunden (Lesezeichen nicht mehr vorhanden).`;
    const cleanBtn = document.createElement('button');
    cleanBtn.type = 'button';
    cleanBtn.className = 'btn btn-neutral';
    cleanBtn.textContent = 'Aufräumen';
    cleanBtn.dataset.action = 'cleanupOrphans';
    orphanBanner.append(text, cleanBtn);
    topNodes.push(orphanBanner);
  }

  const cards = barGroups.map((bar) => {
    const badgeText = !showBarBadges ? null
      : (bar.syncing === true ? 'Google-Konto' : (bar.syncing === false ? 'Lokal (dieses Gerät)' : null));
    const isLocalBadge = bar.syncing === false;

    const visibleItems = filtered ? bar.items.filter(matchesFilter) : bar.items;
    const bodyNodes = [];

    if (!visibleItems.length) {
      const msg = filtered
        ? 'Keine Treffer für den aktuellen Filter.'
        : (showBarBadges ? 'Keine Bookmarks in dieser Leiste.' : 'Keine Bookmarks in der Leiste gefunden.');
      bodyNodes.push(messageBox(msg, false));
      if (!filtered) {
        const ul = document.createElement('ul');
        ul.className = 'bookmark-list';
        ul.dataset.barId = bar.id;
        ul.appendChild(makeAddRow(bar.id, 0, true));
        bodyNodes.push(ul);
      }
    } else {
      const ul = document.createElement('ul');
      ul.className = 'bookmark-list';
      ul.dataset.barId = bar.id;
      if (!filtered) ul.appendChild(makeAddRow(bar.id, 0));
      visibleItems.forEach((bm) => {
        const realIndex = bar.items.indexOf(bm);
        ul.appendChild(bm.isSeparator
          ? makeSeparatorRow(bm, bar.id, realIndex, canDrag)
          : makeBookmarkRow(bm, bar.id, realIndex, canDrag));
        if (!filtered) ul.appendChild(makeAddRow(bar.id, realIndex + 1));
      });
      bodyNodes.push(ul);
    }

    return makeCard(bar.title || 'Bookmarks Leiste', badgeText, isLocalBadge, bodyNodes);
  });

  container.replaceChildren(...topNodes, ...cards);
}

function setControlsDisabled(disabled) {
  document.querySelectorAll('#bars-container button, #bars-container input[type="checkbox"], .toolbar-card button')
    .forEach((el) => { el.disabled = disabled; });
}

async function runAction(fn) {
  if (busy) return;
  busy = true;
  setControlsDisabled(true);
  try {
    await fn();
  } catch (err) {
    showStatus('Fehler: ' + err.message, true);
  } finally {
    busy = false;
    await loadBookmarks({ silent: true });
    document.querySelectorAll('.toolbar-card button').forEach((el) => { el.disabled = false; });
  }
}

// ---------- Inline name editor ----------

function openInlineNameEditor(actionsEl, bookmarkId, host) {
  const form = document.createElement('form');
  form.className = 'inline-name-form';
  form.dataset.action = 'saveName';
  form.dataset.id = bookmarkId;

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'inline-name-input';
  input.placeholder = host || 'Lesezeichen-Name';
  input.required = true;
  input.maxLength = 200;

  const saveBtn = document.createElement('button');
  saveBtn.type = 'submit';
  saveBtn.className = 'btn btn-primary';
  saveBtn.textContent = 'Speichern';

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'btn btn-neutral';
  cancelBtn.textContent = 'Abbrechen';
  cancelBtn.dataset.action = 'cancelNameEditor';

  form.append(input, saveBtn, cancelBtn);
  actionsEl.replaceChildren(form);
  input.focus();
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
  if (d.handle.hasPointerCapture(d.pointerId)) {
    try { d.handle.releasePointerCapture(d.pointerId); } catch (_) {}
  }

  if (commit && d.dropSlot !== d.oldIndex && d.dropSlot !== d.oldIndex + 1) {
    runAction(async () => {
      await sendMsg({ action: 'moveBookmark', bookmarkId: d.itemId, targetIndex: d.dropSlot });
      const shownPos = d.dropSlot > d.oldIndex ? d.dropSlot : d.dropSlot + 1;
      showStatus(`Auf Position ${shownPos} verschoben`);
      announce(`Auf Position ${shownPos} verschoben`);
    });
  } else if (!commit) {
    announce('Verschieben abgebrochen');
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
}

// ---------- Keyboard reordering (Space/Enter grab, Arrows move, Esc cancel) ----------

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
  if (!handle || handle.disabled || busy || isFiltered()) return;
  const item = handle.closest('.bookmark-item');
  const list = item && item.closest('.bookmark-list');
  if (!item || !list) return;

  if (!kbGrab) {
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      kbGrab = { handle, item, itemId: item.dataset.itemId };
      handle.setAttribute('aria-pressed', 'true');
      item.classList.add('is-lifted');
      announce('Eintrag gegriffen. Pfeiltasten hoch/runter zum Verschieben, Leertaste zum Ablegen, Escape zum Abbrechen.');
    }
    return;
  }

  if (kbGrab.handle !== handle) return;

  if (e.key === ' ' || e.key === 'Enter' || e.key === 'Escape') {
    e.preventDefault();
    clearKbGrab(true);
    announce(e.key === 'Escape' ? 'Verschieben beendet' : 'Eintrag abgelegt');
    return;
  }

  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
  e.preventDefault();

  const bar = barGroups.find((b) => b.id === item.dataset.barId);
  if (!bar) return;
  const oldIndex = parseInt(item.dataset.index, 10);
  const targetSlot = e.key === 'ArrowUp' ? oldIndex - 1 : oldIndex + 2;
  if (targetSlot < 0 || targetSlot > bar.items.length) return;

  const movedId = item.dataset.itemId;
  clearKbGrab(false);
  runAction(async () => {
    await sendMsg({ action: 'moveBookmark', bookmarkId: movedId, targetIndex: targetSlot });
    const newPos = e.key === 'ArrowUp' ? oldIndex : oldIndex + 2;
    announce(`Verschoben auf Position ${newPos}`);
  }).then(() => {
    const newHandle = document.querySelector(`.bookmark-item[data-item-id="${movedId}"] .drag-handle`);
    if (newHandle) {
      newHandle.closest('.bookmark-item')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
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
    showStatus(`Backup exportiert (${data.entries.length} Einträge)`);
  } catch (err) {
    showStatus('Fehler: ' + err.message, true);
  }
}

async function handleImportFile(file) {
  if (!file) return;
  if (file.size > 1024 * 1024) {
    showStatus('Fehler: Backup-Datei ist zu groß (max. 1 MB)', true);
    return;
  }
  try {
    const text = await file.text();
    const payload = JSON.parse(text);
    runAction(async () => {
      const res = await sendMsg({ action: 'importBackup', payload });
      const parts = [`${res.imported} importiert`];
      if (res.skipped > 0) parts.push(`${res.skipped} bereits vorhanden`);
      if (res.invalid > 0) parts.push(`${res.invalid} ungültig übersprungen`);
      showStatus('Backup: ' + parts.join(', '));
    });
  } catch (err) {
    showStatus('Fehler: Backup konnte nicht gelesen werden (' + err.message + ')', true);
  }
}

// ---------- Event handlers ----------

function handleClick(e) {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  if (action === 'openNameEditor') {
    const actionsEl = btn.closest('.actions');
    if (actionsEl) openInlineNameEditor(actionsEl, btn.dataset.id, btn.dataset.host);
  } else if (action === 'cancelNameEditor') {
    loadBookmarks({ silent: true });
  } else if (action === 'removeSeparator') {
    runAction(async () => {
      await sendMsg({ action: 'removeSeparator', bookmarkId: btn.dataset.id });
      showStatus('Trenner entfernt');
    });
  } else if (action === 'addSeparator') {
    runAction(async () => {
      const afterIndex = parseInt(btn.dataset.index, 10);
      const sepType = btn.dataset.sepType;
      const barId = btn.dataset.barId;
      await sendMsg({ action: 'addSeparator', barId, afterIndex, separatorType: sepType });
      showStatus(sepType === 'bar' ? 'Linie eingefügt' : 'Leerraum eingefügt');
    });
  } else if (action === 'repairSeparators') {
    runAction(async () => {
      const res = await sendMsg({ action: 'repairSeparators' });
      const count = (res && res.repaired) || 0;
      showStatus(count === 1 ? '1 Trenner repariert' : `${count} Trenner repariert`);
    });
  } else if (action === 'cleanupOrphans') {
    runAction(async () => {
      const res = await sendMsg({ action: 'cleanupOrphans' });
      const count = (res && res.removed) || 0;
      showStatus(count === 1 ? '1 verwaiste Sicherung entfernt' : `${count} verwaiste Sicherungen entfernt`);
    });
  }
}

function handleSubmit(e) {
  const form = e.target.closest('form[data-action="saveName"]');
  if (!form) return;
  e.preventDefault();
  const input = form.querySelector('.inline-name-input');
  const title = input ? input.value.trim() : '';
  if (!title) {
    showStatus('Fehler: Name darf nicht leer sein', true);
    return;
  }
  const bookmarkId = form.dataset.id;
  runAction(async () => {
    await sendMsg({ action: 'setTitle', bookmarkId, title });
    showStatus('Name gespeichert');
  });
}

function handleChange(e) {
  const el = e.target;
  if (el.dataset.action !== 'toggleText') return;
  const bookmarkId = el.dataset.id;
  const showText = el.checked;
  runAction(async () => {
    if (showText) {
      await sendMsg({ action: 'showText', bookmarkId });
      showStatus('Text wiederhergestellt');
    } else {
      await sendMsg({ action: 'hideText', bookmarkId });
      showStatus('Text ausgeblendet');
    }
  });
}

document.addEventListener('DOMContentLoaded', () => {
  const versionEl = document.getElementById('version');
  if (versionEl) versionEl.textContent = 'v' + chrome.runtime.getManifest().version;

  const container = document.getElementById('bars-container');
  container.addEventListener('click', handleClick);
  container.addEventListener('change', handleChange);
  container.addEventListener('submit', handleSubmit);
  container.addEventListener('pointerdown', onHandlePointerDown);
  container.addEventListener('keydown', onHandleKeyDown);
  container.addEventListener('focusout', (e) => {
    if (kbGrab && e.target === kbGrab.handle) clearKbGrab(false);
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
      'Alle Texte ausblenden?',
      'Alle sichtbaren Lesezeichen in deinen Leisten werden auf Icon-only gestellt. Die originalen Namen werden vorher gesichert.',
      'Alle ausblenden'
    );
    if (!ok) return;
    runAction(async () => {
      const res = await sendMsg({ action: 'hideAllText' });
      const msg = `${res.hidden} ausgeblendet` + (res.failed ? `, ${res.failed} fehlgeschlagen` : '');
      showStatus(msg, res.failed > 0 && res.hidden === 0);
    });
  });

  document.getElementById('show-all-btn').addEventListener('click', async () => {
    const ok = await askConfirm(
      'Alle Texte einblenden?',
      'Alle ausgeblendeten Lesezeichen mit gesichertem Namen werden wiederhergestellt. Das empfiehlt sich besonders vor einer Deinstallation.',
      'Alle einblenden'
    );
    if (!ok) return;
    runAction(async () => {
      const res = await sendMsg({ action: 'showAllText' });
      const msg = `${res.restored} wiederhergestellt` + (res.failed ? `, ${res.failed} fehlgeschlagen` : '');
      showStatus(msg, res.failed > 0 && res.restored === 0);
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

  if (chrome.bookmarks) {
    chrome.bookmarks.onCreated.addListener(scheduleLiveReload);
    chrome.bookmarks.onRemoved.addListener(scheduleLiveReload);
    chrome.bookmarks.onChanged.addListener(scheduleLiveReload);
    chrome.bookmarks.onMoved.addListener(scheduleLiveReload);
    chrome.bookmarks.onChildrenReordered.addListener(scheduleLiveReload);
  }

  loadBookmarks();
});
