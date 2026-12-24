// Bookmark Bar Manager - Background Service Worker
// Author: Eugen Rieker
// Version: 1.2.0
//
// Storage (chrome.storage.sync):
//   bbm_t_<hash>[_<n>]  { u: <bookmark url>, t: <first original title>, a?: [<titles>], m?: 1 }
//                       one entry per hidden bookmark URL (with slot probing _1.._15 on rare 32-bit
//                       hash collisions). Keeps `t` as a string for v1.0.7 compatibility; adds `a`
//                       only when multiple hidden bookmarks share a URL with different titles.
//   bbm_hidden_titles   { <id>: <title> }  legacy format up to v1.0.6, read only for migration.
//                       Kept untouched so other devices can still migrate their own entries.
// Storage (chrome.storage.local):
//   bbm_local_titles        { <bookmark id>: { u: <url>, t: <title> } }  exact per-device mapping
//                           so duplicate URLs with different titles survive manual reordering.
//   bbm_folder_titles       { <folder id>: <title> }  local backup for hidden folder names
//                           (folders have no URL for cross-device matching).
//   bbm_sep_cached_<type>   true once each hosted separator page was opened once so Chrome caches its favicon.

const ENTRY_PREFIX = 'bbm_t_';
const LEGACY_KEY = 'bbm_hidden_titles';
const LOCAL_TITLES_KEY = 'bbm_local_titles';
const LOCAL_FOLDERS_KEY = 'bbm_folder_titles';
const SETTINGS_KEY = 'bbm_settings';
const DEFAULT_SETTINGS = { shortcutsEnabled: false };
const SEP_CACHED_KEYS = {
  bar: 'bbm_sep_cached_bar_v2',
  dot: 'bbm_sep_cached_dot_v1',
  gap: 'bbm_sep_cached_gap_v2',
  wide: 'bbm_sep_cached_wide_v1'
};
const MAX_COLLISION_SLOTS = 15;
const SYNC_QUOTA_BYTES = 102400;
const SYNC_MAX_ITEM_BYTES = 8192;
const SYNC_MAX_ITEMS = 512;
const BACKUP_FORMAT = 'bookmark-bar-manager-backup';
const BACKUP_VERSION = 2;
const MAX_BACKUP_URL_LEN = 2048;
const MAX_BACKUP_TITLE_LEN = 300;
const MAX_TITLES_PER_URL = 20;
const ALLOWED_BACKUP_SCHEMES = new Set([
  'http:',
  'https:',
  'ftp:',
  'file:',
  'chrome:',
  'edge:',
  'about:',
  'mailto:',
  'view-source:'
]);
const HOSTED_SEPARATOR_URLS = {
  bar: 'https://erieker.github.io/bookmark-bar-manager/bar.html',
  dot: 'https://erieker.github.io/bookmark-bar-manager/dot.html',
  gap: 'https://erieker.github.io/bookmark-bar-manager/gap.html',
  wide: 'https://erieker.github.io/bookmark-bar-manager/wide.html'
};
const HOSTED_SEPARATOR_TITLES = {
  bar: '',
  dot: '',
  gap: '',
  wide: '\u2003\u2003'
};
const LEGACY_SEPARATOR_TITLES = { bar: '|', gap: '  ' };
const LEGACY_SEPARATOR_URL_RE = /^chrome-extension:\/\/[a-p]{32}\/separator\.html(?:[?#].*)?$/;

// ---------- i18n ----------

function t(key, ...subs) {
  if (chrome.i18n && typeof chrome.i18n.getMessage === 'function') {
    const msg = chrome.i18n.getMessage(key, subs.map(String));
    if (msg) return msg;
  }
  return key;
}

// ---------- chrome API wrappers (always check lastError) ----------

function call(fn, ...args) {
  return new Promise((resolve, reject) => {
    fn(...args, (result) => {
      const err = chrome.runtime.lastError;
      if (err) reject(new Error(err.message || String(err)));
      else resolve(result);
    });
  });
}

const bm = {
  tree: () => call(chrome.bookmarks.getTree.bind(chrome.bookmarks)),
  children: (id) => call(chrome.bookmarks.getChildren.bind(chrome.bookmarks), id),
  get: (id) => call(chrome.bookmarks.get.bind(chrome.bookmarks), id).then((r) => (r && r[0]) || null),
  update: (id, changes) => call(chrome.bookmarks.update.bind(chrome.bookmarks), id, changes),
  create: (props) => call(chrome.bookmarks.create.bind(chrome.bookmarks), props),
  move: (id, dest) => call(chrome.bookmarks.move.bind(chrome.bookmarks), id, dest),
  remove: (id) => call(chrome.bookmarks.remove.bind(chrome.bookmarks), id)
};

const sync = {
  get: (keys) => call(chrome.storage.sync.get.bind(chrome.storage.sync), keys),
  set: (items) => call(chrome.storage.sync.set.bind(chrome.storage.sync), items),
  remove: (keys) => call(chrome.storage.sync.remove.bind(chrome.storage.sync), keys),
  bytesInUse: (keys) => call(chrome.storage.sync.getBytesInUse.bind(chrome.storage.sync), keys)
};

const local = {
  get: (keys) => call(chrome.storage.local.get.bind(chrome.storage.local), keys),
  set: (items) => call(chrome.storage.local.set.bind(chrome.storage.local), items)
};

// ---------- serialize all state changes (S3) ----------

let queue = Promise.resolve();
function serialized(task) {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

// ---------- badge feedback for keyboard commands ----------

// In MV3 a 1.4s timer usually completes before the SW idles out; chrome.alarms has a 30s minimum.
let badgeTimer = null;
function flashBadge(text, color) {
  if (!chrome.action || !chrome.action.setBadgeText) return;
  try {
    chrome.action.setBadgeBackgroundColor({ color }, () => { void chrome.runtime.lastError; });
    chrome.action.setBadgeText({ text }, () => { void chrome.runtime.lastError; });
    clearTimeout(badgeTimer);
    badgeTimer = setTimeout(() => {
      chrome.action.setBadgeText({ text: '' }, () => { void chrome.runtime.lastError; });
    }, 1400);
  } catch (_) {}
}

// ---------- key / entry helpers ----------

// FNV-1a 32 bit, stable short key for a URL. Collisions probe suffixes _1.._15.
function urlKey(url) {
  let h = 0x811c9dc5;
  for (let i = 0; i < url.length; i++) {
    h ^= url.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return ENTRY_PREFIX + h.toString(16).padStart(8, '0');
}

function hashSlots(url) {
  const base = urlKey(url);
  const slots = [base];
  for (let i = 1; i <= MAX_COLLISION_SLOTS; i++) slots.push(`${base}_${i}`);
  return slots;
}

function entryTitles(entry) {
  if (!entry) return [];
  if (Array.isArray(entry.a)) {
    const clean = entry.a.filter((v) => typeof v === 'string' && v !== '');
    if (clean.length > 0) return clean;
  }
  return (typeof entry.t === 'string' && entry.t !== '') ? [entry.t] : [];
}

function makeEntryValue(url, titles, legacyFlag) {
  const value = { u: url, t: titles[0] };
  if (titles.length > 1) value.a = titles;
  if (legacyFlag) value.m = 1;
  return value;
}

function allSame(list) {
  return list.length <= 1 || list.every((v) => v === list[0]);
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function entryByteSize(key, value) {
  const json = JSON.stringify({ [key]: value });
  if (typeof TextEncoder === 'function') {
    return new TextEncoder().encode(json).length;
  }
  return json.length * 3;
}

function parseSyncMap(all) {
  const byUrl = new Map();
  const usedKeys = new Set();
  const allSyncEntries = [];
  for (const [k, v] of Object.entries(all)) {
    if (!k.startsWith(ENTRY_PREFIX)) continue;
    usedKeys.add(k);
    allSyncEntries.push({ key: k, entry: v });
    if (!isPlainObject(v) || typeof v.u !== 'string') continue;
    const titles = entryTitles(v);
    if (titles.length === 0) continue;
    if (!byUrl.has(v.u)) {
      byUrl.set(v.u, { key: k, entry: v, rawTitles: titles.slice() });
    } else {
      // Merge distinct titles from rare shadowed duplicate sync keys in memory so reads/exports never drop them.
      const existing = byUrl.get(v.u);
      const merged = entryTitles(existing.entry).slice();
      let added = false;
      for (const title of titles) {
        if (!merged.includes(title)) {
          merged.push(title);
          added = true;
        }
      }
      if (added) {
        const compact = allSame(merged) ? [merged[0]] : merged;
        existing.entry = makeEntryValue(v.u, compact, existing.entry.m === 1 || v.m === 1);
      }
    }
  }
  const legacy = isPlainObject(all[LEGACY_KEY]) ? all[LEGACY_KEY] : {};
  return { byUrl, usedKeys, allSyncEntries, legacy };
}

function findSlotForUrl(url, usedKeys, byUrl) {
  const existing = byUrl.get(url);
  if (existing) return { key: existing.key, entry: existing.entry };
  for (const slot of hashSlots(url)) {
    if (!usedKeys.has(slot)) return { key: slot, entry: null };
  }
  throw new Error(t('errNoFreeSlot'));
}

async function getLocalMap(key) {
  const data = await local.get(key);
  const raw = data[key];
  return isPlainObject(raw) ? { ...raw } : {};
}

function isSeparator(item) {
  if (!item || typeof item.url !== 'string') return false;
  return item.url === HOSTED_SEPARATOR_URLS.bar ||
    item.url === HOSTED_SEPARATOR_URLS.dot ||
    item.url === HOSTED_SEPARATOR_URLS.gap ||
    item.url === HOSTED_SEPARATOR_URLS.wide ||
    LEGACY_SEPARATOR_URL_RE.test(item.url);
}

function detectSeparatorType(item) {
  if (item.url === HOSTED_SEPARATOR_URLS.bar) return 'bar';
  if (item.url === HOSTED_SEPARATOR_URLS.dot) return 'dot';
  if (item.url === HOSTED_SEPARATOR_URLS.gap) return 'gap';
  if (item.url === HOSTED_SEPARATOR_URLS.wide) return 'wide';
  if (item.title === LEGACY_SEPARATOR_TITLES.bar || item.title === '│') return 'bar';
  if (typeof item.url === 'string' && /[?&]type=bar\b/.test(item.url)) return 'bar';
  return 'gap';
}

function isOutdatedSeparator(item) {
  if (!isSeparator(item)) return false;
  const type = detectSeparatorType(item);
  return item.url !== HOSTED_SEPARATOR_URLS[type] || item.title !== HOSTED_SEPARATOR_TITLES[type];
}

function isValidId(id) {
  return typeof id === 'string' && /^\d{1,12}$/.test(id);
}

function isHiddenCandidate(item) {
  return !!item && !!item.url && item.title === '' && !isSeparator(item);
}

function isHiddenFolderCandidate(item) {
  return !!item && !item.url && item.title === '';
}

function isAllowedBackupUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > MAX_BACKUP_URL_LEN) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    return ALLOWED_BACKUP_SCHEMES.has(parsed.protocol);
  } catch (_) {
    return false;
  }
}

// ---------- bookmarks bars lookup (Chrome 134+ account & local bars) ----------

async function getBars() {
  const tree = await bm.tree();
  const roots = (tree && tree[0] && tree[0].children) || [];
  const barNodes = roots.filter((node) => node.folderType === 'bookmarks-bar');
  if (barNodes.length > 0) {
    // Show Google account (syncing) bar first, then local-only bar(s).
    barNodes.sort((a, b) => Number(b.syncing === true) - Number(a.syncing === true));
    return barNodes.map((node) => ({
      id: node.id,
      title: node.title || t('defaultBarTitle'),
      syncing: node.syncing === true ? true : (node.syncing === false ? false : null)
    }));
  }
  // Fallback for older Chrome versions (< 134) without folderType.
  const legacy = roots.find((node) => node.id === '1') || roots[0];
  if (!legacy) throw new Error(t('errBarNotFound'));
  return [{
    id: legacy.id,
    title: legacy.title || t('defaultBarTitle'),
    syncing: null
  }];
}

async function loadBarsWithItems() {
  const bars = await getBars();
  const childrenLists = await Promise.all(bars.map((bar) => bm.children(bar.id)));
  const barsWithItems = bars.map((bar, i) => ({ ...bar, items: childrenLists[i] }));
  const flatItems = childrenLists.flat();
  return { bars: barsWithItems, flatItems };
}

// Only items that sit directly in one of the bookmarks bars may be touched (S5).
async function getBarBookmarkContext(id) {
  if (!isValidId(id)) throw new Error(t('errInvalidBookmarkId'));
  const { bars, flatItems } = await loadBarsWithItems();
  const item = flatItems.find((entry) => entry.id === id) || null;
  if (!item || !bars.some((bar) => bar.id === item.parentId)) {
    throw new Error(t('errBookmarkNotInBar'));
  }
  return { item, bars, flatItems };
}

// ---------- duplicate-URL title resolution ----------

function resolveHiddenMap(flatItems, byUrl, localTitles) {
  const resolved = new Map();
  const remainingByUrl = new Map();

  for (const item of flatItems) {
    if (!isHiddenCandidate(item)) continue;
    const rec = byUrl.get(item.url);
    if (rec && !remainingByUrl.has(item.url)) {
      remainingByUrl.set(item.url, entryTitles(rec.entry).slice());
    }
    const localRec = localTitles[item.id];
    if (isPlainObject(localRec) && localRec.u === item.url && typeof localRec.t === 'string' && localRec.t !== '') {
      resolved.set(item.id, { title: localRec.t, fromLegacy: !!(rec && rec.entry.m === 1) });
      const pool = remainingByUrl.get(item.url);
      if (pool) {
        const idx = pool.indexOf(localRec.t);
        if (idx >= 0) pool.splice(idx, 1);
      }
    }
  }

  for (const item of flatItems) {
    if (!isHiddenCandidate(item) || resolved.has(item.id)) continue;
    const rec = byUrl.get(item.url);
    if (!rec) continue;
    const pool = remainingByUrl.get(item.url) || [];
    const fallback = entryTitles(rec.entry)[0];
    const title = pool.length > 0 ? pool.shift() : fallback;
    if (typeof title === 'string' && title !== '') {
      resolved.set(item.id, { title, fromLegacy: rec.entry.m === 1 });
    }
  }

  return resolved;
}

function findOrphanSyncEntries(flatItems, allSyncEntries, byUrl) {
  const hiddenUrls = new Set();
  for (const item of flatItems) {
    if (isHiddenCandidate(item)) hiddenUrls.add(item.url);
  }
  return allSyncEntries
    .filter(({ key, entry }) => {
      const titles = entryTitles(entry);
      if (!isPlainObject(entry) || typeof entry.u !== 'string' || titles.length === 0) return true;
      if (!hiddenUrls.has(entry.u)) return true;
      // Flag shadowed duplicate sync keys only when every title is already stored in the primary key itself.
      const canonical = byUrl.get(entry.u);
      if (canonical && canonical.key !== key) {
        const primaryTitles = new Set(canonical.rawTitles || entryTitles(canonical.entry));
        if (titles.every((title) => primaryTitles.has(title))) return true;
      }
      return false;
    })
    .map(({ key, entry }) => ({
      key,
      url: isPlainObject(entry) && typeof entry.u === 'string' ? entry.u : '',
      titles: entryTitles(entry)
    }));
}

function findOrphanLocalTitleIds(flatItems, localTitles) {
  const hiddenById = new Map();
  for (const item of flatItems) {
    if (isHiddenCandidate(item)) hiddenById.set(item.id, item);
  }
  return Object.keys(localTitles).filter((id) => {
    const rec = localTitles[id];
    const item = hiddenById.get(id);
    // Keep localTitles whenever the hidden bookmark still exists on this device (protects local-bar items
    // if another device deleted the shared sync entry during orphan cleanup).
    return !item || !isPlainObject(rec) || rec.u !== item.url || typeof rec.t !== 'string' || rec.t === '';
  });
}

async function pruneStaleLocalTitles(flatItems, localTitles) {
  const staleIds = findOrphanLocalTitleIds(flatItems, localTitles);
  if (staleIds.length === 0) return 0;
  for (const id of staleIds) delete localTitles[id];
  await local.set({ [LOCAL_TITLES_KEY]: localTitles }).catch(() => {});
  return staleIds.length;
}

// Re-seeds chrome.storage.sync if another device removed a sync entry for a bookmark still hidden here.
async function healSyncFromLocalTitles(flatItems, byUrl, usedKeys, localTitles) {
  const missingByUrl = new Map();
  for (const item of flatItems) {
    if (!isHiddenCandidate(item) || byUrl.has(item.url)) continue;
    const rec = localTitles[item.id];
    if (!isPlainObject(rec) || rec.u !== item.url || typeof rec.t !== 'string' || rec.t === '') continue;
    if (!missingByUrl.has(item.url)) missingByUrl.set(item.url, []);
    missingByUrl.get(item.url).push(rec.t);
  }
  if (missingByUrl.size === 0) return;
  const toWrite = {};
  for (const [url, titles] of missingByUrl.entries()) {
    try {
      const { key } = findSlotForUrl(url, usedKeys, byUrl);
      const compact = allSame(titles) ? [titles[0]] : titles;
      const value = makeEntryValue(url, compact, false);
      if (entryByteSize(key, value) > SYNC_MAX_ITEM_BYTES) continue;
      toWrite[key] = value;
      usedKeys.add(key);
      byUrl.set(url, { key, entry: value, rawTitles: compact.slice() });
    } catch (_) {}
  }
  if (Object.keys(toWrite).length > 0) {
    await sync.set(toWrite).catch(() => {});
  }
}

function findOrphanFolderIds(flatItems, localFolders) {
  const hiddenFolderIds = new Set();
  for (const item of flatItems) {
    if (isHiddenFolderCandidate(item)) hiddenFolderIds.add(item.id);
  }
  return Object.keys(localFolders).filter((id) => !hiddenFolderIds.has(id));
}

// ---------- migration from v1.0.6 (keyed by ID) ----------

async function migrateBarItems(flatItems, byUrl, usedKeys, legacy) {
  if (!isPlainObject(legacy)) return;
  const toWrite = {};
  const staged = [];
  for (const item of flatItems) {
    if (!isHiddenCandidate(item)) continue;
    if (byUrl.has(item.url)) continue;
    const legacyTitle = legacy[item.id];
    if (typeof legacyTitle !== 'string' || legacyTitle === '') continue;
    try {
      const { key, entry } = findSlotForUrl(item.url, usedKeys, byUrl);
      if (entry) continue;
      const migrated = makeEntryValue(item.url, [legacyTitle], true);
      if (entryByteSize(key, migrated) > SYNC_MAX_ITEM_BYTES) continue;
      toWrite[key] = migrated;
      usedKeys.add(key);
      byUrl.set(item.url, { key, entry: migrated, rawTitles: [legacyTitle] });
      staged.push({ key, url: item.url });
    } catch (_) {}
  }
  if (staged.length > 0) {
    try {
      await sync.set(toWrite);
    } catch (_) {
      for (const s of staged) {
        usedKeys.delete(s.key);
        byUrl.delete(s.url);
      }
    }
  }
}

function ensureMigrated() {
  return serialized(async () => {
    const [{ flatItems }, all] = await Promise.all([loadBarsWithItems(), sync.get(null)]);
    const { byUrl, usedKeys, legacy } = parseSyncMap(all);
    await migrateBarItems(flatItems, byUrl, usedKeys, legacy);
  });
}

async function getSettings() {
  const data = await sync.get(SETTINGS_KEY);
  const raw = data[SETTINGS_KEY];
  if (!isPlainObject(raw)) return { ...DEFAULT_SETTINGS };
  return { shortcutsEnabled: raw.shortcutsEnabled === true };
}

let cachedShortcutsEnabled = null;
function refreshSettingsCache() {
  getSettings()
    .then((s) => { cachedShortcutsEnabled = s.shortcutsEnabled; })
    .catch(() => { if (cachedShortcutsEnabled === null) cachedShortcutsEnabled = false; });
}

// Keep in-memory mirror synced so open-side-panel command can check it without awaiting (preserving user gesture).
if (chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && changes[SETTINGS_KEY]) {
      const next = changes[SETTINGS_KEY].newValue;
      cachedShortcutsEnabled = !!(next && next.shortcutsEnabled === true);
    }
  });
}
refreshSettingsCache();

