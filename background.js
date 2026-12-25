// Bookmark Bar Manager - Background Service Worker
// Version: 1.2.3
//
// Storage (chrome.storage.sync), only for bookmarks that Chrome syncs as well:
//   bbm_t_<hash>[_<n>]  { u: <bookmark url>, t: <first original title>, a?: [<titles>], m?: 1 }
//                       one entry per hidden bookmark URL (with slot probing _1.._15 on rare 32-bit
//                       hash collisions). Keeps `t` as a string for v1.0.7 compatibility; adds `a`
//                       only when multiple hidden bookmarks share a URL with different titles.
//   bbm_hidden_titles   { <id>: <title> }  legacy format up to v1.0.6, read only for migration. Other devices may
//                       still need it, so it stays until all names are shown again.
// Storage (chrome.storage.local):
//   bbm_local_titles        { <bookmark id>: { u: <url>, t: <title>, l?: 1 } }  exact per-device mapping
//                           so duplicate URLs with different titles survive manual reordering. For bookmarks
//                           that only exist on this device (l) it is the only place where the name is saved.
//   bbm_folder_titles       { <folder id>: <title> }  local backup for hidden folder names
//                           (folders have no URL for cross-device matching).
//   bbm_sep_cached_<type>   true once a hosted separator page has loaded once, so Chrome has its favicon.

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
const BACKUP_VERSION = 3;
const MAX_BACKUP_ENTRIES = 10000;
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
const FOLDER_ORPHAN_PREFIX = 'folder:';
const LOCAL_ORPHAN_PREFIX = 'local:';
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

