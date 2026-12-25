// Run with: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { createExtension, EXTENSION_ID } = require('./fake-chrome.js');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const itemsOf = (data) => data.bars[0].items;

async function barWith(ext, ...titles) {
  return titles.map((title) => ext.user.create({ parentId: '1', title, url: `https://${title.toLowerCase()}.example/` }).id);
}

// ---------- names of bookmarks that leave the bar ----------

test('a hidden bookmark moved into a folder keeps its saved name', async () => {
  const ext = createExtension();
  const [mail] = await barWith(ext, 'Mail', 'News');
  const folder = ext.user.create({ parentId: '1', title: 'Folder' }).id;
  await ext.send({ action: 'hideText', bookmarkId: mail });
  ext.user.move(mail, { parentId: folder });

  const data = await ext.list();
  assert.deepEqual(data.orphans, []);
  assert.equal(data.storage.orphanCount, 0);
  assert.deepEqual(data.outside, [{ id: mail, name: 'Mail', folder: 'Folder' }]);

  ext.user.move(mail, { parentId: '1', index: 0 });
  const back = itemsOf(await ext.list())[0];
  assert.equal(back.isHidden, true);
  assert.equal(back.originalTitle, 'Mail');
});

test('show all also restores names outside the bar, for bookmarks and folders', async () => {
  const ext = createExtension();
  const [mail, news] = await barWith(ext, 'Mail', 'News');
  const folder = ext.user.create({ parentId: '1', title: 'Work' }).id;
  for (const id of [mail, news, folder]) await ext.send({ action: 'hideText', bookmarkId: id });
  ext.user.move(mail, { parentId: '2' });
  ext.user.move(folder, { parentId: '2' });
  await ext.list();

  const res = await ext.send({ action: 'showAllText' });
  assert.equal(res.restored, 3);
  assert.equal(res.failed, 0);
  assert.deepEqual(ext.titles('2'), ['Mail', 'Work']);
  assert.deepEqual(ext.titles('1'), ['News']);
  assert.deepEqual(ext.savedNames(), []);
  assert.deepEqual(ext.stores.local.bbm_folder_titles, {});
});

test('a moved bookmark is found by its address when this device has no local record', async () => {
  const ext = createExtension();
  const [mail] = await barWith(ext, 'Mail');
  await ext.send({ action: 'hideText', bookmarkId: mail });
  ext.stores.local.bbm_local_titles = {};
  ext.user.move(mail, { parentId: '2' });

  assert.deepEqual((await ext.list()).outside.map((o) => o.name), ['Mail']);
  await ext.send({ action: 'showManyText', bookmarkIds: [mail] });
  assert.deepEqual(ext.titles('2'), ['Mail']);
});

test('a bookmark elsewhere that never had a name stays untouched', async () => {
  const ext = createExtension();
  const [mail] = await barWith(ext, 'Mail');
  ext.user.create({ parentId: '2', title: '', url: 'https://mail.example/' });
  await ext.send({ action: 'hideText', bookmarkId: mail });

  assert.deepEqual((await ext.list()).outside, []);
  await ext.send({ action: 'showAllText' });
  assert.deepEqual(ext.titles('1'), ['Mail']);
  assert.deepEqual(ext.titles('2'), ['']);
  assert.deepEqual(ext.savedNames(), []);
});

test('actions for a single item still refuse anything outside the bar', async () => {
  const ext = createExtension();
  const other = ext.user.create({ parentId: '2', title: 'Private', url: 'https://private.example/' }).id;
  for (const action of ['hideText', 'removeSeparator', 'moveBookmark', 'setTitle']) {
    await assert.rejects(ext.send({ action, bookmarkId: other, title: 'x', afterId: null }), /errBookmarkNotInBar/);
  }
  assert.equal((await ext.send({ action: 'hideManyText', bookmarkIds: [other] })).hidden, 0);
  assert.equal((await ext.send({ action: 'showManyText', bookmarkIds: [other] })).restored, 0);
  assert.deepEqual(ext.titles('2'), ['Private']);
});