// ---------- separator favicon cache ----------

const warmingTypes = new Set();

async function warmSeparatorFavicon(type) {
  const flagKey = SEP_CACHED_KEYS[type];
  if (!flagKey || warmingTypes.has(type)) return;
  const data = await local.get(flagKey);
  if (data[flagKey] || warmingTypes.has(type)) return;
  warmingTypes.add(type);
  try {
    const tab = await call(chrome.tabs.create.bind(chrome.tabs), {
      url: HOSTED_SEPARATOR_URLS[type],
      active: false
    });
    if (tab && typeof tab.id === 'number' && chrome.tabs && chrome.tabs.onUpdated && chrome.tabs.remove) {
      let closed = false;
      let loaded = false;
      const cleanup = () => {
        if (closed) return;
        closed = true;
        warmingTypes.delete(type);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        clearTimeout(fallbackTimer);
        clearTimeout(closeTimer);
        chrome.tabs.remove(tab.id, () => { void chrome.runtime.lastError; });
      };
      let closeTimer = null;
      const onUpdated = (tabId, changeInfo) => {
        if (tabId === tab.id && changeInfo.status === 'complete' && !loaded) {
          loaded = true;
          local.set({ [flagKey]: true }).catch(() => {});
          closeTimer = setTimeout(cleanup, 700);
        }
      };
      chrome.tabs.onUpdated.addListener(onUpdated);
      const fallbackTimer = setTimeout(cleanup, 6000);
    } else {
      await local.set({ [flagKey]: true });
      warmingTypes.delete(type);
    }
  } catch (_) {
    warmingTypes.delete(type);
    // Non-fatal: separator still works; Chrome caches its favicon once visited.
  }
}

