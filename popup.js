// Bookmark Bar Manager - Popup Script
// Author: Eugen Rieker
// Version: 1.2.0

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

function showStatus(msg, isError) {
  const el = document.getElementById('status');
  el.textContent = msg;
  el.classList.toggle('error', !!isError);
  el.style.display = 'block';
  clearTimeout(statusTimer);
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
      0
    );

    const restoreBtn = document.getElementById('restore-all');
    restoreBtn.disabled = busy || hiddenCount === 0;

    const hintEl = document.querySelector('.shortcut-hint');
    if (hintEl) {
      hintEl.style.display = (data && data.settings && data.settings.shortcutsEnabled === true) ? 'block' : 'none';
    }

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
    const data = await sendMsg({ action: 'getBookmarks' });
    const bars = Array.isArray(data && data.bars) ? data.bars : [];
    if (!bars.length) throw new Error(t('errBarNotFound'));
    const select = document.getElementById('bar-select');
    const selectedId = select && select.value ? select.value : null;
    const targetBar = (selectedId && bars.find((b) => b.id === selectedId))
      || bars.find((b) => b.items.length > 0)
      || bars[0];
    await sendMsg({
      action: 'addSeparator',
      barId: targetBar.id,
      afterIndex: targetBar.items.length,
      separatorType: type
    });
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

async function restoreAll() {
  if (busy) return;
  busy = true;
  setActionButtonsDisabled(true);
  try {
    const res = await sendMsg({ action: 'showAllText' });
    const msg = t('statusShowAllDone', res.restored) + (res.failed ? t('statusFailedSuffix', res.failed) : '');
    showStatus(msg, res.failed > 0 && res.restored === 0);
    await initPopupState();
  } catch (err) {
    showStatus(t('statusErrorPrefix', err.message), true);
  } finally {
    busy = false;
    setActionButtonsDisabled(false);
  }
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
  initPopupState();
});