// ---------- clean up ----------

test('clean up removes only the leftovers the user confirmed', async () => {
  const ext = createExtension();
  const [mail, news] = await barWith(ext, 'Mail', 'News');
  await ext.send({ action: 'hideText', bookmarkId: mail });
  await ext.send({ action: 'hideText', bookmarkId: news });
  ext.user.remove(mail);

  const { orphans } = await ext.list();
  assert.deepEqual(orphans.map((o) => o.names), [['Mail']]);
  ext.user.remove(news);

  const res = await ext.send({ action: 'cleanupOrphans', keys: orphans.map((o) => o.key) });
  assert.equal(res.removed, 1);
  assert.deepEqual(ext.savedNames(), ['News']);
});

test('clean up never removes a name that is still needed', async () => {
  const ext = createExtension();
  const [mail] = await barWith(ext, 'Mail');
  await ext.send({ action: 'hideText', bookmarkId: mail });
  const res = await ext.send({ action: 'cleanupOrphans', keys: Object.keys(ext.stores.sync) });
  assert.equal(res.removed, 0);
  assert.deepEqual(ext.savedNames(), ['Mail']);
});

test('clean up lists and removes the name of a deleted folder', async () => {
  const ext = createExtension();
  const work = ext.user.create({ parentId: '1', title: 'Work' }).id;
  await ext.send({ action: 'hideText', bookmarkId: work });
  ext.user.remove(work);
  const { orphans } = await ext.list();
  assert.deepEqual(orphans.map((o) => o.names), [['Work']]);
  await ext.send({ action: 'cleanupOrphans', keys: orphans.map((o) => o.key) });
  assert.deepEqual(ext.stores.local.bbm_folder_titles, {});
});

// ---------- edited addresses ----------

test('editing the address of a hidden bookmark keeps its name', async () => {
  const ext = createExtension();
  const [mail] = await barWith(ext, 'Mail');
  await ext.send({ action: 'hideText', bookmarkId: mail });
  ext.user.update(mail, { url: 'https://new-mail.example/' });

  const data = await ext.list();
  assert.equal(itemsOf(data)[0].originalTitle, 'Mail');
  assert.deepEqual(data.orphans, []);
  assert.deepEqual(Object.values(ext.stores.sync).map((e) => e.u), ['https://new-mail.example/']);
  await ext.send({ action: 'showText', bookmarkId: mail });
  assert.deepEqual(ext.titles(), ['Mail']);
  assert.deepEqual(ext.savedNames(), []);
});

test('editing one of two bookmarks with the same address keeps both names', async () => {
  const ext = createExtension();
  const a = ext.user.create({ parentId: '1', title: 'A', url: 'https://same.example/' }).id;
  const b = ext.user.create({ parentId: '1', title: 'B', url: 'https://same.example/' }).id;
  await ext.send({ action: 'hideAllText' });
  ext.user.update(b, { url: 'https://other.example/' });
  await ext.list();

  const byUrl = Object.fromEntries(Object.values(ext.stores.sync).map((e) => [e.u, e.a || [e.t]]));
  assert.deepEqual(byUrl, { 'https://same.example/': ['A'], 'https://other.example/': ['B'] });
  await ext.send({ action: 'showAllText' });
  assert.deepEqual([ext.node(a).title, ext.node(b).title], ['A', 'B']);
});

test('editing an address to one that is already hidden keeps both names', async () => {
  const ext = createExtension();
  const [mail, news] = await barWith(ext, 'Mail', 'News');
  await ext.send({ action: 'hideAllText' });
  ext.user.update(mail, { url: 'https://news.example/' });
  await ext.list();
  await ext.send({ action: 'showAllText' });
  assert.deepEqual([ext.node(mail).title, ext.node(news).title], ['Mail', 'News']);
});