// ---------- core single-item helpers (called inside serialized blocks) ----------

async function hideFolderUnsafe(item, localFolders) {
  if (item.title === '') throw new Error(t('errNoNameToHide'));
  const prev = Object.prototype.hasOwnProperty.call(localFolders, item.id) ? localFolders[item.id] : undefined;
  localFolders[item.id] = item.title;
  await local.set({ [LOCAL_FOLDERS_KEY]: localFolders });
  try {
    await bm.update(item.id, { title: '' });
  } catch (err) {
    if (prev !== undefined) localFolders[item.id] = prev;
    else delete localFolders[item.id];
    await local.set({ [LOCAL_FOLDERS_KEY]: localFolders }).catch(() => {});
    throw err;
  }
  item.title = '';
}

async function showFolderUnsafe(item, localFolders) {
  if (item.title !== '') throw new Error(t('errAlreadyHasName'));
  const saved = localFolders[item.id];
  if (typeof saved !== 'string' || saved === '') throw new Error(t('errNoSavedName'));
  await bm.update(item.id, { title: saved });
  item.title = saved;
  delete localFolders[item.id];
  await local.set({ [LOCAL_FOLDERS_KEY]: localFolders });
}

async function hideOneUnsafe(item, flatItems, byUrl, usedKeys, localTitles, localFolders) {
  if (!item.url) return hideFolderUnsafe(item, localFolders);
  if (isSeparator(item)) throw new Error(t('errSeparatorNoText'));
  if (item.title === '') throw new Error(t('errNoNameToHide'));

  const hiddenMap = resolveHiddenMap(flatItems, byUrl, localTitles);
  const { key: slotKey, entry: prevSync } = findSlotForUrl(item.url, usedKeys, byUrl);

  const orderedTitles = [];
  for (const candidate of flatItems) {
    if (candidate.id === item.id) {
      orderedTitles.push(item.title);
    } else if (isHiddenCandidate(candidate) && candidate.url === item.url) {
      const info = hiddenMap.get(candidate.id);
      if (info && info.title) orderedTitles.push(info.title);
    }
  }
  const nextTitles = allSame(orderedTitles) ? [orderedTitles[0]] : orderedTitles;
  const nextSyncEntry = makeEntryValue(item.url, nextTitles, prevSync && prevSync.m === 1);
  const prevLocal = Object.prototype.hasOwnProperty.call(localTitles, item.id) ? localTitles[item.id] : undefined;

  await sync.set({ [slotKey]: nextSyncEntry });
  try {
    const check = await sync.get(slotKey);
    if (!check[slotKey] || check[slotKey].u !== item.url || !entryTitles(check[slotKey]).includes(item.title)) {
      throw new Error(t('errSaveFailed'));
    }
    localTitles[item.id] = { u: item.url, t: item.title };
    await local.set({ [LOCAL_TITLES_KEY]: localTitles });
    await bm.update(item.id, { title: '' });
  } catch (err) {
    if (prevSync) await sync.set({ [slotKey]: prevSync }).catch(() => {});
    else await sync.remove(slotKey).catch(() => {});
    if (prevLocal !== undefined) localTitles[item.id] = prevLocal;
    else delete localTitles[item.id];
    await local.set({ [LOCAL_TITLES_KEY]: localTitles }).catch(() => {});
    throw err;
  }

  item.title = '';
  usedKeys.add(slotKey);
  byUrl.set(item.url, { key: slotKey, entry: nextSyncEntry, rawTitles: nextTitles.slice() });
}