// Chrome reports errors in English and in technical terms.
function explainChromeError(message) {
  if (/kQuotaBytesPerItem|QUOTA_BYTES_PER_ITEM/.test(message)) return t('errSyncItemTooLarge');
  if (/kQuotaBytes|QUOTA_BYTES|kMaxItems|MAX_ITEMS/.test(message)) return t('errSyncFull');
  if (/MAX_WRITE_OPERATIONS/.test(message)) return t('errSyncBusy');
  if (/^Can't find/.test(message)) return t('errBarChanged');
  if (/editing is disabled/.test(message)) return t('errEditingDisabled');
  return t('errChrome', message);
}

function call(fn, ...args) {
  return new Promise((resolve, reject) => {
    fn(...args, (result) => {
      const err = chrome.runtime.lastError;
      if (err) reject(new Error(explainChromeError(err.message || String(err))));
      else resolve(result);
    });
  });
}

const bm = {
  tree: () => call(chrome.bookmarks.getTree.bind(chrome.bookmarks)),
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
  if (!allSame(titles)) value.a = titles;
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
        existing.entry = makeEntryValue(v.u, merged, existing.entry.m === 1 || v.m === 1);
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

function isLocalTitle(rec) {
  return isPlainObject(rec) && typeof rec.u === 'string' && typeof rec.t === 'string' && rec.t !== '';
}

// Saved name of a folder this extension hid, or '' if there is none.
function savedFolderName(localFolders, id) {
  const saved = Object.prototype.hasOwnProperty.call(localFolders, id) ? localFolders[id] : '';
  return typeof saved === 'string' ? saved : '';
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

// Chrome 134+: false for bookmarks that only exist on this device. Their names stay on this device as well.
function isLocalOnly(item) {
  return item.syncing === false;
}

function makeLocalTitle(item, title) {
  return { u: item.url, t: title, ...(isLocalOnly(item) ? { l: 1 } : {}) };
}

function isHiddenCandidate(item) {
  return !!item && !!item.url && item.title === '' && !isSeparator(item);
}

function isHiddenFolderCandidate(item) {
  return !!item && !item.url && item.title === '';
}

function isParsableUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    return !!new URL(value);
  } catch (_) {
    return false;
  }
}

// ---------- bookmarks bars lookup (Chrome 134+ account & local bars) ----------

function findBarNodes(roots) {
  const barNodes = roots.filter((node) => node.folderType === 'bookmarks-bar');
  if (barNodes.length > 0) {
    // Show Google account (syncing) bar first, then local-only bar(s).
    return barNodes.sort((a, b) => Number(b.syncing === true) - Number(a.syncing === true));
  }
  // Fallback for older Chrome versions (< 134) without folderType.
  const legacy = roots.find((node) => node.id === '1') || roots[0];
  if (!legacy) throw new Error(t('errBarNotFound'));
  return [legacy];
}

// bars:      the bookmarks bar(s) with their direct items
// flatItems: those direct items in one list
// outside:   everything without a name that sits anywhere else (inside folders, other bookmarks). Users move
//            hidden bookmarks there, so their names must stay saved and must be restorable.
// visibleNames: address and name of every bookmark that shows its name, wherever it is
async function loadItems() {
  const tree = await bm.tree();
  const roots = (tree && tree[0] && tree[0].children) || [];
  const barNodes = findBarNodes(roots);
  const bars = barNodes.map((node) => ({
    id: node.id,
    title: node.title || t('defaultBarTitle'),
    syncing: typeof node.syncing === 'boolean' ? node.syncing : null,
    items: node.children || []
  }));
  const barIds = new Set(barNodes.map((node) => node.id));
  const outside = [];
  const visibleNames = new Set();
  const collect = (parent) => {
    for (const node of parent.children || []) {
      if (node.url && node.title !== '') visibleNames.add(nameKey(node.url, node.title));
      if (!barIds.has(parent.id) && (isHiddenCandidate(node) || isHiddenFolderCandidate(node))) {
        outside.push({ ...node, parentTitle: parent.title });
      }
      collect(node);
    }
  };
  roots.forEach(collect);
  return { roots, bars, flatItems: bars.flatMap((bar) => bar.items), outside, visibleNames };
}

function nameKey(url, title) {
  return JSON.stringify([url, title]);
}

// Only items that sit directly in one of the bookmarks bars may be changed (S5).
// The one exception is restoreBatchUnsafe: it gives names back wherever the item is now.
function requireBarItem({ flatItems }, id) {
  if (!isValidId(id)) throw new Error(t('errInvalidBookmarkId'));
  const item = flatItems.find((entry) => entry.id === id);
  if (!item) throw new Error(t('errBookmarkNotInBar'));
  return item;
}

// ---------- state shared by all actions ----------

// Loads bookmarks and saved names once and brings the saved names up to date with changes made in Chrome.
async function loadState() {
  const [loaded, all, localTitles, localFolders] = await Promise.all([
    loadItems(),
    sync.get(null),
    getLocalMap(LOCAL_TITLES_KEY),
    getLocalMap(LOCAL_FOLDERS_KEY)
  ]);
  const state = {
    ...loaded,
    items: [...loaded.flatItems, ...loaded.outside],
    all,
    ...parseSyncMap(all),
    localTitles,
    localFolders
  };
  await migrateBarItems(state);
  await followChangedIds(state);
  await followChangedUrls(state);
  await healSyncFromLocalTitles(state);
  state.hiddenMap = resolveHiddenMap(state);
  return state;
}

// Writes to chrome.storage.sync and keeps the loaded state in line. New entries are written before old ones go.
async function writeSync(state, set, remove = []) {
  if (Object.keys(set).length > 0) await sync.set(set);
  Object.assign(state.all, set);
  if (remove.length > 0) await sync.remove(remove);
  for (const key of remove) delete state.all[key];
  Object.assign(state, parseSyncMap(state.all));
}

// Chrome Sync takes a limited number of entries and bytes, and only a few writes per minute. So everything is counted
// beforehand and then written at once. The returned function reserves room for an entry, or says why there is none.
async function openSyncBudget(state) {
  let itemCount = Object.keys(state.all).length;
  let byteCount = await sync.bytesInUse(null).catch(() => 0);
  return (key, value) => {
    const bytes = entryByteSize(key, value);
    if (bytes > SYNC_MAX_ITEM_BYTES) return 'tooLarge';
    const previous = state.all[key];
    const nextItemCount = itemCount + (previous ? 0 : 1);
    const nextByteCount = byteCount + bytes - (previous ? entryByteSize(key, previous) : 0);
    if (nextItemCount > SYNC_MAX_ITEMS || nextByteCount > SYNC_QUOTA_BYTES) return 'quota';
    itemCount = nextItemCount;
    byteCount = nextByteCount;
    return '';
  };
}

// ---------- which bookmark has which saved name ----------

// First the exact match by bookmark ID. `pools` holds the names per URL that nobody has claimed that way.
function claimByLocalTitles({ items, byUrl, localTitles }) {
  const resolved = new Map();
  const pools = new Map();
  for (const item of items) {
    if (!isHiddenCandidate(item)) continue;
    const rec = byUrl.get(item.url);
    if (rec && !pools.has(item.url)) pools.set(item.url, entryTitles(rec.entry).slice());
    const localRec = localTitles[item.id];
    if (!isLocalTitle(localRec) || localRec.u !== item.url) continue;
    resolved.set(item.id, { title: localRec.t, fromLegacy: !!(rec && rec.entry.m === 1) });
    const pool = pools.get(item.url) || [];
    if (pool.includes(localRec.t)) pool.splice(pool.indexOf(localRec.t), 1);
  }
  return { resolved, pools };
}

function resolveHiddenMap(state) {
  const { flatItems, outside, byUrl } = state;
  const { resolved, pools } = claimByLocalTitles(state);
  for (const item of flatItems) {
    if (!isHiddenCandidate(item) || resolved.has(item.id) || !byUrl.has(item.url)) continue;
    const { entry } = byUrl.get(item.url);
    const title = pools.get(item.url).shift() || entryTitles(entry)[0];
    resolved.set(item.id, { title, fromLegacy: entry.m === 1 });
  }
  // Elsewhere a missing name can be on purpose, so those bookmarks only get a name that is left over.
  for (const item of outside) {
    if (!isHiddenCandidate(item) || resolved.has(item.id)) continue;
    const title = (pools.get(item.url) || []).shift();
    if (title) resolved.set(item.id, { title, fromLegacy: byUrl.get(item.url).entry.m === 1 });
  }
  return resolved;
}

// Names Chrome Sync has to keep for one URL, in item order: all hidden ones plus the visible items about to be hidden.
// Without the names of local-only bookmarks, unless an earlier version saved them in Chrome Sync alone.
function titlesToSync({ items, hiddenMap, localTitles }, url, hidingIds = new Set()) {
  return items
    .filter((item) => item.url === url)
    .map((item) => {
      if (hidingIds.has(item.id)) return item.title;
      if (isLocalOnly(item) && isLocalTitle(localTitles[item.id])) return '';
      return isHiddenCandidate(item) && hiddenMap.has(item.id) ? hiddenMap.get(item.id).title : '';
    })
    .filter((title) => title !== '');
}

// After names were restored: reduce the sync entries of these URLs to what is still hidden.
async function trimSyncEntries(state, urls) {
  const set = {};
  const remove = [];
  for (const url of urls) {
    const rec = state.byUrl.get(url);
    if (!rec) continue;
    const titles = titlesToSync(state, url);
    if (titles.length === 0) remove.push(rec.key);
    else set[rec.key] = makeEntryValue(url, titles, rec.entry.m === 1);
  }
  await writeSync(state, set, remove);
}

// ---------- leftovers of deleted bookmarks ----------

function findOrphanSyncEntries({ items, allSyncEntries, byUrl, visibleNames }) {
  const hiddenUrls = new Set(items.filter(isHiddenCandidate).map((item) => item.url));
  return allSyncEntries
    .filter(({ key, entry }) => {
      const titles = entryTitles(entry);
      if (!isPlainObject(entry) || typeof entry.u !== 'string' || titles.length === 0) return true;
      if (!hiddenUrls.has(entry.u)) {
        // While another device hides or shows a name, its entry can arrive before the bookmark changes here.
        return !titles.every((title) => visibleNames.has(nameKey(entry.u, title)));
      }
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
      names: entryTitles(entry),
      url: isPlainObject(entry) && typeof entry.u === 'string' ? entry.u : ''
    }));
}