test('an edited address keeps its name when Chrome Sync is full', async () => {
  const ext = createExtension({ syncMaxItems: 1 });
  const [mail] = await barWith(ext, 'Mail');
  await ext.send({ action: 'hideText', bookmarkId: mail });
  ext.user.update(mail, { url: 'https://new-mail.example/' });
  assert.equal(itemsOf(await ext.list())[0].originalTitle, 'Mail');
  assert.equal(itemsOf(await ext.list())[0].originalTitle, 'Mail');
  await ext.send({ action: 'showAllText' });
  assert.deepEqual(ext.titles(), ['Mail']);
});

test('names stay with their address when Chrome gives the bookmarks new ids', async () => {
  const ext = createExtension();
  const [mail, news] = await barWith(ext, 'Mail', 'News');
  await ext.send({ action: 'hideAllText' });
  ext.user.update(mail, { url: 'https://news.example/' });
  ext.user.update(news, { url: 'https://mail.example/' });
  assert.deepEqual(itemsOf(await ext.list()).map((i) => i.originalTitle), ['News', 'Mail']);
  await ext.send({ action: 'showAllText' });
  assert.deepEqual(ext.titles(), ['News', 'Mail']);
});

// ---------- undo of "show all" ----------

test('show all can be undone exactly, including folders and shared addresses', async () => {
  const ext = createExtension();
  await barWith(ext, 'Mail', 'News');
  ext.user.create({ parentId: '1', title: 'A', url: 'https://same.example/' });
  ext.user.create({ parentId: '1', title: 'B', url: 'https://same.example/' });
  const folder = ext.user.create({ parentId: '1', title: 'Work' }).id;
  const visible = ext.user.create({ parentId: '1', title: 'Stays visible', url: 'https://visible.example/' }).id;
  await ext.send({ action: 'hideAllText' });
  await ext.send({ action: 'showText', bookmarkId: visible });
  await ext.send({ action: 'hideText', bookmarkId: folder });
  const before = ext.savedNames();

  const shown = await ext.send({ action: 'showAllText' });
  assert.equal(shown.restoredIds.length, 5);
  const undone = await ext.send({ action: 'hideManyText', bookmarkIds: shown.restoredIds });
  assert.equal(undone.hidden, 5);
  assert.deepEqual(ext.titles(), ['', '', '', '', '', 'Stays visible']);
  assert.deepEqual(ext.savedNames(), before);
  assert.deepEqual(itemsOf(await ext.list()).map((i) => i.originalTitle), ['Mail', 'News', 'A', 'B', 'Work', 'Stays visible']);
});

// ---------- backup ----------

test('a backup brings back everything it contains', async () => {
  const ext = createExtension();
  const urls = [
    'https://plain.example/',
    "javascript:void(document.title='x')",
    'data:text/html,hi',
    `chrome-extension://${EXTENSION_ID}/x.html`,
    `https://long.example/?q=${'x'.repeat(3000)}`
  ];
  urls.forEach((url, i) => ext.user.create({ parentId: '1', title: `Name ${i}`, url }));
  ext.user.create({ parentId: '1', title: 'T'.repeat(400), url: 'https://long-title.example/' });
  ext.user.create({ parentId: '1', title: '  spaced  ', url: 'https://spaced.example/' });
  for (let i = 0; i < 25; i++) ext.user.create({ parentId: '1', title: `Dup ${i}`, url: 'https://dup.example/' });
  await ext.send({ action: 'hideAllText' });
  const names = ext.savedNames();
  assert.equal(names.length, 32);

  const backup = await ext.send({ action: 'exportBackup' });
  ext.stores.sync = {};
  ext.stores.local = {};
  const res = await ext.send({ action: 'importBackup', payload: backup });
  assert.deepEqual(res.rejected, []);
  assert.equal(res.imported, backup.entries.length);
  assert.deepEqual(ext.savedNames(), names);
});

test('import names every entry it could not take over', async () => {
  const ext = createExtension();
  const entries = Array.from({ length: 515 }, (_, i) => ({ url: `https://e${i}.example/`, titles: [`E${i}`] }));
  entries.unshift({ url: 'not a url', titles: ['Broken'] }, { url: 'https://big.example/', titles: ['B'.repeat(9000)] });
  const res = await ext.send({ action: 'importBackup', payload: { format: 'bookmark-bar-manager-backup', entries } });
  assert.equal(res.imported, 512);
  assert.deepEqual(res.rejected.map((r) => r.reason), ['invalid', 'tooLarge', 'quota', 'quota', 'quota']);
  assert.deepEqual(res.rejected.map((r) => r.name.slice(0, 6)), ['Broken', 'BBBBBB', 'E512', 'E513', 'E514']);
});