async function showOneUnsafe(item, flatItems, byUrl, localTitles, localFolders) {
  if (!item.url) return showFolderUnsafe(item, localFolders);
  if (item.title !== '') throw new Error(t('errAlreadyHasName'));

  const rec = byUrl.get(item.url);
  const hiddenMap = resolveHiddenMap(flatItems, byUrl, localTitles);
  const info = hiddenMap.get(item.id);
  if (!info || !info.title) throw new Error(t('errNoSavedName'));

  await bm.update(item.id, { title: info.title });
  item.title = info.title;

  if (Object.prototype.hasOwnProperty.call(localTitles, item.id)) {
    delete localTitles[item.id];
    await local.set({ [LOCAL_TITLES_KEY]: localTitles });
  }

  if (rec) {
    const remainingItems = flatItems.filter((other) =>
      other.id !== item.id && isHiddenCandidate(other) && other.url === item.url
    );
    if (remainingItems.length === 0) {
      await sync.remove(rec.key);
      byUrl.delete(item.url);
    } else {
      const remainingTitles = remainingItems
        .map((other) => {
          const otherInfo = hiddenMap.get(other.id);
          return otherInfo && otherInfo.title ? otherInfo.title : null;
        })
        .filter(Boolean);
      if (remainingTitles.length > 0) {
        const compactTitles = allSame(remainingTitles) ? [remainingTitles[0]] : remainingTitles;
        const updatedEntry = makeEntryValue(item.url, compactTitles, rec.entry.m === 1);
        await sync.set({ [rec.key]: updatedEntry });
        byUrl.set(item.url, { key: rec.key, entry: updatedEntry, rawTitles: compactTitles.slice() });
      }
    }
  }
}

// ---------- actions ----------

async function listBar() {
  return serialized(async () => {
    const [{ bars, flatItems }, all, localTitles, localFolders, bytesUsed, settings] = await Promise.all([
      loadBarsWithItems(),
      sync.get(null),
      getLocalMap(LOCAL_TITLES_KEY),
      getLocalMap(LOCAL_FOLDERS_KEY),
      sync.bytesInUse(null).catch(() => 0),
      getSettings()
    ]);
    cachedShortcutsEnabled = settings.shortcutsEnabled;
    const { byUrl, usedKeys, allSyncEntries, legacy } = parseSyncMap(all);
    const keysBefore = usedKeys.size;
    await migrateBarItems(flatItems, byUrl, usedKeys, legacy);
    await pruneStaleLocalTitles(flatItems, localTitles);
    await healSyncFromLocalTitles(flatItems, byUrl, usedKeys, localTitles);
    const hiddenMap = resolveHiddenMap(flatItems, byUrl, localTitles);
    const syncOrphans = findOrphanSyncEntries(flatItems, allSyncEntries, byUrl);
    const folderOrphans = findOrphanFolderIds(flatItems, localFolders);
    const itemsUsed = Object.keys(all).length + (usedKeys.size - keysBefore);

    const urlCounts = new Map();
    for (const item of flatItems) {
      if (item.url && !isSeparator(item)) {
        urlCounts.set(item.url, (urlCounts.get(item.url) || 0) + 1);
      }
    }

    return {
      bars: bars.map((bar) => ({
        id: bar.id,
        title: bar.title,
        syncing: bar.syncing,
        items: bar.items.map((item) => {
          const isFolder = !item.url;
          const sep = isSeparator(item);
          let hidden = false;
          let originalTitle = item.title;
          let fromLegacy = false;
          if (isFolder && item.title === '') {
            const savedFolder = localFolders[item.id];
            if (typeof savedFolder === 'string' && savedFolder !== '') {
              hidden = true;
              originalTitle = savedFolder;
            }
          } else if (!isFolder && !sep && item.title === '') {
            const hiddenInfo = hiddenMap.get(item.id);
            if (hiddenInfo) {
              hidden = true;
              originalTitle = hiddenInfo.title;
              fromLegacy = hiddenInfo.fromLegacy;
            }
          }
          return {
            id: item.id,
            index: item.index,
            title: item.title,
            url: item.url || null,
            isFolder,
            isSeparator: sep,
            separatorType: sep ? detectSeparatorType(item) : null,
            isOutdated: sep && isOutdatedSeparator(item),
            isHidden: hidden,
            isMissingName: !sep && item.title === '' && !hidden,
            originalTitle,
            fromLegacy,
            duplicateCount: (!isFolder && !sep && item.url) ? (urlCounts.get(item.url) || 1) : 1
          };
        })
      })),
      storage: {
        bytesUsed,
        bytesQuota: SYNC_QUOTA_BYTES,
        itemsUsed,
        itemsQuota: SYNC_MAX_ITEMS,
        orphanCount: syncOrphans.length + folderOrphans.length
      },
      settings
    };
  });
}