function findOrphanFolders({ items, localFolders }) {
  const hiddenFolderIds = new Set(items.filter(isHiddenFolderCandidate).map((item) => item.id));
  return Object.keys(localFolders)
    .filter((id) => !hiddenFolderIds.has(id))
    .map((id) => ({ key: FOLDER_ORPHAN_PREFIX + id, names: [savedFolderName(localFolders, id)].filter(Boolean), url: '' }));
}

function findStaleLocalIds({ items, localTitles }) {
  const hiddenById = new Map(items.filter(isHiddenCandidate).map((item) => [item.id, item]));
  return Object.keys(localTitles).filter((id) => {
    const rec = localTitles[id];
    return !hiddenById.has(id) || !isLocalTitle(rec) || rec.u !== hiddenById.get(id).url;
  });
}

// Names that were only saved on this device and whose bookmark is gone.
function findOrphanLocalTitles(state) {
  const { localTitles, byUrl, visibleNames } = state;
  return findStaleLocalIds(state)
    .filter((id) => {
      const rec = localTitles[id];
      if (!isLocalTitle(rec) || rec.l !== 1 || visibleNames.has(nameKey(rec.u, rec.t))) return false;
      return !byUrl.has(rec.u) || !entryTitles(byUrl.get(rec.u).entry).includes(rec.t);
    })
    .map((id) => ({ key: LOCAL_ORPHAN_PREFIX + id, names: [localTitles[id].t], url: localTitles[id].u }));
}

function findOrphans(state) {
  return [...findOrphanSyncEntries(state), ...findOrphanLocalTitles(state), ...findOrphanFolders(state)];
}

// Local records are kept as long as the bookmark exists without a name on this device (protects local-bar items
// if another device deleted the shared sync entry during orphan cleanup), or until the user cleans them up.
async function pruneStaleLocalTitles(state) {
  const { localTitles } = state;
  const orphanKeys = new Set(findOrphanLocalTitles(state).map((orphan) => orphan.key));
  const staleIds = findStaleLocalIds(state).filter((id) => !orphanKeys.has(LOCAL_ORPHAN_PREFIX + id));
  if (staleIds.length === 0) return;
  for (const id of staleIds) delete localTitles[id];
  await local.set({ [LOCAL_TITLES_KEY]: localTitles }).catch(() => {});
}

// ---------- keep saved names in line with changes made in Chrome ----------

// Chrome can give bookmarks new IDs, for example when they move to the Google account. A name that is only saved on
// this device then belongs to the bookmark with the same address.
async function followChangedIds({ items, byUrl, localTitles }) {
  const hidden = items.filter(isHiddenCandidate);
  const isMatch = (item, rec) => isLocalTitle(rec) && rec.u === item.url;
  const nameless = hidden.filter((item) => !isMatch(item, localTitles[item.id]) && (isLocalOnly(item) || !byUrl.has(item.url)));
  if (nameless.length === 0) return;
  const claimedIds = new Set(hidden.filter((item) => isMatch(item, localTitles[item.id])).map((item) => item.id));
  const freeIds = Object.keys(localTitles).filter((id) => !claimedIds.has(id));
  const moves = [];
  for (const item of nameless) {
    const index = freeIds.findIndex((id) => isMatch(item, localTitles[id]));
    if (index >= 0) moves.push({ item, fromId: freeIds.splice(index, 1)[0] });
  }
  if (moves.length === 0) return;
  const names = moves.map(({ fromId }) => localTitles[fromId].t);
  for (const { fromId } of moves) delete localTitles[fromId];
  moves.forEach(({ item }, i) => { localTitles[item.id] = makeLocalTitle(item, names[i]); });
  await local.set({ [LOCAL_TITLES_KEY]: localTitles }).catch(() => {});
}