test('import still rejects foreign files', async () => {
  const ext = createExtension();
  await assert.rejects(ext.send({ action: 'importBackup', payload: { format: 'other', entries: [] } }), /errInvalidBackup/);
  await assert.rejects(ext.send({ action: 'importBackup', payload: { format: 'bookmark-bar-manager-backup' } }), /errInvalidBackupEntries/);
});

function folderWith(ext, title, ...hosts) {
  const id = ext.user.create({ parentId: '1', title }).id;
  hosts.forEach((h) => ext.user.create({ parentId: id, title: h, url: `https://${h}.example/` }));
  return id;
}

test('a folder name from another profile goes to the folder with the same content', async () => {
  const source = createExtension();
  const secret = folderWith(source, 'Secret', 'a', 'b', 'c');
  await source.send({ action: 'hideText', bookmarkId: secret });
  const backup = await source.send({ action: 'exportBackup' });
  assert.equal(JSON.stringify(backup).includes('a.example'), false, 'addresses inside a folder must not end up in the file');

  const target = createExtension();
  const wrong = folderWith(target, '', 'x', 'y', 'z'); // gets the same id as "Secret"
  const right = folderWith(target, '', 'a', 'b', 'c');
  assert.equal(wrong, secret);
  const res = await target.send({ action: 'importBackup', payload: backup });
  assert.equal(res.imported, 1);
  assert.deepEqual(target.stores.local.bbm_folder_titles, { [right]: 'Secret' });
});

test('a folder name without a matching folder is reported, not guessed', async () => {
  const source = createExtension();
  const secret = folderWith(source, 'Secret', 'a', 'b');
  await source.send({ action: 'hideText', bookmarkId: secret });
  const backup = await source.send({ action: 'exportBackup' });

  const target = createExtension();
  folderWith(target, '', 'x', 'y');
  const res = await target.send({ action: 'importBackup', payload: backup });
  assert.deepEqual(res.rejected, [{ name: 'Secret', reason: 'folderNotFound' }]);
  assert.deepEqual(target.stores.local.bbm_folder_titles, {});

  const oldFormat = { ...backup, version: 2, folders: [{ id: secret, title: 'Secret' }] };
  assert.deepEqual((await target.send({ action: 'importBackup', payload: oldFormat })).rejected, [{ name: 'Secret', reason: 'folderNotFound' }]);
});

test('a folder name returns to its folder in the same profile, even an empty one', async () => {
  const ext = createExtension();
  const work = folderWith(ext, 'Work', 'a', 'b');
  const empty = folderWith(ext, 'Empty');
  await ext.send({ action: 'hideText', bookmarkId: work });
  await ext.send({ action: 'hideText', bookmarkId: empty });
  const backup = await ext.send({ action: 'exportBackup' });
  ext.stores.local = {};
  ext.user.create({ parentId: work, title: 'c', url: 'https://c.example/' });
  const res = await ext.send({ action: 'importBackup', payload: backup });
  assert.deepEqual(res.rejected, []);
  assert.deepEqual(ext.stores.local.bbm_folder_titles, { [work]: 'Work', [empty]: 'Empty' });
  assert.equal((await ext.send({ action: 'importBackup', payload: backup })).skipped, 2);

  const oldFormat = { ...backup, version: 2, folders: [{ id: work, title: 'Work' }] };
  const known = await ext.send({ action: 'importBackup', payload: oldFormat });
  assert.deepEqual([known.skipped, known.rejected], [1, []], 'a name that is already saved is not reported as missing');
});

// ---------- positions ----------