function hideText(id) {
  return serialized(async () => {
    const [{ item, flatItems }, all, localTitles, localFolders] = await Promise.all([
      getBarBookmarkContext(id),
      sync.get(null),
      getLocalMap(LOCAL_TITLES_KEY),
      getLocalMap(LOCAL_FOLDERS_KEY)
    ]);
    const { byUrl, usedKeys, legacy } = parseSyncMap(all);
    await migrateBarItems(flatItems, byUrl, usedKeys, legacy);
    await healSyncFromLocalTitles(flatItems, byUrl, usedKeys, localTitles);
    await hideOneUnsafe(item, flatItems, byUrl, usedKeys, localTitles, localFolders);
  });
}

function showText(id) {
  return serialized(async () => {
    const [{ item, flatItems }, all, localTitles, localFolders] = await Promise.all([
      getBarBookmarkContext(id),
      sync.get(null),
      getLocalMap(LOCAL_TITLES_KEY),
      getLocalMap(LOCAL_FOLDERS_KEY)
    ]);
    const { byUrl, usedKeys, legacy } = parseSyncMap(all);
    await migrateBarItems(flatItems, byUrl, usedKeys, legacy);
    await healSyncFromLocalTitles(flatItems, byUrl, usedKeys, localTitles);
    await showOneUnsafe(item, flatItems, byUrl, localTitles, localFolders);
  });
}

function hideAllText() {
  return serialized(async () => {
    const [{ flatItems }, all, localTitles] = await Promise.all([
      loadBarsWithItems(),
      sync.get(null),
      getLocalMap(LOCAL_TITLES_KEY)
    ]);
    const { byUrl, usedKeys, legacy } = parseSyncMap(all);
    await migrateBarItems(flatItems, byUrl, usedKeys, legacy);
    await healSyncFromLocalTitles(flatItems, byUrl, usedKeys, localTitles);
    const hiddenMap = resolveHiddenMap(flatItems, byUrl, localTitles);

    // Intentionally leaves folders untouched during bulk hide.
    const targets = flatItems.filter((item) => item.url && !isSeparator(item) && item.title !== '');
    if (targets.length === 0) return { hidden: 0, failed: 0, hiddenIds: [] };

    const targetIds = new Set(targets.map((item) => item.id));
    const targetUrls = new Set(targets.map((item) => item.url));
    const syncBatch = {};
    const prevSyncByUrl = new Map();
    const slotByUrl = new Map();
    const skippedUrls = new Set();

    for (const url of targetUrls) {
      try {
        const { key: slotKey, entry: prevSync } = findSlotForUrl(url, usedKeys, byUrl);
        const orderedTitles = [];
        for (const candidate of flatItems) {
          if (targetIds.has(candidate.id) && candidate.url === url) {
            orderedTitles.push(candidate.title);
          } else if (isHiddenCandidate(candidate) && candidate.url === url) {
            const info = hiddenMap.get(candidate.id);
            if (info && info.title) orderedTitles.push(info.title);
          }
        }
        const compact = allSame(orderedTitles) ? [orderedTitles[0]] : orderedTitles;
        const nextEntry = makeEntryValue(url, compact, !!(prevSync && prevSync.m === 1));
        if (entryByteSize(slotKey, nextEntry) > SYNC_MAX_ITEM_BYTES) {
          skippedUrls.add(url);
          continue;
        }
        prevSyncByUrl.set(url, { key: slotKey, entry: prevSync });
        slotByUrl.set(url, slotKey);
        syncBatch[slotKey] = nextEntry;
        usedKeys.add(slotKey);
      } catch (_) {
        skippedUrls.add(url);
      }
    }

    const batchTargets = targets.filter((item) => !skippedUrls.has(item.url));
    let failed = targets.length - batchTargets.length;
    if (batchTargets.length === 0) return { hidden: 0, failed, hiddenIds: [] };

    // Persist all backups in ONE sync.set + ONE local.set before clearing any bookmark titles
    // (avoids Chrome's 120 writes/min storage.sync rate limit on large bars).
    let batchSaved = false;
    const prevLocalById = new Map();
    try {
      const slotKeys = Object.keys(syncBatch);
      await sync.set(syncBatch);
      const verify = await sync.get(slotKeys);
      for (const [url, slotKey] of slotByUrl.entries()) {
        if (!verify[slotKey] || verify[slotKey].u !== url) throw new Error(t('errSaveFailed'));
      }
      for (const item of batchTargets) {
        prevLocalById.set(
          item.id,
          Object.prototype.hasOwnProperty.call(localTitles, item.id) ? localTitles[item.id] : undefined
        );
        localTitles[item.id] = { u: item.url, t: item.title };
      }
      await local.set({ [LOCAL_TITLES_KEY]: localTitles });
      for (const [url, slotKey] of slotByUrl.entries()) {
        byUrl.set(url, { key: slotKey, entry: syncBatch[slotKey], rawTitles: entryTitles(syncBatch[slotKey]) });
      }
      batchSaved = true;
    } catch (_) {
      // Roll back batch attempt and fall back to per-item hiding so partial progress up to quota still works.
      const toRestore = {};
      const toRemove = [];
      for (const { key, entry } of prevSyncByUrl.values()) {
        if (entry) toRestore[key] = entry;
        else {
          toRemove.push(key);
          usedKeys.delete(key);
        }
      }
      if (Object.keys(toRestore).length > 0) await sync.set(toRestore).catch(() => {});
      if (toRemove.length > 0) await sync.remove(toRemove).catch(() => {});
      for (const [id, prev] of prevLocalById.entries()) {
        if (prev !== undefined) localTitles[id] = prev;
        else delete localTitles[id];
      }
      if (prevLocalById.size > 0) await local.set({ [LOCAL_TITLES_KEY]: localTitles }).catch(() => {});
    }

    let hidden = 0;
    const hiddenIds = [];

    if (!batchSaved) {
      const localFolders = await getLocalMap(LOCAL_FOLDERS_KEY);
      for (const item of batchTargets) {
        try {
          await hideOneUnsafe(item, flatItems, byUrl, usedKeys, localTitles, localFolders);
          hiddenIds.push(item.id);
          hidden++;
        } catch (_) {
          failed++;
        }
      }
      return { hidden, failed, hiddenIds };
    }

    const failedUrls = new Set();
    let localDirty = false;
    for (const item of batchTargets) {
      try {
        await bm.update(item.id, { title: '' });
        item.title = '';
        hiddenIds.push(item.id);
        hidden++;
      } catch (_) {
        failed++;
        failedUrls.add(item.url);
        const prev = prevLocalById.get(item.id);
        if (prev !== undefined) localTitles[item.id] = prev;
        else delete localTitles[item.id];
        localDirty = true;
      }
    }

    if (localDirty) {
      await local.set({ [LOCAL_TITLES_KEY]: localTitles }).catch(() => {});
    }
    if (failedUrls.size > 0) {
      const fixSet = {};
      const fixRemove = [];
      const currentHiddenMap = resolveHiddenMap(flatItems, byUrl, localTitles);
      for (const url of failedUrls) {
        const slotKey = slotByUrl.get(url);
        const prev = prevSyncByUrl.get(url);
        const remaining = flatItems.filter((c) => isHiddenCandidate(c) && c.url === url);
        if (remaining.length === 0) {
          fixRemove.push(slotKey);
          byUrl.delete(url);
        } else {
          const titles = remaining
            .map((c) => (currentHiddenMap.get(c.id) || {}).title)
            .filter(Boolean);
          if (titles.length > 0) {
            const compact = allSame(titles) ? [titles[0]] : titles;
            fixSet[slotKey] = makeEntryValue(url, compact, !!(prev && prev.entry && prev.entry.m === 1));
          }
        }
      }
      if (Object.keys(fixSet).length > 0) await sync.set(fixSet).catch(() => {});
      if (fixRemove.length > 0) await sync.remove(fixRemove).catch(() => {});
    }

    return { hidden, failed, hiddenIds };
  });
}