// The address of a hidden bookmark was edited in Chrome: its saved name moves along to the new address.
async function followChangedUrls(state) {
  const { items, localTitles } = state;
  const { pools } = claimByLocalTitles(state);
  const changed = items.filter((item) => {
    const rec = localTitles[item.id];
    if (!isHiddenCandidate(item) || !isLocalTitle(rec) || rec.u === item.url) return false;
    // An unclaimed name is waiting at the new address: another device already moved it, or Chrome gave out new IDs.
    return (pools.get(item.url) || []).length === 0;
  });
  if (changed.length === 0) return;

  const movedAway = new Map();
  for (const item of changed) {
    const { u, t: title } = localTitles[item.id];
    movedAway.set(u, [...(movedAway.get(u) || []), title]);
    localTitles[item.id] = makeLocalTitle(item, title);
  }
  try {
    // From here on the name is safe on this device, whatever happens to the sync entries.
    await local.set({ [LOCAL_TITLES_KEY]: localTitles });
    state.hiddenMap = resolveHiddenMap(state);
    const usedKeys = new Set(state.usedKeys);
    const set = {};
    const remove = [];
    for (const url of new Set(changed.filter((item) => !isLocalOnly(item)).map((item) => item.url))) {
      const { key, entry } = findSlotForUrl(url, usedKeys, state.byUrl);
      const titles = titlesToSync(state, url);
      const others = entryTitles(entry).filter((title) => !titles.includes(title));
      set[key] = makeEntryValue(url, [...titles, ...others], entry && entry.m === 1);
      usedKeys.add(key);
    }
    for (const [url, gone] of movedAway) {
      const rec = state.byUrl.get(url);
      if (!rec) continue;
      const needed = titlesToSync(state, url);
      const titles = entryTitles(rec.entry).filter((title) => needed.includes(title) || !gone.includes(title));
      if (titles.length === 0) remove.push(rec.key);
      else set[rec.key] = makeEntryValue(url, titles, rec.entry.m === 1);
    }
    await writeSync(state, set, remove);
  } catch (_) {
    // Sync storage full or offline: the local record keeps the name, healSyncFromLocalTitles retries next time.
  }
}

// Re-seeds chrome.storage.sync if another device removed a sync entry for a bookmark still hidden here.
async function healSyncFromLocalTitles(state) {
  const { items, byUrl, localTitles } = state;
  const missingByUrl = new Map();
  for (const item of items) {
    if (!isHiddenCandidate(item) || isLocalOnly(item) || byUrl.has(item.url)) continue;
    const rec = localTitles[item.id];
    if (!isLocalTitle(rec) || rec.u !== item.url) continue;
    missingByUrl.set(item.url, [...(missingByUrl.get(item.url) || []), rec.t]);
  }
  if (missingByUrl.size === 0) return;
  const usedKeys = new Set(state.usedKeys);
  const reserve = await openSyncBudget(state);
  const set = {};
  for (const [url, titles] of missingByUrl) {
    try {
      const { key } = findSlotForUrl(url, usedKeys, byUrl);
      const value = makeEntryValue(url, titles, false);
      if (reserve(key, value) !== '') continue;
      set[key] = value;
      usedKeys.add(key);
    } catch (_) {}
  }
  await writeSync(state, set).catch(() => {});
}

// ---------- migration from v1.0.6 (keyed by ID) ----------

async function migrateBarItems(state) {
  const { flatItems, byUrl, legacy } = state;
  const usedKeys = new Set(state.usedKeys);
  const migratedUrls = new Set();
  const set = {};
  for (const item of flatItems) {
    if (!isHiddenCandidate(item) || byUrl.has(item.url) || migratedUrls.has(item.url)) continue;
    const legacyTitle = legacy[item.id];
    if (typeof legacyTitle !== 'string' || legacyTitle === '') continue;
    try {
      const { key } = findSlotForUrl(item.url, usedKeys, byUrl);
      const migrated = makeEntryValue(item.url, [legacyTitle], true);
      if (entryByteSize(key, migrated) > SYNC_MAX_ITEM_BYTES) continue;
      set[key] = migrated;
      usedKeys.add(key);
      migratedUrls.add(item.url);
    } catch (_) {}
  }
  await writeSync(state, set).catch(() => {});
}