test('separators go next to the chosen neighbour even if the bar changed meanwhile', async () => {
  const ext = createExtension();
  const [mail, news] = await barWith(ext, 'Mail', 'News', 'Docs');
  ext.user.create({ parentId: '1', index: 0, title: 'New first', url: 'https://first.example/' });
  await ext.send({ action: 'addSeparator', barId: '1', afterId: news, separatorType: 'bar' });
  assert.equal(ext.titles().join(), 'New first,Mail,News,,Docs');
  assert.match(ext.urls()[3], /\/bar\.html$/);

  await ext.send({ action: 'addSeparator', barId: '1', afterId: null, separatorType: 'dot' });
  assert.match(ext.urls()[0], /\/dot\.html$/);
  await ext.send({ action: 'addSeparator', separatorType: 'gap', atEnd: true });
  assert.match(ext.urls().at(-1), /\/gap\.html$/);

  ext.user.remove(mail);
  const count = ext.titles().length;
  await assert.rejects(ext.send({ action: 'addSeparator', barId: '1', afterId: mail, separatorType: 'bar' }), /errBarChanged/);
  await assert.rejects(ext.send({ action: 'addSeparator', barId: '1', separatorType: 'bar' }), /errInvalidPosition/);
  assert.equal(ext.titles().length, count);
});

test('items move next to the chosen neighbour', async () => {
  const ext = createExtension();
  const [a, b, c] = await barWith(ext, 'A', 'B', 'C');
  assert.equal((await ext.send({ action: 'moveBookmark', bookmarkId: a, afterId: c })).moved, true);
  assert.equal(ext.titles().join(), 'B,C,A');
  await ext.send({ action: 'moveBookmark', bookmarkId: c, afterId: null });
  assert.equal(ext.titles().join(), 'C,B,A');
  assert.equal((await ext.send({ action: 'moveBookmark', bookmarkId: b, afterId: c })).moved, false);
  assert.equal((await ext.send({ action: 'moveBookmark', bookmarkId: b, afterId: b })).moved, false);
  ext.user.remove(a);
  await assert.rejects(ext.send({ action: 'moveBookmark', bookmarkId: b, afterId: a }), /errBarChanged/);
});

// ---------- separator icon ----------

test('the separator icon counts as loaded only after the page closed itself', async () => {
  const ext = createExtension();
  await ext.send({ action: 'addSeparator', barId: '1', afterId: null, separatorType: 'bar' });
  assert.equal(ext.tabs.opened.length, 1);
  assert.equal(ext.tabs.opened[0].active, false);
  ext.tabs.onUpdated.emit(100, { status: 'complete' });
  ext.tabs.onRemoved.emit(100, { isWindowClosing: false });
  await wait(20);
  assert.equal(ext.stores.local.bbm_sep_cached_bar_v2, true);
  assert.deepEqual(ext.tabs.removed, []);
  assert.equal(ext.tabs.onRemoved.size() + ext.tabs.onUpdated.size(), 0);

  await ext.send({ action: 'addSeparator', barId: '1', afterId: null, separatorType: 'bar' });
  assert.equal(ext.tabs.opened.length, 1);
});

test('an error page does not count as a loaded separator icon', async () => {
  const ext = createExtension();
  await ext.send({ action: 'addSeparator', barId: '1', afterId: null, separatorType: 'bar' });
  ext.tabs.onUpdated.emit(100, { status: 'complete' });
  await wait(150);
  assert.deepEqual(ext.tabs.removed, [100]);
  assert.equal(ext.stores.local.bbm_sep_cached_bar_v2, undefined);
  await ext.send({ action: 'addSeparator', barId: '1', afterId: null, separatorType: 'bar' });
  assert.equal(ext.tabs.opened.length, 2);
  await wait(150);
});

test('no tab opens while the browser is offline', async () => {
  const ext = createExtension({ online: false });
  await ext.send({ action: 'addSeparator', barId: '1', afterId: null, separatorType: 'bar' });
  assert.equal(ext.titles().length, 1);
  assert.equal(ext.tabs.opened.length, 0);
});

// ---------- unchanged basics ----------