async function restoreBatchUnsafe(shouldRestore, flatItems, byUrl, localTitles, localFolders) {
  const hiddenMap = resolveHiddenMap(flatItems, byUrl, localTitles);
  let restored = 0;
  let failed = 0;
  let localTitlesChanged = false;
  let localFoldersChanged = false;
  const affectedUrls = new Set();

  for (const item of flatItems) {
    if (!shouldRestore(item, hiddenMap)) continue;
    if (!item.url) {
      if (item.title !== '') {
        failed++;
        continue;
      }
      const saved = localFolders[item.id];
      if (typeof saved !== 'string' || saved === '') {
        failed++;
        continue;
      }
      try {
        await bm.update(item.id, { title: saved });
        item.title = saved;
        delete localFolders[item.id];
        localFoldersChanged = true;
        restored++;
      } catch (_) {
        failed++;
      }
    } else {
      if (item.title !== '') {
        failed++;
        continue;
      }
      const info = hiddenMap.get(item.id);
      if (!info || !info.title) {
        failed++;
        continue;
      }
      try {
        await bm.update(item.id, { title: info.title });
        item.title = info.title;
        affectedUrls.add(item.url);
        if (Object.prototype.hasOwnProperty.call(localTitles, item.id)) {
          delete localTitles[item.id];
          localTitlesChanged = true;
        }
        restored++;
      } catch (_) {
        failed++;
      }
    }
  }

  if (localFoldersChanged) {
    await local.set({ [LOCAL_FOLDERS_KEY]: localFolders }).catch(() => {});
  }
  if (localTitlesChanged) {
    await local.set({ [LOCAL_TITLES_KEY]: localTitles }).catch(() => {});
  }
  if (affectedUrls.size > 0) {
    const keysToRemove = [];
    const keysToUpdate = {};
    for (const url of affectedUrls) {
      const rec = byUrl.get(url);
      if (!rec) continue;
      const remainingItems = flatItems.filter((other) => isHiddenCandidate(other) && other.url === url);
      if (remainingItems.length === 0) {
        keysToRemove.push(rec.key);
        byUrl.delete(url);
      } else {
        const remainingTitles = remainingItems
          .map((other) => {
            const otherInfo = hiddenMap.get(other.id);
            return otherInfo && otherInfo.title ? otherInfo.title : null;
          })
          .filter(Boolean);
        if (remainingTitles.length > 0) {
          const compactTitles = allSame(remainingTitles) ? [remainingTitles[0]] : remainingTitles;
          const updatedEntry = makeEntryValue(url, compactTitles, rec.entry.m === 1);
          keysToUpdate[rec.key] = updatedEntry;
          byUrl.set(url, { key: rec.key, entry: updatedEntry, rawTitles: compactTitles.slice() });
        }
      }
    }
    if (keysToRemove.length > 0) await sync.remove(keysToRemove).catch(() => {});
    if (Object.keys(keysToUpdate).length > 0) await sync.set(keysToUpdate).catch(() => {});
  }

  return { restored, failed };
}

function showManyText(ids) {
  return serialized(async () => {
    if (!Array.isArray(ids)) throw new Error(t('errInvalidBookmarkId'));
    const validIds = new Set(ids.filter(isValidId));
    const [{ flatItems }, all, localTitles, localFolders] = await Promise.all([
      loadBarsWithItems(),
      sync.get(null),
      getLocalMap(LOCAL_TITLES_KEY),
      getLocalMap(LOCAL_FOLDERS_KEY)
    ]);
    const { byUrl, usedKeys, legacy } = parseSyncMap(all);
    await migrateBarItems(flatItems, byUrl, usedKeys, legacy);
    await healSyncFromLocalTitles(flatItems, byUrl, usedKeys, localTitles);
    return restoreBatchUnsafe((item) => validIds.has(item.id), flatItems, byUrl, localTitles, localFolders);
  });
}

function showAllText() {
  return serialized(async () => {
    const [{ flatItems }, all, localTitles, localFolders] = await Promise.all([
      loadBarsWithItems(),
      sync.get(null),
      getLocalMap(LOCAL_TITLES_KEY),
      getLocalMap(LOCAL_FOLDERS_KEY)
    ]);
    const { byUrl, usedKeys, legacy } = parseSyncMap(all);
    await migrateBarItems(flatItems, byUrl, usedKeys, legacy);
    await healSyncFromLocalTitles(flatItems, byUrl, usedKeys, localTitles);
    return restoreBatchUnsafe(
      (item, hiddenMap) => {
        const canRestoreFolder = isHiddenFolderCandidate(item) &&
          typeof localFolders[item.id] === 'string' && localFolders[item.id] !== '';
        const canRestoreBm = isHiddenCandidate(item) && hiddenMap.has(item.id);
        return canRestoreFolder || canRestoreBm;
      },
      flatItems,
      byUrl,
      localTitles,
      localFolders
    );
  });
}

async function createSeparatorUnsafe(type, requestedBarId, requestedIndex) {
  if (!Object.prototype.hasOwnProperty.call(HOSTED_SEPARATOR_URLS, type)) throw new Error(t('errUnknownSeparator'));
  const { bars } = await loadBarsWithItems();
  let targetBar = null;
  if (requestedBarId !== undefined && requestedBarId !== null) {
    if (!isValidId(requestedBarId)) throw new Error(t('errInvalidBarId'));
    targetBar = bars.find((bar) => bar.id === requestedBarId) || null;
    if (!targetBar) throw new Error(t('errBarNotFound'));
  } else {
    targetBar = bars.find((bar) => bar.items.length > 0) || bars[0];
  }
  const index = requestedIndex === null ? targetBar.items.length : requestedIndex;
  if (!Number.isInteger(index) || index < 0 || index > targetBar.items.length) {
    throw new Error(t('errInvalidPosition'));
  }
  await bm.create({
    parentId: targetBar.id,
    index,
    title: HOSTED_SEPARATOR_TITLES[type],
    url: HOSTED_SEPARATOR_URLS[type]
  });
  await warmSeparatorFavicon(type);
}

function addSeparator(afterIndex, type, requestedBarId) {
  return serialized(() => createSeparatorUnsafe(type, requestedBarId, afterIndex));
}

function addSeparatorAtEnd(type) {
  return serialized(() => createSeparatorUnsafe(type, null, null));
}

function removeSeparator(id) {
  return serialized(async () => {
    const { item } = await getBarBookmarkContext(id);
    if (!isSeparator(item)) throw new Error(t('errOnlySeparatorsRemoved'));
    await bm.remove(item.id);
  });
}

function moveBookmark(id, targetIndex) {
  return serialized(async () => {
    const { item, bars } = await getBarBookmarkContext(id);
    const bar = bars.find((b) => b.id === item.parentId);
    if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex > bar.items.length) {
      throw new Error(t('errInvalidPosition'));
    }
    const oldIndex = bar.items.findIndex((entry) => entry.id === item.id);
    if (targetIndex === oldIndex || targetIndex === oldIndex + 1) return { moved: false };
    await bm.move(item.id, { parentId: item.parentId, index: targetIndex });
    return { moved: true };
  });
}