function ensureMigrated() {
  return serialized(loadState);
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

// Chrome only shows a page's icon in the bookmarks bar after loading the page once. The hosted page closes its own
// tab when it has loaded, so an error page (offline, blocked) never counts as loaded and is tried again next time.
async function warmSeparatorFavicon(type) {
  const flagKey = SEP_CACHED_KEYS[type];
  if (!flagKey || warmingTypes.has(type) || navigator.onLine === false) return;
  warmingTypes.add(type);
  try {
    const data = await local.get(flagKey);
    if (data[flagKey]) {
      warmingTypes.delete(type);
      return;
    }
    const tab = await call(chrome.tabs.create.bind(chrome.tabs), {
      url: HOSTED_SEPARATOR_URLS[type],
      active: false
    });
    let loaded = false;
    const onUpdated = (tabId, changeInfo) => {
      if (tabId === tab.id && changeInfo.status === 'complete') loaded = true;
    };
    const finish = () => {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      clearTimeout(timer);
      warmingTypes.delete(type);
    };
    const onRemoved = (tabId, removeInfo) => {
      if (tabId !== tab.id) return;
      finish();
      if (loaded && !(removeInfo && removeInfo.isWindowClosing)) {
        local.set({ [flagKey]: true }).catch(() => {});
      }
    };
    const timer = setTimeout(() => {
      finish();
      chrome.tabs.remove(tab.id, () => { void chrome.runtime.lastError; });
    }, 6000);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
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
  const saved = savedFolderName(localFolders, item.id);
  if (saved === '') throw new Error(t('errNoSavedName'));
  await bm.update(item.id, { title: saved });
  item.title = saved;
  delete localFolders[item.id];
  await local.set({ [LOCAL_FOLDERS_KEY]: localFolders });
}

async function showOneUnsafe(state, item) {
  const { localTitles, hiddenMap } = state;
  if (!item.url) return showFolderUnsafe(item, state.localFolders);
  if (item.title !== '') throw new Error(t('errAlreadyHasName'));
  const info = hiddenMap.get(item.id);
  if (!info) throw new Error(t('errNoSavedName'));

  await bm.update(item.id, { title: info.title });
  item.title = info.title;
  if (Object.prototype.hasOwnProperty.call(localTitles, item.id)) {
    delete localTitles[item.id];
    await local.set({ [LOCAL_TITLES_KEY]: localTitles });
  }
  await trimSyncEntries(state, [item.url]);
}

// ---------- actions ----------

async function listBar() {
  return serialized(async () => {
    const [state, settings] = await Promise.all([loadState(), getSettings()]);
    cachedShortcutsEnabled = settings.shortcutsEnabled;
    await pruneStaleLocalTitles(state);
    const { bars, flatItems, outside, hiddenMap, localFolders } = state;
    const orphans = findOrphans(state);
    const bytesUsed = await sync.bytesInUse(null).catch(() => 0);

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
            const savedFolder = savedFolderName(localFolders, item.id);
            if (savedFolder !== '') {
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
      // Hidden names of items that no longer sit in the bar itself.
      outside: outside
        .map((item) => ({
          id: item.id,
          name: item.url ? (hiddenMap.get(item.id) || { title: '' }).title : savedFolderName(localFolders, item.id),
          folder: item.parentTitle || savedFolderName(localFolders, item.parentId)
        }))
        .filter((item) => item.name !== ''),
      orphans,
      storage: {
        bytesUsed,
        bytesQuota: SYNC_QUOTA_BYTES,
        itemsUsed: Object.keys(state.all).length,
        itemsQuota: SYNC_MAX_ITEMS,
        orphanCount: orphans.length
      },
      settings
    };
  });
}

function hideText(id) {
  return serialized(async () => {
    const state = await loadState();
    const item = requireBarItem(state, id);
    if (isSeparator(item)) throw new Error(t('errSeparatorNoText'));
    if (item.title === '') throw new Error(t('errNoNameToHide'));
    const { failed, reason } = await hideBatchUnsafe(state, [item]);
    if (failed) throw new Error(reason);
  });
}

function showText(id) {
  return serialized(async () => {
    const state = await loadState();
    await showOneUnsafe(state, requireBarItem(state, id));
  });
}

function hideAllText() {
  return serialized(async () => {
    const state = await loadState();
    // Intentionally leaves folders untouched during bulk hide.
    return hideBatchUnsafe(state, state.flatItems.filter((item) => item.url));
  });
}

function hideManyText(ids) {
  return serialized(async () => {
    const wanted = toIdSet(ids);
    const state = await loadState();
    return hideBatchUnsafe(state, state.flatItems.filter((item) => wanted.has(item.id)));
  });
}

function toIdSet(ids) {
  if (!Array.isArray(ids)) throw new Error(t('errInvalidBookmarkId'));
  return new Set(ids.filter(isValidId));
}

// Saves all names first and clears the titles afterwards. `reason` says why the first failed name was not hidden.
async function hideBatchUnsafe(state, candidates) {
  const { localTitles, hiddenMap } = state;
  const targets = candidates.filter((item) => item.title !== '' && !isSeparator(item));
  const result = { hidden: 0, failed: 0, hiddenIds: [], reason: '' };
  const succeed = (item) => {
    result.hiddenIds.push(item.id);
    result.hidden++;
  };
  const fail = (count, reason) => {
    result.failed += count;
    result.reason = result.reason || reason;
  };

  for (const folder of targets.filter((item) => !item.url)) {
    try {
      await hideFolderUnsafe(folder, state.localFolders);
      succeed(folder);
    } catch (err) {
      fail(1, err.message);
    }
  }

  const bookmarks = targets.filter((item) => item.url);
  const synced = bookmarks.filter((item) => !isLocalOnly(item));
  const syncedIds = new Set(synced.map((item) => item.id));
  const usedKeys = new Set(state.usedKeys);
  const reserve = await openSyncBudget(state);
  const set = {};
  const before = {};
  const rejectedUrls = new Set();
  for (const url of new Set(synced.map((item) => item.url))) {
    try {
      const { key, entry } = findSlotForUrl(url, usedKeys, state.byUrl);
      const value = makeEntryValue(url, titlesToSync(state, url, syncedIds), entry && entry.m === 1);
      const reason = reserve(key, value);
      if (reason !== '') throw new Error(t(reason === 'tooLarge' ? 'errSyncItemTooLarge' : 'errSyncFull'));
      set[key] = value;
      if (entry) before[key] = entry;
      usedKeys.add(key);
    } catch (err) {
      rejectedUrls.add(url);
      fail(synced.filter((item) => item.url === url).length, err.message);
    }
  }
  const batch = bookmarks.filter((item) => isLocalOnly(item) || !rejectedUrls.has(item.url));
  if (batch.length === 0) return result;

  const localBefore = { ...localTitles };
  try {
    if (Object.keys(set).length > 0) {
      await writeSync(state, set);
      const verify = await sync.get(Object.keys(set));
      if (Object.keys(set).some((key) => !verify[key] || verify[key].u !== set[key].u)) throw new Error(t('errSaveFailed'));
    }
    for (const item of batch) localTitles[item.id] = makeLocalTitle(item, item.title);
    await local.set({ [LOCAL_TITLES_KEY]: localTitles });
  } catch (err) {
    await writeSync(state, before, Object.keys(set).filter((key) => !(key in before))).catch(() => {});
    state.localTitles = localBefore;
    await local.set({ [LOCAL_TITLES_KEY]: localBefore }).catch(() => {});
    fail(batch.length, err.message);
    return result;
  }

  const failedItems = [];
  for (const item of batch) {
    try {
      await bm.update(item.id, { title: '' });
      hiddenMap.set(item.id, { title: item.title, fromLegacy: false });
      item.title = '';
      succeed(item);
    } catch (err) {
      failedItems.push(item);
      fail(1, err.message);
    }
  }
  if (failedItems.length > 0) {
    for (const item of failedItems) delete localTitles[item.id];
    await local.set({ [LOCAL_TITLES_KEY]: localTitles }).catch(() => {});
    await trimSyncEntries(state, new Set(failedItems.map((item) => item.url))).catch(() => {});
  }
  return result;
}

// Gives saved names back, also to items that were moved out of the bar.
// restoredIds only lists items in the bar, because only those can be hidden again.
async function restoreBatchUnsafe(state, shouldRestore) {
  const { localTitles, localFolders, hiddenMap } = state;
  const inBar = new Set(state.flatItems.map((item) => item.id));
  const result = { restored: 0, failed: 0, restoredIds: [], reason: '' };
  const affectedUrls = new Set();

  for (const item of state.items) {
    if (!shouldRestore(item)) continue;
    const saved = item.url ? (hiddenMap.get(item.id) || { title: '' }).title : savedFolderName(localFolders, item.id);
    if (item.title !== '' || saved === '') {
      result.failed++;
      continue;
    }
    try {
      await bm.update(item.id, { title: saved });
    } catch (err) {
      result.failed++;
      result.reason = result.reason || err.message;
      continue;
    }
    item.title = saved;
    result.restored++;
    if (inBar.has(item.id)) result.restoredIds.push(item.id);
    if (item.url) {
      affectedUrls.add(item.url);
      delete localTitles[item.id];
    } else {
      delete localFolders[item.id];
    }
  }

  if (result.restored > 0) {
    await local.set({ [LOCAL_TITLES_KEY]: localTitles, [LOCAL_FOLDERS_KEY]: localFolders }).catch(() => {});
    await trimSyncEntries(state, affectedUrls).catch(() => {});
  }
  return result;
}

function showManyText(ids) {
  return serialized(async () => {
    const wanted = toIdSet(ids);
    const state = await loadState();
    return restoreBatchUnsafe(state, (item) => wanted.has(item.id));
  });
}

function showAllText() {
  return serialized(async () => {
    const state = await loadState();
    const result = await restoreBatchUnsafe(state, (item) => (
      item.title === '' && (state.hiddenMap.has(item.id) || (!item.url && savedFolderName(state.localFolders, item.id) !== ''))
    ));
    if (result.failed === 0 && LEGACY_KEY in state.all) await writeSync(state, {}, [LEGACY_KEY]).catch(() => {});
    return result;
  });
}

// Positions are given as the ID of the item before (null = first place), because the bar may have changed in Chrome
// since the page was drawn. An index would then point to the wrong place.
function indexAfter(bar, afterId) {
  if (afterId === null) return 0;
  if (!isValidId(afterId)) throw new Error(t('errInvalidPosition'));
  const index = bar.items.findIndex((item) => item.id === afterId);
  if (index < 0) throw new Error(t('errBarChanged'));
  return index + 1;
}

function addSeparator(type, barId, afterId) {
  return serialized(async () => {
    if (!isValidId(barId)) throw new Error(t('errInvalidBarId'));
    const { bars } = await loadItems();
    const bar = bars.find((entry) => entry.id === barId);
    if (!bar) throw new Error(t('errBarNotFound'));
    return createSeparatorUnsafe(type, bar, indexAfter(bar, afterId));
  });
}

// Without a bar ID (keyboard shortcut) the first bar that is in use is taken.
function addSeparatorAtEnd(type, barId) {
  return serialized(async () => {
    const { bars } = await loadItems();
    const bar = bars.find((entry) => entry.id === barId) || bars.find((entry) => entry.items.length > 0) || bars[0];
    return createSeparatorUnsafe(type, bar, bar.items.length);
  });
}

async function createSeparatorUnsafe(type, bar, index) {
  if (!Object.prototype.hasOwnProperty.call(HOSTED_SEPARATOR_URLS, type)) throw new Error(t('errUnknownSeparator'));
  const created = await bm.create({
    parentId: bar.id,
    index,
    title: HOSTED_SEPARATOR_TITLES[type],
    url: HOSTED_SEPARATOR_URLS[type]
  });
  await warmSeparatorFavicon(type);
  return { id: created.id };
}

function removeSeparator(id) {
  return serialized(async () => {
    const item = requireBarItem(await loadItems(), id);
    if (!isSeparator(item)) throw new Error(t('errOnlySeparatorsRemoved'));
    await bm.remove(item.id);
  });
}

function moveBookmark(id, afterId) {
  return serialized(async () => {
    const loaded = await loadItems();
    const item = requireBarItem(loaded, id);
    const bar = loaded.bars.find((entry) => entry.id === item.parentId);
    const targetIndex = indexAfter(bar, afterId);
    const oldIndex = bar.items.indexOf(item);
    if (targetIndex === oldIndex || targetIndex === oldIndex + 1) return { moved: false };
    await bm.move(item.id, { parentId: item.parentId, index: targetIndex });
    return { moved: true };
  });
}

function repairSeparators() {
  return serialized(async () => {
    const { flatItems } = await loadItems();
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
    if (typeof title !== 'string') throw new Error(t('statusNameEmpty'));
    const cleaned = title.trim();
    if (cleaned === '') throw new Error(t('statusNameEmpty'));
    const state = await loadState();
    const { localTitles, localFolders, hiddenMap } = state;
    const item = requireBarItem(state, id);
    if (isSeparator(item)) throw new Error(t('errCannotRenameSeparator'));

    // Hidden folder: keep it icon-only on the bar and update its locally backed-up folder name.
    if (!item.url && item.title === '' && savedFolderName(localFolders, item.id) !== '') {
      localFolders[item.id] = cleaned;
      await local.set({ [LOCAL_FOLDERS_KEY]: localFolders });
      return;
    }

    // Hidden bookmark: keep it icon-only on the bar and update its saved name.
    if (item.url && item.title === '' && hiddenMap.has(item.id)) {
      hiddenMap.set(item.id, { title: cleaned, fromLegacy: false });
      localTitles[item.id] = makeLocalTitle(item, cleaned);
      if (!isLocalOnly(item)) {
        const { key, entry: prevSync } = findSlotForUrl(item.url, state.usedKeys, state.byUrl);
        const titles = titlesToSync(state, item.url);
        // Clear legacy verification flag when this was the sole item and the user explicitly saved a name.
        const keepLegacyFlag = !!(prevSync && prevSync.m === 1 && titles.length > 1);
        await writeSync(state, { [key]: makeEntryValue(item.url, titles, keepLegacyFlag) });
      }
      await local.set({ [LOCAL_TITLES_KEY]: localTitles });
      if (isLocalOnly(item)) await trimSyncEntries(state, [item.url]).catch(() => {});
      return;
    }

    // Visible item or missing-name item: update Chrome's bookmark/folder title directly.
    await bm.update(item.id, { title: cleaned });
    if (item.url && Object.prototype.hasOwnProperty.call(localTitles, item.id)) {
      delete localTitles[item.id];
      await local.set({ [LOCAL_TITLES_KEY]: localTitles });
    } else if (!item.url && Object.prototype.hasOwnProperty.call(localFolders, item.id)) {
      delete localFolders[item.id];
      await local.set({ [LOCAL_FOLDERS_KEY]: localFolders });
    }
  });
}

// Deletes only what the user saw in the confirmation (keys) and what is still unused right now.
function cleanupOrphans(keys) {
  return serialized(async () => {
    if (!Array.isArray(keys)) throw new Error(t('errUnknownAction'));
    const state = await loadState();
    const { localTitles, localFolders } = state;
    const orphanKeys = findOrphans(state).map((orphan) => orphan.key).filter((key) => keys.includes(key));
    const syncKeys = [];
    for (const key of orphanKeys) {
      if (key.startsWith(FOLDER_ORPHAN_PREFIX)) delete localFolders[key.slice(FOLDER_ORPHAN_PREFIX.length)];
      else if (key.startsWith(LOCAL_ORPHAN_PREFIX)) delete localTitles[key.slice(LOCAL_ORPHAN_PREFIX.length)];
      else syncKeys.push(key);
    }
    await writeSync(state, {}, syncKeys);
    await local.set({ [LOCAL_TITLES_KEY]: localTitles, [LOCAL_FOLDERS_KEY]: localFolders });
    await pruneStaleLocalTitles(state);
    return { removed: orphanKeys.length };
  });
}

// ---------- backup ----------

function collectFolders(roots) {
  const folders = [];
  const visit = (node) => {
    if (node.url) return;
    folders.push(node);
    (node.children || []).forEach(visit);
  };
  roots.forEach((root) => (root.children || []).forEach(visit));
  return folders;
}

// Folder IDs differ between profiles, so a folder is recognized by the bookmarks in it. Only hashes go into the
// file, never the addresses themselves.
function folderFingerprint(folder) {
  const hashes = (folder.children || []).filter((node) => node.url).map((node) => urlKey(node.url).slice(ENTRY_PREFIX.length));
  return [...new Set(hashes)];
}

function exportBackup() {
  return serialized(async () => {
    const state = await loadState();
    const { byUrl, hiddenMap, localFolders } = state;
    const names = new Map();
    for (const item of state.items) {
      if (item.url && hiddenMap.has(item.id)) names.set(item.url, [...(names.get(item.url) || []), hiddenMap.get(item.id).title]);
    }
    for (const [url, { entry }] of byUrl) {
      const titles = names.get(url) || [];
      names.set(url, [...titles, ...entryTitles(entry).filter((title) => !titles.includes(title))]);
    }
    for (const { url, names: [title] } of findOrphanLocalTitles(state)) names.set(url, [...(names.get(url) || []), title]);
    const entries = [...names].map(([url, titles]) => ({ url, titles: allSame(titles) ? titles.slice(0, 1) : titles }));

    const nodes = new Map(collectFolders(state.roots).map((node) => [node.id, node]));
    const folders = Object.keys(localFolders)
      .filter((id) => isValidId(id) && savedFolderName(localFolders, id) !== '')
      .map((id) => ({
        id,
        title: localFolders[id],
        ...(nodes.has(id) ? { content: folderFingerprint(nodes.get(id)) } : {})
      }));
    return {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      entries,
      folders
    };
  });
}

// The folder a saved name belongs to, or null if that is not certain.
function findFolderForBackup(raw, namelessFolders) {
  if (!Array.isArray(raw.content)) return null; // backups up to version 2 only know the ID
  const content = new Set(raw.content);
  if (content.size === 0) {
    return namelessFolders.find((folder) => folder.id === raw.id && folderFingerprint(folder).length === 0) || null;
  }
  const matches = namelessFolders
    .map((folder) => {
      const current = folderFingerprint(folder);
      const shared = current.filter((hash) => content.has(hash)).length;
      return { folder, score: shared / (current.length + content.size - shared) };
    })
    .filter((match) => match.score >= 0.5);
  const best = Math.max(...matches.map((match) => match.score));
  const top = matches.filter((match) => match.score === best);
  const chosen = top.find((match) => match.folder.id === raw.id) || (top.length === 1 ? top[0] : null);
  return chosen && chosen.folder;
}

// Import only writes to the storage of this extension. It never creates or opens bookmarks, so every address that
// can be hidden is accepted, also javascript: and chrome-extension: ones.
function importBackup(payload) {
  return serialized(async () => {
    if (!isPlainObject(payload) || payload.format !== BACKUP_FORMAT) throw new Error(t('errInvalidBackup'));
    const rawFolders = payload.folders === undefined ? [] : payload.folders;
    if (!Array.isArray(payload.entries) || !Array.isArray(rawFolders) ||
      payload.entries.length + rawFolders.length > MAX_BACKUP_ENTRIES) {
      throw new Error(t('errInvalidBackupEntries'));
    }
    const state = await loadState();
    const { byUrl, hiddenMap, localTitles, localFolders } = state;
    const usedKeys = new Set(state.usedKeys);
    const result = { imported: 0, skipped: 0, rejected: [] };
    const reject = (name, reason) => result.rejected.push({ name: String(name || ''), reason });
    const reserve = await openSyncBudget(state);
    const set = {};
    const seenUrls = new Set();
    const namelessByUrl = new Map();
    for (const item of state.items) {
      if (isHiddenCandidate(item)) namelessByUrl.set(item.url, [...(namelessByUrl.get(item.url) || []), item]);
    }

    for (const raw of payload.entries) {
      if (!isPlainObject(raw)) {
        reject('', 'invalid');
        continue;
      }
      const titles = (Array.isArray(raw.titles) ? raw.titles : [raw.title]).filter((v) => typeof v === 'string' && v !== '');
      const name = titles.join(', ') || raw.url;
      if (titles.length === 0 || !isParsableUrl(raw.url)) {
        reject(name, 'invalid');
        continue;
      }
      if (byUrl.has(raw.url) || seenUrls.has(raw.url)) {
        result.skipped++;
        continue;
      }
      const owners = namelessByUrl.get(raw.url) || [];
      if (owners.length > 0 && owners.every(isLocalOnly)) {
        const waiting = owners.filter((item) => !hiddenMap.has(item.id));
        const known = owners.filter((item) => hiddenMap.has(item.id)).map((item) => hiddenMap.get(item.id).title);
        const unused = titles.filter((title) => !known.includes(title));
        for (const item of waiting) localTitles[item.id] = makeLocalTitle(item, unused.shift() || titles[0]);
        seenUrls.add(raw.url);
        if (waiting.length > 0) result.imported++;
        else result.skipped++;
        continue;
      }
      let key;
      try {
        ({ key } = findSlotForUrl(raw.url, usedKeys, byUrl));
      } catch (_) {
        reject(name, 'quota');
        continue;
      }
      const value = makeEntryValue(raw.url, titles, false);
      const reason = reserve(key, value);
      if (reason !== '') {
        reject(name, reason);
        continue;
      }
      set[key] = value;
      usedKeys.add(key);
      seenUrls.add(raw.url);
      result.imported++;
    }
    await writeSync(state, set);

    const allFolders = collectFolders(state.roots);
    const nameless = allFolders.filter(isHiddenFolderCandidate);
    for (const raw of rawFolders) {
      if (!isPlainObject(raw) || typeof raw.title !== 'string' || raw.title === '') {
        reject(isPlainObject(raw) ? raw.title : '', 'invalid');
        continue;
      }
      const folder = findFolderForBackup(raw, nameless);
      if (folder && savedFolderName(localFolders, folder.id) === '') {
        localFolders[folder.id] = raw.title;
        result.imported++;
      } else if (folder || allFolders.some((node) => (node.title || savedFolderName(localFolders, node.id)) === raw.title)) {
        result.skipped++;
      } else {
        reject(raw.title, 'folderNotFound');
      }
    }
    await local.set({ [LOCAL_TITLES_KEY]: localTitles, [LOCAL_FOLDERS_KEY]: localFolders });
    return result;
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
    case 'hideManyText':
      return hideManyText(message.bookmarkIds);
    case 'showAllText':
      return showAllText();
    case 'showManyText':
      return showManyText(message.bookmarkIds);
    case 'addSeparator':
      return message.atEnd === true
        ? addSeparatorAtEnd(message.separatorType, message.barId)
        : addSeparator(message.separatorType, message.barId, message.afterId);
    case 'removeSeparator':
      return removeSeparator(message.bookmarkId);
    case 'moveBookmark':
      return moveBookmark(message.bookmarkId, message.afterId);
    case 'repairSeparators':
      return repairSeparators();
    case 'setTitle':
      return setTitle(message.bookmarkId, message.title);
    case 'cleanupOrphans':
      return cleanupOrphans(message.keys);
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