test('hide, rename while hidden and show work for a single bookmark', async () => {
  const ext = createExtension();
  const [mail] = await barWith(ext, 'Mail');
  await ext.send({ action: 'hideText', bookmarkId: mail });
  assert.deepEqual(ext.titles(), ['']);
  await ext.send({ action: 'setTitle', bookmarkId: mail, title: 'Inbox' });
  assert.deepEqual(ext.titles(), ['']);
  await ext.send({ action: 'showText', bookmarkId: mail });
  assert.deepEqual(ext.titles(), ['Inbox']);
  assert.deepEqual(ext.savedNames(), []);
});

test('hide all leaves folders and separators alone and writes in batches', async () => {
  const ext = createExtension();
  for (let i = 0; i < 200; i++) ext.user.create({ parentId: '1', title: `N${i}`, url: `https://n${i}.example/` });
  ext.user.create({ parentId: '1', title: 'Folder' });
  const res = await ext.send({ action: 'hideAllText' });
  assert.equal(res.hidden, 200);
  assert.equal(res.failed, 0);
  assert.equal(ext.titles().at(-1), 'Folder');
  assert.ok(ext.writes.sync < 5, `sync writes: ${ext.writes.sync}`);
});

test('the bar is found on older Chrome versions without folderType', async () => {
  const ext = createExtension({ legacyTree: true });
  const [mail] = await barWith(ext, 'Mail');
  await ext.send({ action: 'hideText', bookmarkId: mail });
  assert.equal(itemsOf(await ext.list())[0].originalTitle, 'Mail');
});

test('messages from anywhere but the extension pages are refused', async () => {
  const ext = createExtension();
  for (const sender of [{ id: 'other', url: 'chrome-extension://other/options.html' }, { id: EXTENSION_ID, url: 'https://evil.example/' }]) {
    assert.equal((await ext.sendRaw({ action: 'showAllText' }, sender)).success, false);
  }
});

// ---------- limits and errors of Chrome ----------

test('hide all fills Chrome Sync up to its limit and says why the rest stays visible', async () => {
  const ext = createExtension();
  for (let i = 0; i < 530; i++) ext.user.create({ parentId: '1', title: `N${i}`, url: `https://n${i}.example/` });
  const res = await ext.send({ action: 'hideAllText' });
  assert.equal(res.hidden, 512);
  assert.equal(res.failed, 18);
  assert.equal(res.reason, 'errSyncFull');
  assert.ok(ext.writes.sync < 5, `sync writes: ${ext.writes.sync}`);
  assert.deepEqual(ext.titles().filter(Boolean), Array.from({ length: 18 }, (_, i) => `N${512 + i}`));
  await assert.rejects(ext.send({ action: 'hideText', bookmarkId: res.hiddenIds.length && ext.node('1').children.at(-1) }), /errSyncFull/);
  assert.equal((await ext.send({ action: 'showAllText' })).restored, 512);
});

test('a name that is too long for Chrome Sync stays visible with a clear reason', async () => {
  const ext = createExtension();
  const [mail, long] = await barWith(ext, 'Mail', 'Long');
  ext.user.update(long, { title: 'L'.repeat(9000) });
  const res = await ext.send({ action: 'hideAllText' });
  assert.deepEqual([res.hidden, res.failed, res.reason], [1, 1, 'errSyncItemTooLarge']);
  assert.equal(ext.node(mail).title, '');
  await assert.rejects(ext.send({ action: 'hideText', bookmarkId: long }), /errSyncItemTooLarge/);
});

test('error texts of Chrome are translated', async () => {
  const ext = createExtension();
  const [mail] = await barWith(ext, 'Mail');
  const failWith = async (message) => {
    ext.chrome.bookmarks.update = (id, changes, callback) => {
      ext.fail(callback, message);
    };
    return (await ext.sendRaw({ action: 'setTitle', bookmarkId: mail, title: 'New' })).error;
  };
  assert.equal(await failWith("Can't find bookmark for id."), 'errBarChanged');
  assert.equal(await failWith('Bookmark editing is disabled.'), 'errEditingDisabled');
  assert.equal(await failWith('This request exceeds the MAX_WRITE_OPERATIONS_PER_MINUTE quota.'), 'errSyncBusy');
  assert.equal(await failWith('Something new'), 'errChrome Something new');
});

