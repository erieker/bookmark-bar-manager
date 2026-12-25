// In-memory stand-in for the chrome.* APIs that background.js uses, so its logic runs under plain Node.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const EXTENSION_ID = 'a'.repeat(32);
const BASE_URL = `chrome-extension://${EXTENSION_ID}/`;
const SYNC_ITEM_BYTES = 8192;
const SYNC_WRITES_PER_MINUTE = 120;

const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

function makeEvent() {
  const listeners = new Set();
  return {
    addListener: (fn) => listeners.add(fn),
    removeListener: (fn) => listeners.delete(fn),
    emit: (...args) => [...listeners].forEach((fn) => fn(...args)),
    size: () => listeners.size
  };
}

function createExtension({ sync = {}, local = {}, online = true, legacyTree = false, syncMaxItems = 512, syncing = true, localBar = false } = {}) {
  let lastError = null;
  const reply = (callback, result, error) => {
    setImmediate(() => {
      lastError = error ? { message: error } : null;
      callback(clone(result));
      lastError = null;
    });
  };
  const callbackApi = (fn) => (...args) => {
    const callback = args.pop();
    try { reply(callback, fn(...args)); } catch (err) { reply(callback, undefined, err.message); }
  };

  // ---------- bookmarks ----------
  let nextId = 10;
  const nodes = new Map();
  const add = (node) => { nodes.set(node.id, node); return node; };
  add({ id: '0', title: '', children: localBar ? ['1', '3', '2'] : ['1', '2'] });
  add({ id: '1', parentId: '0', title: 'Bookmarks bar', children: [], ...(legacyTree ? {} : { folderType: 'bookmarks-bar', syncing }) });
  if (localBar) add({ id: '3', parentId: '0', title: 'Bookmarks bar', children: [], folderType: 'bookmarks-bar', syncing: false });
  add({ id: '2', parentId: '0', title: 'Other bookmarks', children: [], ...(legacyTree ? {} : { folderType: 'other', syncing }) });

  // Chrome reports for every node whether its tree is synced.
  const syncingOf = (n) => (n.syncing === undefined && nodes.has(n.parentId) ? syncingOf(nodes.get(n.parentId)) : n.syncing);
  const view = (id, deep) => {
    const n = nodes.get(id);
    const out = { id: n.id, title: n.title };
    if (n.parentId !== undefined) {
      out.parentId = n.parentId;
      out.index = nodes.get(n.parentId).children.indexOf(id);
    }
    if (n.url) out.url = n.url;
    if (n.folderType) out.folderType = n.folderType;
    if (syncingOf(n) !== undefined) out.syncing = syncingOf(n);
    if (deep && n.children) out.children = n.children.map((c) => view(c, true));
    return out;
  };
  const detach = (id) => {
    const siblings = nodes.get(nodes.get(id).parentId).children;
    siblings.splice(siblings.indexOf(id), 1);
  };
  const mustExist = (id) => { if (!nodes.has(id)) throw new Error("Can't find bookmark for id."); };
  const bookmarkOps = {
    create({ parentId = '2', index, title = '', url }) {
      const node = add({ id: String(nextId++), parentId, title, ...(url ? { url } : { children: [] }) });
      const siblings = nodes.get(parentId).children;
      siblings.splice(index === undefined ? siblings.length : index, 0, node.id);
      return view(node.id);
    },
    update(id, changes) {
      mustExist(id);
      Object.assign(nodes.get(id), changes);
      return view(id);
    },
    move(id, { parentId, index }) {
      mustExist(id);
      const from = nodes.get(id).parentId;
      const target = parentId || from;
      const oldIndex = nodes.get(from).children.indexOf(id);
      detach(id);
      const siblings = nodes.get(target).children;
      let slot = index === undefined ? siblings.length : index;
      if (target === from && index !== undefined && oldIndex < index) slot -= 1; // Chrome counts slots before removal
      siblings.splice(slot, 0, id);
      nodes.get(id).parentId = target;
      return view(id);
    },
    remove(id) { mustExist(id); detach(id); nodes.delete(id); }
  };

  // ---------- storage ----------
  const stores = { sync: clone(sync), local: clone(local) };
  const writes = { sync: 0, local: 0 };
  const pick = (store, keys) => {
    if (keys === null || keys === undefined) return store;
    return Object.fromEntries([].concat(keys).filter((k) => k in store).map((k) => [k, store[k]]));
  };
  const area = (name) => ({
    get: callbackApi((keys) => pick(stores[name], keys)),
    set: callbackApi((items) => {
      writes[name]++;
      if (name === 'sync') {
        if (writes.sync > SYNC_WRITES_PER_MINUTE) throw new Error('This request exceeds the MAX_WRITE_OPERATIONS_PER_MINUTE quota.');
        for (const [k, v] of Object.entries(items)) {
          if (Buffer.byteLength(k + JSON.stringify(v)) > SYNC_ITEM_BYTES) throw new Error('Resource::kQuotaBytesPerItem quota exceeded');
        }
        if (Object.keys({ ...stores.sync, ...items }).length > syncMaxItems) throw new Error('Resource::kMaxItems quota exceeded');
      }
      Object.assign(stores[name], clone(items));
    }),
    remove: callbackApi((keys) => { writes[name]++; for (const k of [].concat(keys)) delete stores[name][k]; }),
    getBytesInUse: callbackApi(() => Buffer.byteLength(JSON.stringify(stores[name])))
  });

  // ---------- tabs, messages, commands ----------
  const tabs = { opened: [], removed: [], onUpdated: makeEvent(), onRemoved: makeEvent() };
  const onMessage = makeEvent();

  const chrome = {
    runtime: {
      id: EXTENSION_ID,
      get lastError() { return lastError; },
      getURL: (p) => BASE_URL + String(p).replace(/^\//, ''),
      onMessage,
      onInstalled: makeEvent(),
      onStartup: makeEvent()
    },
    i18n: { getMessage: (key, subs = []) => [key].concat(subs).join(' '), getUILanguage: () => 'en' },
    bookmarks: {
      getTree: callbackApi(() => [view('0', true)]),
      getChildren: callbackApi((id) => nodes.get(id).children.map((c) => view(c))),
      get: callbackApi((id) => [].concat(id).map((one) => { mustExist(one); return view(one); })),
      create: callbackApi((props) => bookmarkOps.create(props)),
      update: callbackApi((id, changes) => bookmarkOps.update(id, changes)),
      move: callbackApi((id, dest) => bookmarkOps.move(id, dest)),
      remove: callbackApi((id) => bookmarkOps.remove(id))
    },
    storage: { sync: area('sync'), local: area('local'), onChanged: makeEvent() },
    tabs: {
      create: callbackApi((props) => {
        const tab = { id: 100 + tabs.opened.length, ...props };
        tabs.opened.push(tab);
        return tab;
      }),
      remove: callbackApi((id) => { tabs.removed.push(id); tabs.onRemoved.emit(id, { isWindowClosing: false }); }),
      onUpdated: tabs.onUpdated,
      onRemoved: tabs.onRemoved
    },
    commands: { onCommand: makeEvent() }
  };

  // Timers run 100 times faster so tests do not wait for real seconds.
  const context = vm.createContext({
    chrome,
    console,
    URL,
    TextEncoder,
    navigator: { onLine: online },
    setTimeout: (fn, ms) => setTimeout(fn, Math.ceil(ms / 100)),
    clearTimeout
  });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8'), context, { filename: 'background.js' });

  const sendRaw = (message, sender = { id: EXTENSION_ID, url: `${BASE_URL}options.html` }) =>
    new Promise((resolve) => { onMessage.emit(message, sender, (response) => resolve(clone(response))); });
  const send = async (message) => {
    const response = await sendRaw(message);
    if (!response.success) throw new Error(response.error);
    return response.data;
  };

  return {
    chrome,
    tabs,
    writes,
    stores,
    sendRaw,
    send,
    fail: (callback, message) => reply(callback, undefined, message),
    list: () => send({ action: 'getBookmarks' }),
    // The user acting directly in Chrome, outside the extension.
    user: bookmarkOps,
    titles: (parentId = '1') => nodes.get(parentId).children.map((id) => nodes.get(id).title),
    urls: (parentId = '1') => nodes.get(parentId).children.map((id) => nodes.get(id).url),
    node: (id) => clone(nodes.get(id)),
    savedNames: () => Object.entries(stores.sync)
      .filter(([k]) => k.startsWith('bbm_t_'))
      .flatMap(([, v]) => v.a || [v.t])
      .sort()
  };
}

module.exports = { createExtension, ROOT, EXTENSION_ID };