function repairSeparators() {
  return serialized(async () => {
    const { flatItems } = await loadBarsWithItems();
    let repaired = 0;
    const repairedTypes = new Set();
    for (const item of flatItems) {
      if (isOutdatedSeparator(item)) {
        const type = detectSeparatorType(item);
        const expectedTitle = HOSTED_SEPARATOR_TITLES[type];
        const changes = { url: HOSTED_SEPARATOR_URLS[type] };
        if (item.title !== expectedTitle) changes.title = expectedTitle;
        await bm.update(item.id, changes);
        repairedTypes.add(type);
        repaired++;
      }
    }
    for (const type of repairedTypes) {
      await warmSeparatorFavicon(type);
    }
    return { repaired };
  });
}

function setTitle(id, title) {
  return serialized(async () => {
    if (typeof title !== 'string') throw new Error(t('errInvalidName'));
    const cleaned = title.trim();
    if (cleaned === '' || cleaned.length > MAX_BACKUP_TITLE_LEN) throw new Error(t('errInvalidName'));
    const [{ item, flatItems }, all, localTitles, localFolders] = await Promise.all([
      getBarBookmarkContext(id),
      sync.get(null),
      getLocalMap(LOCAL_TITLES_KEY),
      getLocalMap(LOCAL_FOLDERS_KEY)
    ]);
    if (isSeparator(item)) throw new Error(t('errCannotRenameSeparator'));

    const { byUrl, usedKeys, legacy } = parseSyncMap(all);
    if (item.title === '' && item.url) {
      await migrateBarItems(flatItems, byUrl, usedKeys, legacy);
      await healSyncFromLocalTitles(flatItems, byUrl, usedKeys, localTitles);
    }
    const hiddenMap = (item.title === '' && item.url) ? resolveHiddenMap(flatItems, byUrl, localTitles) : null;

    // Hidden folder: keep it icon-only on the bar and update its locally backed-up folder name.
    if (!item.url && item.title === '' && typeof localFolders[item.id] === 'string' && localFolders[item.id] !== '') {
      localFolders[item.id] = cleaned;
      await local.set({ [LOCAL_FOLDERS_KEY]: localFolders });
      return;
    }

    // Hidden bookmark: keep it icon-only on the bar and update its backed-up title in sync + local storage.
    if (item.url && item.title === '' && hiddenMap && hiddenMap.has(item.id)) {
      const { key: slotKey, entry: prevSync } = findSlotForUrl(item.url, usedKeys, byUrl);
      const orderedTitles = [];
      for (const candidate of flatItems) {
        if (!isHiddenCandidate(candidate) || candidate.url !== item.url) continue;
        if (candidate.id === item.id) {
          orderedTitles.push(cleaned);
        } else {
          const info = hiddenMap.get(candidate.id);
          if (info && info.title) orderedTitles.push(info.title);
        }
      }
      const compactTitles = allSame(orderedTitles) ? [orderedTitles[0]] : orderedTitles;
      // Clear legacy verification flag when this was the sole item and the user explicitly saved a name.
      const keepLegacyFlag = !!(prevSync && prevSync.m === 1 && orderedTitles.length > 1);
      const nextSyncEntry = makeEntryValue(item.url, compactTitles, keepLegacyFlag);
      await sync.set({ [slotKey]: nextSyncEntry });
      localTitles[item.id] = { u: item.url, t: cleaned };
      await local.set({ [LOCAL_TITLES_KEY]: localTitles });
      usedKeys.add(slotKey);
      byUrl.set(item.url, { key: slotKey, entry: nextSyncEntry, rawTitles: compactTitles.slice() });
      return;
    }

    // Visible item or missing-name item: update Chrome's bookmark/folder title directly.
    await bm.update(item.id, { title: cleaned });
    item.title = cleaned;

    if (item.url && Object.prototype.hasOwnProperty.call(localTitles, item.id)) {
      delete localTitles[item.id];
      await local.set({ [LOCAL_TITLES_KEY]: localTitles });
    } else if (!item.url && Object.prototype.hasOwnProperty.call(localFolders, item.id)) {
      delete localFolders[item.id];
      await local.set({ [LOCAL_FOLDERS_KEY]: localFolders });
    }
  });
}

function cleanupOrphans() {
  return serialized(async () => {
    const [{ flatItems }, all, localTitles, localFolders] = await Promise.all([
      loadBarsWithItems(),
      sync.get(null),
      getLocalMap(LOCAL_TITLES_KEY),
      getLocalMap(LOCAL_FOLDERS_KEY)
    ]);
    const { byUrl, usedKeys, allSyncEntries } = parseSyncMap(all);
    await healSyncFromLocalTitles(flatItems, byUrl, usedKeys, localTitles);
    const syncOrphans = findOrphanSyncEntries(flatItems, allSyncEntries, byUrl);
    const folderOrphans = findOrphanFolderIds(flatItems, localFolders);
    if (syncOrphans.length > 0) {
      await sync.remove(syncOrphans.map((o) => o.key));
    }
    if (folderOrphans.length > 0) {
      for (const id of folderOrphans) delete localFolders[id];
      await local.set({ [LOCAL_FOLDERS_KEY]: localFolders });
    }
    const localRemoved = await pruneStaleLocalTitles(flatItems, localTitles);
    const visibleRemoved = syncOrphans.length + folderOrphans.length;
    return { removed: visibleRemoved > 0 ? visibleRemoved : localRemoved };
  });
}

function exportBackup() {
  return serialized(async () => {
    const [{ flatItems }, all, localTitles, localFolders] = await Promise.all([
      loadBarsWithItems(),
      sync.get(null),
      getLocalMap(LOCAL_TITLES_KEY),
      getLocalMap(LOCAL_FOLDERS_KEY)
    ]);
    const { byUrl, usedKeys, legacy } = parseSyncMap(all);
    await migrateBarItems(flatItems, byUrl, usedKeys, legacy);
    await healSyncFromLocalTitles(flatItems, byUrl, usedKeys, localTitles);
    // Include any active localTitles whose URL still isn't in byUrl (e.g. if sync quota prevented healing).
    const extraByUrl = new Map();
    for (const item of flatItems) {
      if (!isHiddenCandidate(item) || byUrl.has(item.url)) continue;
      const rec = localTitles[item.id];
      if (!isPlainObject(rec) || rec.u !== item.url || typeof rec.t !== 'string' || rec.t === '') continue;
      if (!extraByUrl.has(item.url)) extraByUrl.set(item.url, []);
      extraByUrl.get(item.url).push(rec.t);
    }
    const entries = [
      ...[...byUrl.values()].map(({ entry }) => ({
        url: entry.u,
        titles: entryTitles(entry)
      })),
      ...[...extraByUrl.entries()].map(([url, titles]) => ({
        url,
        titles: allSame(titles) ? [titles[0]] : titles
      }))
    ];
    const folders = Object.entries(localFolders)
      .filter(([id, title]) => isValidId(id) && typeof title === 'string' && title !== '')
      .map(([id, title]) => ({ id, title }));
    return {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      entries,
      folders
    };
  });
}

