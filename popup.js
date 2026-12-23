// Bookmark Bar Manager - Popup Script
// Author: Eugen Rieker
// Version: 1.2.0

let statusTimer = null;
let busy = false;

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
      else if (!response) reject(new Error('Keine Antwort von der Erweiterung'));
      else if (!response.success) reject(new Error(response.error || 'Unbekannter Fehler'));
      else resolve(response.data);
    });
  });
}

function barLabel(bar) {
  if (bar.syncing === true) return `${bar.title} · Google-Konto`;
  if (bar.syncing === false) return `${bar.title} · Lokal`;
  return bar.title;
}

async function initPopupState() {
  try {
    const data = await sendMsg({ action: 'getBookmarks' });
    const bars = Array.isArray(data && data.bars) ? data.bars : [];

    const hiddenCount = bars.reduce(
      (sum, bar) => sum + bar.items.filter((item) => item.isHidden).length,
      0
    );
    const summaryEl = document.getElementById('summary');
    summaryEl.textContent = hiddenCount > 0
      ? `Leiste anpassen · ${hiddenCount} versteckt`
      : 'Leiste anpassen';

    const restoreBtn = document.getElementById('restore-all');
    restoreBtn.disabled = hiddenCount === 0;

    if (bars.length > 1) {
      const picker = document.getElementById('bar-picker');
      const select = document.getElementById('bar-select');
      const defaultBar = bars.find((b) => b.items.length > 0) || bars[0];
      select.replaceChildren(...bars.map((bar) => {
        const opt = document.createElement('option');
        opt.value = bar.id;
        opt.textContent = barLabel(bar);
        opt.selected = bar.id === defaultBar.id;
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
  try {
    const data = await sendMsg({ action: 'getBookmarks' });
    const bars = Array.isArray(data && data.bars) ? data.bars : [];
    if (!bars.length) throw new Error('Keine Lesezeichenleiste gefunden');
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
    showStatus(type === 'bar' ? 'Linie eingefügt' : 'Leerraum eingefügt', false);
  } catch (err) {
    showStatus('Fehler: ' + err.message, true);
  } finally {
    busy = false;
  }
}

async function restoreAll() {
  if (busy) return;
  busy = true;
  try {
    const res = await sendMsg({ action: 'showAllText' });
    const msg = `${res.restored} wiederhergestellt` + (res.failed ? `, ${res.failed} fehlgeschlagen` : '');
    showStatus(msg, res.failed > 0 && res.restored === 0);
    await initPopupState();
  } catch (err) {
    showStatus('Fehler: ' + err.message, true);
  } finally {
    busy = false;
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const versionEl = document.getElementById('version');
  if (versionEl) versionEl.textContent = 'v' + chrome.runtime.getManifest().version;
  document.getElementById('open-options').addEventListener('click', () => {
    chrome.runtime.openOptionsPage(() => window.close());
  });
  document.getElementById('add-sep-bar').addEventListener('click', () => addAtEnd('bar'));
  document.getElementById('add-sep-gap').addEventListener('click', () => addAtEnd('gap'));
  document.getElementById('restore-all').addEventListener('click', restoreAll);
  initPopupState();
});