test('a very long name can be changed and brought back', async () => {
  const ext = createExtension();
  const name = 'N'.repeat(400);
  const id = ext.user.create({ parentId: '1', title: name, url: 'https://long.example/' }).id;
  await ext.send({ action: 'setTitle', bookmarkId: id, title: 'Short' });
  await ext.send({ action: 'setTitle', bookmarkId: id, title: name });
  assert.deepEqual(ext.titles(), [name]);
});

test('show all also removes the list of versions up to 1.0.6', async () => {
  const ext = createExtension({ sync: { bbm_hidden_titles: { 10: 'Mail', 77: 'Elsewhere' } } });
  ext.user.create({ parentId: '1', title: '', url: 'https://mail.example/' });
  await ext.list();
  assert.ok('bbm_hidden_titles' in ext.stores.sync);
  await ext.send({ action: 'showAllText' });
  assert.deepEqual(ext.titles(), ['Mail']);
  assert.deepEqual(ext.stores.sync, {});
});

// ---------- bookmarks that only exist on this device ----------

test('names from a local bar stay on this device', async () => {
  const ext = createExtension({ syncing: false });
  const [mail] = await barWith(ext, 'Mail', 'News');
  await ext.send({ action: 'hideAllText' });
  await ext.send({ action: 'setTitle', bookmarkId: mail, title: 'Inbox' });
  ext.user.update(mail, { url: 'https://new-mail.example/' });
  assert.deepEqual(itemsOf(await ext.list()).map((i) => i.originalTitle), ['Inbox', 'News']);
  assert.deepEqual(ext.stores.sync, {});
  await ext.send({ action: 'showAllText' });
  assert.deepEqual(ext.titles(), ['Inbox', 'News']);
  assert.deepEqual(ext.stores.local.bbm_local_titles, {});
});

test('the limit of Chrome Sync does not apply to a local bar', async () => {
  const ext = createExtension({ syncing: false });
  for (let i = 0; i < 530; i++) ext.user.create({ parentId: '1', title: `N${i}`, url: `https://n${i}.example/` });
  const res = await ext.send({ action: 'hideAllText' });
  assert.deepEqual([res.hidden, res.failed], [530, 0]);
});

test('the same address in the account bar and in the local bar keeps both names apart', async () => {
  const ext = createExtension({ localBar: true });
  const account = ext.user.create({ parentId: '1', title: 'Account', url: 'https://same.example/' }).id;
  const local = ext.user.create({ parentId: '3', title: 'Local', url: 'https://same.example/' }).id;
  await ext.send({ action: 'hideAllText' });
  assert.deepEqual(ext.savedNames(), ['Account']);
  assert.deepEqual((await ext.list()).bars.map((bar) => bar.items[0].originalTitle), ['Account', 'Local']);

  const backup = await ext.send({ action: 'exportBackup' });
  assert.deepEqual(backup.entries, [{ url: 'https://same.example/', titles: ['Account', 'Local'] }]);
  await ext.send({ action: 'showText', bookmarkId: account });
  assert.deepEqual((await ext.list()).bars[1].items[0].originalTitle, 'Local');
  await ext.send({ action: 'showAllText' });
  assert.deepEqual([ext.node(account).title, ext.node(local).title], ['Account', 'Local']);
  assert.deepEqual(ext.stores.sync, {});
});

test('local names survive new bookmark ids and go to Chrome Sync once the bookmarks are synced', async () => {
  const ext = createExtension({ syncing: false });
  const [mail, news] = await barWith(ext, 'Mail', 'News');
  await ext.send({ action: 'hideAllText' });
  ext.user.update(mail, { url: 'https://news.example/' });
  ext.user.update(news, { url: 'https://mail.example/' });
  assert.deepEqual(itemsOf(await ext.list()).map((i) => i.originalTitle), ['News', 'Mail']);

  ext.user.remove(mail);
  ext.user.create({ parentId: '1', title: '', url: 'https://news.example/' });
  ext.user.update('1', { syncing: true });
  assert.deepEqual(itemsOf(await ext.list()).map((i) => i.originalTitle), ['Mail', 'News']);
  assert.deepEqual(ext.savedNames(), ['Mail', 'News']);
});