function importBackup(payload) {
  return serialized(async () => {
    if (!isPlainObject(payload) || payload.format !== BACKUP_FORMAT) {
      throw new Error(t('errInvalidBackup'));
    }
    if (!Array.isArray(payload.entries) || payload.entries.length > SYNC_MAX_ITEMS) {
      throw new Error(t('errInvalidBackupEntries'));
    }
    const [all, localFolders, initialBytes] = await Promise.all([
      sync.get(null),
      getLocalMap(LOCAL_FOLDERS_KEY),
      sync.bytesInUse(null).catch(() => 0)
    ]);
    const { byUrl, usedKeys } = parseSyncMap(all);
    let totalSyncItems = Object.keys(all).length;
    let estimatedBytes = initialBytes;
    let quotaHit = false;
    let imported = 0;
    let skipped = 0;
    let invalid = 0;
    const toWrite = {};

    for (const raw of payload.entries) {
      if (!isPlainObject(raw) || !isAllowedBackupUrl(raw.url)) {
        invalid++;
        continue;
      }
      const rawTitles = Array.isArray(raw.titles) ? raw.titles : (typeof raw.title === 'string' ? [raw.title] : []);
      const trimmedTitles = rawTitles
        .filter((v) => typeof v === 'string')
        .map((v) => v.trim())
        .filter((v) => v !== '' && v.length <= MAX_BACKUP_TITLE_LEN);
      if (trimmedTitles.length > MAX_TITLES_PER_URL) {
        invalid += trimmedTitles.length - MAX_TITLES_PER_URL;
      }
      const cleanTitles = trimmedTitles.slice(0, MAX_TITLES_PER_URL);
      if (cleanTitles.length === 0) {
        invalid++;
        continue;
      }
      if (byUrl.has(raw.url)) {
        skipped++;
        continue;
      }
      const { key } = findSlotForUrl(raw.url, usedKeys, byUrl);
      const compact = allSame(cleanTitles) ? [cleanTitles[0]] : cleanTitles;
      const value = makeEntryValue(raw.url, compact, false);
      const itemBytes = entryByteSize(key, value);
      if (itemBytes > SYNC_MAX_ITEM_BYTES) {
        invalid++;
        continue;
      }
      if (totalSyncItems >= SYNC_MAX_ITEMS || estimatedBytes + itemBytes > SYNC_QUOTA_BYTES) {
        quotaHit = true;
        break;
      }
      toWrite[key] = value;
      usedKeys.add(key);
      byUrl.set(raw.url, { key, entry: value, rawTitles: compact.slice() });
      totalSyncItems++;
      estimatedBytes += itemBytes;
      imported++;
    }

    if (Object.keys(toWrite).length > 0) await sync.set(toWrite);

    if (payload.folders !== undefined) {
      if (!Array.isArray(payload.folders) || payload.folders.length > SYNC_MAX_ITEMS) {
        invalid++;
      } else {
        let foldersChanged = false;
        for (const f of payload.folders) {
          if (!isPlainObject(f) || !isValidId(f.id) || typeof f.title !== 'string') {
            invalid++;
            continue;
          }
          const cleaned = f.title.trim();
          if (cleaned === '' || cleaned.length > MAX_BACKUP_TITLE_LEN) {
            invalid++;
            continue;
          }
          if (Object.prototype.hasOwnProperty.call(localFolders, f.id)) {
            skipped++;
            continue;
          }
          localFolders[f.id] = cleaned;
          foldersChanged = true;
          imported++;
        }
        if (foldersChanged) await local.set({ [LOCAL_FOLDERS_KEY]: localFolders });
      }
    }

    if (quotaHit) {
      throw new Error(t('errSyncQuotaExceeded'));
    }

    return { imported, skipped, invalid };
  });
}

function setSettings(partial) {
  return serialized(async () => {
    const current = await getSettings();
    const next = {
      shortcutsEnabled: partial && typeof partial.shortcutsEnabled === 'boolean'
        ? partial.shortcutsEnabled
        : current.shortcutsEnabled
    };
    await sync.set({ [SETTINGS_KEY]: next });
    cachedShortcutsEnabled = next.shortcutsEnabled;
    return next;
  });
}

// ---------- messaging ----------

function isTrustedSender(sender) {
  if (!sender || sender.id !== chrome.runtime.id) return false;
  const base = chrome.runtime.getURL('');
  const url = sender.url || '';
  return url === base + 'popup.html' || url.startsWith(base + 'popup.html#') ||
    url === base + 'options.html' || url.startsWith(base + 'options.html#') ||
    url.startsWith(base + 'options.html?') || url.startsWith(base + 'popup.html?');
}

async function handle(message) {
  switch (message && message.action) {
    case 'getBookmarks':
      return listBar();
    case 'hideText':
      return hideText(message.bookmarkId);
    case 'showText':
      return showText(message.bookmarkId);
    case 'hideAllText':
      return hideAllText();
    case 'showAllText':
      return showAllText();
    case 'showManyText':
      return showManyText(message.bookmarkIds);
    case 'addSeparator':
      return addSeparator(message.afterIndex, message.separatorType, message.barId);
    case 'removeSeparator':
      return removeSeparator(message.bookmarkId);
    case 'moveBookmark':
      return moveBookmark(message.bookmarkId, message.targetIndex);
    case 'repairSeparators':
      return repairSeparators();
    case 'setTitle':
      return setTitle(message.bookmarkId, message.title);
    case 'cleanupOrphans':
      return cleanupOrphans();
    case 'exportBackup':
      return exportBackup();
    case 'importBackup':
      return importBackup(message.payload);
    case 'setSettings':
      return setSettings(message.settings);
    default:
      throw new Error(t('errUnknownAction'));
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isTrustedSender(sender)) {
    sendResponse({ success: false, error: t('errUntrustedSender') });
    return false;
  }
  handle(message).then(
    (data) => sendResponse({ success: true, data }),
    (err) => sendResponse({ success: false, error: (err && err.message) || t('statusUnknownError') })
  );
  return true; // async response
});

// ---------- keyboard shortcuts ----------

function openSidePanelForTab(tab, onFail) {
  if (!chrome.sidePanel || !chrome.sidePanel.open) return;
  const invoke = (windowId) => {
    try {
      Promise.resolve(chrome.sidePanel.open({ windowId })).catch(() => {
        if (onFail) onFail();
      });
    } catch (_) {
      if (onFail) onFail();
    }
  };
  if (tab && typeof tab.windowId === 'number') {
    invoke(tab.windowId);
  } else if (chrome.windows && chrome.windows.getLastFocused) {
    chrome.windows.getLastFocused((win) => {
      if (win && typeof win.id === 'number') invoke(win.id);
    });
  }
}

if (chrome.commands && chrome.commands.onCommand) {
  chrome.commands.onCommand.addListener((command, tab) => {
    if (command === 'open-side-panel') {
      if (cachedShortcutsEnabled === false) return;
      if (cachedShortcutsEnabled === true) {
        // Call sidePanel.open synchronously inside the command handler to preserve user gesture.
        openSidePanelForTab(tab);
        return;
      }
      // Cold SW wake before settings cache loaded: load first, then try open (or hint retry if gesture expired).
      getSettings().then((s) => {
        cachedShortcutsEnabled = s.shortcutsEnabled;
        if (!s.shortcutsEnabled) return;
        openSidePanelForTab(tab, () => flashBadge('↻', '#2563eb'));
      }).catch(() => {});
      return;
    }
    if (command === 'add-separator-bar' || command === 'add-separator-gap') {
      const sepType = command === 'add-separator-bar' ? 'bar' : 'gap';
      getSettings().then((s) => {
        if (!s.shortcutsEnabled) return;
        return addSeparatorAtEnd(sepType).then(
          () => flashBadge(sepType === 'bar' ? '│' : '⎵', sepType === 'bar' ? '#2563eb' : '#4f46e5'),
          () => flashBadge('!', '#c5221f')
        );
      }).catch(() => {});
    }
  });
}

chrome.runtime.onInstalled.addListener(() => { ensureMigrated().catch(() => {}); });
chrome.runtime.onStartup.addListener(() => { ensureMigrated().catch(() => {}); });
