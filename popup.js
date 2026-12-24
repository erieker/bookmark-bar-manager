// Bookmark Bar Manager - Popup Script
// Version: 1.2.1

let statusTimer = null;
let busy = false;
let currentWindowId = null;
let hiddenCount = 0;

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
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
}

// A message with undo stays until the popup closes, other messages disappear after a moment.
function showStatus(msg, isError, undo) {
  const el = document.getElementById('status');
  el.textContent = msg;
  el.classList.toggle('error', !!isError);
  el.style.display = 'block';
  clearTimeout(statusTimer);
  if (undo) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'status-undo';
    btn.textContent = t('undoBtn');
    btn.addEventListener('click', undo);
    el.append(btn);
    return;
  }
  statusTimer = setTimeout(() => { el.style.display = 'none'; }, isError ? 3500 : 2500);
}

function sendMsg(payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(payload, (response) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else if (!response) reject(new Error(t('statusNoResponse')));
      else if (!response.success) reject(new Error(response.error || t('statusUnknownError')));
      else resolve(response.data);
    });
  });
}

function barLabel(bar) {
  if (bar.syncing === true) return `${bar.title} · ${t('badgeAccount')}`;
  if (bar.syncing === false) return `${bar.title} · ${t('badgeLocal')}`;
  return bar.title;
}

function setActionButtonsDisabled(disabled) {
  ['add-sep-bar', 'add-sep-dot', 'add-sep-gap', 'add-sep-wide'].forEach((id) => {
    const btn = document.getElementById(id);
    if (btn) btn.disabled = disabled;
  });
  const restoreBtn = document.getElementById('restore-all');
  if (restoreBtn) restoreBtn.disabled = disabled || hiddenCount === 0;
}

async function initPopupState() {
  if (chrome.windows && chrome.windows.getCurrent) {
    chrome.windows.getCurrent((win) => {
      void chrome.runtime.lastError;
      if (win && typeof win.id === 'number') currentWindowId = win.id;
    });
  }
  try {
    const data = await sendMsg({ action: 'getBookmarks' });
    const bars = Array.isArray(data && data.bars) ? data.bars : [];

    hiddenCount = bars.reduce(
      (sum, bar) => sum + bar.items.filter((item) => item.isHidden).length,
      data.outside.length
    );
    document.getElementById('uninstall-hint').hidden = hiddenCount === 0;

    const restoreBtn = document.getElementById('restore-all');
    restoreBtn.disabled = busy || hiddenCount === 0;

    document.getElementById('shortcut-hint').hidden = !(data.settings && data.settings.shortcutsEnabled === true);

    if (bars.length > 1) {
      const picker = document.getElementById('bar-picker');
      const select = document.getElementById('bar-select');
      const prevSelected = select.value;
      const defaultBar = bars.find((b) => b.items.length > 0) || bars[0];
      const activeId = (prevSelected && bars.some((b) => b.id === prevSelected)) ? prevSelected : defaultBar.id;
      select.replaceChildren(...bars.map((bar) => {
        const opt = document.createElement('option');
        opt.value = bar.id;
        opt.textContent = barLabel(bar);
        opt.selected = bar.id === activeId;
        return opt;
      }));
      picker.style.display = 'block';
    }
  } catch (_) {
    // Non-fatal: clicking an action will display the error.
  }
}

async function addAtEnd(type) {
  if (busy) return;
  busy = true;
  setActionButtonsDisabled(true);
  try {
    const barId = document.getElementById('bar-select').value || null;
    await sendMsg({ action: 'addSeparator', atEnd: true, barId, separatorType: type });
    const msgKey = type === 'bar' ? 'statusLineAdded'
      : (type === 'dot' ? 'statusDotAdded'
        : (type === 'wide' ? 'statusWideAdded' : 'statusGapAdded'));
    showStatus(t(msgKey), false);
  } catch (err) {
    showStatus(t('statusErrorPrefix', err.message), true);
  } finally {
    busy = false;
    setActionButtonsDisabled(false);
  }
}

// Runs one action on the names and brings the popup up to date before the result is shown.
async function runNameAction(action) {
  if (busy) return;
  busy = true;
  setActionButtonsDisabled(true);
  try {
    const showResult = await action();
    await initPopupState();
    showResult();
  } catch (err) {
    showStatus(t('statusErrorPrefix', err.message), true);
  } finally {
    busy = false;
    setActionButtonsDisabled(false);
  }
}

async function restoreAll() {
  await runNameAction(async () => {
    const res = await sendMsg({ action: 'showAllText' });
    const msg = t('statusShowAllDone', res.restored) + (res.failed ? t('statusFailedSuffix', res.failed) : '');
    const undo = res.restoredIds.length > 0 ? () => hideAgain(res.restoredIds) : null;
    return () => showStatus(msg, res.failed > 0 && res.restored === 0, undo);
  });
  // The button that had the focus is disabled now.
  (document.querySelector('.status-undo') || document.getElementById('open-options')).focus();
}

async function hideAgain(bookmarkIds) {
  await runNameAction(async () => {
    await sendMsg({ action: 'hideManyText', bookmarkIds });
    return () => showStatus(t('statusUndone'), false);
  });
  document.getElementById('restore-all').focus();
}

document.addEventListener('DOMContentLoaded', () => {
  applyI18n();
  const versionEl = document.getElementById('version');
  if (versionEl) versionEl.textContent = 'v' + chrome.runtime.getManifest().version;
  document.getElementById('open-options').addEventListener('click', () => {
    chrome.runtime.openOptionsPage(() => {
      void chrome.runtime.lastError;
      window.close();
    });
  });
  document.getElementById('open-sidepanel').addEventListener('click', () => {
    if (!chrome.sidePanel || !chrome.sidePanel.open) {
      chrome.runtime.openOptionsPage(() => {
        void chrome.runtime.lastError;
        window.close();
      });
      return;
    }
    const openFor = (windowId) => {
      chrome.sidePanel.open({ windowId }).then(() => window.close(), () => {
        showStatus(t('statusErrorPrefix', t('errSidePanelUnavailable')), true);
      });
    };
    if (typeof currentWindowId === 'number') {
      openFor(currentWindowId);
      return;
    }
    chrome.windows.getCurrent((win) => {
      void chrome.runtime.lastError;
      if (win && typeof win.id === 'number') {
        currentWindowId = win.id;
        openFor(win.id);
      } else {
        showStatus(t('statusErrorPrefix', t('errSidePanelUnavailable')), true);
      }
    });
  });
  document.getElementById('add-sep-bar').addEventListener('click', () => addAtEnd('bar'));
  document.getElementById('add-sep-dot').addEventListener('click', () => addAtEnd('dot'));
  document.getElementById('add-sep-gap').addEventListener('click', () => addAtEnd('gap'));
  document.getElementById('add-sep-wide').addEventListener('click', () => addAtEnd('wide'));
  document.getElementById('restore-all').addEventListener('click', restoreAll);
  document.getElementById('shortcuts-change-btn').addEventListener('click', () => {
    chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }, () => { void chrome.runtime.lastError; });
  });
  initPopupState();
});