test('names an earlier version put into Chrome Sync for a local bar are still found and removed', async () => {
  const ext = createExtension({ syncing: true });
  const [mail, news] = await barWith(ext, 'Mail', 'News');
  await ext.send({ action: 'hideAllText' });
  ext.user.update('1', { syncing: false });
  ext.stores.local = {};
  assert.deepEqual(itemsOf(await ext.list()).map((i) => i.originalTitle), ['Mail', 'News']);
  await ext.send({ action: 'setTitle', bookmarkId: mail, title: 'Inbox' });
  assert.deepEqual(ext.savedNames(), ['News']);
  await ext.send({ action: 'showText', bookmarkId: news });
  assert.deepEqual(ext.stores.sync, {});
  assert.equal(itemsOf(await ext.list())[0].originalTitle, 'Inbox');
});

test('a backup for a local bar goes into the local storage', async () => {
  const source = createExtension({ syncing: false });
  await barWith(source, 'Mail', 'News');
  await source.send({ action: 'hideAllText' });
  const payload = await source.send({ action: 'exportBackup' });

  const target = createExtension({ syncing: false });
  for (const name of ['news', 'mail']) target.user.create({ parentId: '1', title: '', url: `https://${name}.example/` });
  const res = await target.send({ action: 'importBackup', payload });
  assert.deepEqual([res.imported, res.skipped, res.rejected], [2, 0, []]);
  assert.deepEqual(target.stores.sync, {});
  assert.deepEqual(itemsOf(await target.list()).map((i) => i.originalTitle), ['News', 'Mail']);
  assert.equal((await target.send({ action: 'importBackup', payload })).skipped, 2);
});

test('the name of a deleted local bookmark waits for its return or for clean up', async () => {
  const ext = createExtension({ syncing: false });
  const [mail, news] = await barWith(ext, 'Mail', 'News');
  await ext.send({ action: 'hideAllText' });
  ext.user.remove(mail);
  ext.user.remove(news);
  assert.deepEqual((await ext.list()).orphans.map((o) => o.names), [['Mail'], ['News']]);
  assert.deepEqual((await ext.send({ action: 'exportBackup' })).entries.map((e) => e.titles), [['Mail'], ['News']]);

  // Undo in the bookmark manager of Chrome creates the bookmark again.
  ext.user.create({ parentId: '1', title: '', url: 'https://mail.example/' });
  const { bars, orphans } = await ext.list();
  assert.equal(bars[0].items[0].originalTitle, 'Mail');
  assert.deepEqual(orphans.map((o) => o.names), [['News']]);
  assert.equal((await ext.send({ action: 'cleanupOrphans', keys: orphans.map((o) => o.key) })).removed, 1);
  assert.deepEqual(Object.values(ext.stores.local.bbm_local_titles).map((r) => r.t), ['Mail']);
});

// ---------- two devices ----------

test('a change that is still arriving from another device is not reported as a leftover', async () => {
  const other = createExtension();
  await barWith(other, 'Mail');
  await other.send({ action: 'hideAllText' });

  // The saved name arrives before the bookmark itself changes.
  const ext = createExtension({ sync: other.stores.sync });
  const [mail] = await barWith(ext, 'Mail');
  const before = await ext.list();
  assert.deepEqual(before.orphans, []);
  assert.equal((await ext.send({ action: 'cleanupOrphans', keys: Object.keys(ext.stores.sync) })).removed, 0);
  ext.user.update(mail, { title: '' });
  assert.equal(itemsOf(await ext.list())[0].originalTitle, 'Mail');

  ext.user.update(mail, { title: 'Renamed in Chrome' });
  assert.deepEqual((await ext.list()).orphans.map((o) => o.names), [['Mail']]);
});
