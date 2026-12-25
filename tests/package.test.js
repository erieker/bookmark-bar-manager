// Run with: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./fake-chrome.js');

const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const manifest = JSON.parse(read('manifest.json'));
const locales = { de: JSON.parse(read('_locales/de/messages.json')), en: JSON.parse(read('_locales/en/messages.json')) };
const sources = ['background.js', 'options.js', 'popup.js', 'options.html', 'popup.html'].map(read).join('\n');

test('German and English have the same texts and placeholders', () => {
  assert.deepEqual(Object.keys(locales.de), Object.keys(locales.en));
  for (const key of Object.keys(locales.en)) {
    const holes = (lang) => [...new Set(locales[lang][key].message.match(/\$\d/g) || [])].sort();
    assert.deepEqual(holes('de'), holes('en'), key);
    assert.notEqual(locales.de[key].message.trim(), '', key);
  }
});

test('every text used in the code exists, and every text is used', () => {
  const used = new Set();
  for (const m of sources.matchAll(/data-i18n(?:-[a-z-]+)?="([A-Za-z0-9]+)"/g)) used.add(m[1]);
  for (const m of sources.matchAll(/\bt\('([A-Za-z0-9]+)'/g)) used.add(m[1]);
  assert.deepEqual([...used].filter((key) => !locales.en[key]), []);
  const manifestText = JSON.stringify(manifest);
  const unused = Object.keys(locales.en).filter((key) =>
    !sources.includes(`'${key}'`) && !sources.includes(`"${key}"`) && !manifestText.includes(`__MSG_${key}__`));
  assert.deepEqual(unused, []);
});

test('default shortcuts avoid keys Chrome keeps for itself', () => {
  // Alt+Shift+B focuses the bookmarks bar, Alt+Shift+T the toolbar, Alt+Shift+I opens feedback, Alt+Shift+A focuses dialogs.
  const reserved = ['Alt+Shift+B', 'Alt+Shift+T', 'Alt+Shift+I', 'Alt+Shift+A'];
  const keys = Object.values(manifest.commands).map((c) => c.suggested_key.default);
  assert.deepEqual(keys.filter((k) => reserved.includes(k)), []);
  assert.equal(new Set(keys).size, keys.length);
});

test('the version is the same everywhere', () => {
  for (const file of ['background.js', 'options.js', 'popup.js']) assert.ok(read(file).includes(`// Version: ${manifest.version}\n`), file);
  for (const file of ['options.html', 'popup.html']) assert.ok(read(file).includes(`>v${manifest.version}<`), file);
  assert.ok(read('CHROMEWEBSTORE.md').includes(`| ${manifest.version} |`));
});

test('the privacy texts name the page load at GitHub in both languages', () => {
  for (const file of ['PRIVACY.md', 'docs/privacy.html']) {
    const text = read(file);
    assert.match(text, /IP-Adresse/, file);
    assert.match(text, /IP address/, file);
    assert.doesNotMatch(text, /oder von Drittanbietern auf/, file);
    assert.doesNotMatch(text, /never connects to developer or third-party/, file);
  }
});

test('the English texts do not use German button names', () => {
  const english = [read('PRIVACY.md').split('## English')[1], read('docs/privacy.html').split('<section lang="en">')[1], read('CHROMEWEBSTORE.md')];
  for (const text of english) assert.doesNotMatch(text, /Alle einblenden|Aufräumen/);
});

test('the package contains every file the extension needs, and nothing that is missing', () => {
  const list = read('package-extension.ps1').match(/\$includeFiles = @\(([^)]*)\)/)[1].match(/[\w-]+\.\w+/g);
  const needed = ['manifest.json', manifest.background.service_worker, manifest.action.default_popup, manifest.options_ui.page];
  for (const page of ['popup.html', 'options.html']) needed.push(...[...read(page).matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]));
  assert.deepEqual(list.slice().sort(), needed.sort());
  for (const file of list) assert.ok(fs.existsSync(path.join(ROOT, file)), file);
});

test('the texts use one word per thing, no plurals in brackets and no jargon', () => {
  const jargon = {
    de: /\bTexte?\b|versteckt|\w\(\w{1,2}\)|icon-only|iconfrei|Extension-URL/i,
    en: /\btexts?\b|backed-up|\w\(\w{1,2}\)|icon-only|icon-free|extension URL/i
  };
  for (const [lang, pattern] of Object.entries(jargon)) {
    const hits = Object.entries(locales[lang]).filter(([, { message }]) => pattern.test(message));
    assert.deepEqual(hits.map(([key]) => key), [], lang);
  }
});

test('the filter and the buttons have different names, and the hints name the real buttons', () => {
  for (const lang of ['de', 'en']) {
    const text = (key) => locales[lang][key].message;
    assert.notEqual(text('filterAll'), text('showAllBtn'), lang);
    assert.equal(text('popupRestoreAll'), text('showAllBtn'), lang);
    assert.ok(text('noticeBody').includes(text('showAllBtn')), lang);
  }
  const { de, en } = locales;
  const german = ['PRIVACY.md', 'docs/privacy.html'].map((file) => read(file).split(/## English|<section lang="en">/));
  for (const key of ['showAllBtn', 'exportBtn', 'importBtn', 'cleanupBtn']) {
    for (const [deText, enText] of german) {
      assert.ok(deText.includes(`„${de[key].message}“`), key);
      assert.ok(enText.replace(/[“”]/g, '"').includes(`"${en[key].message}"`), key);
    }
  }
});

test('the texts in the HTML files match the English texts', () => {
  const plain = (s) => s.replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  for (const file of ['options.html', 'popup.html']) {
    for (const [, key, text] of read(file).matchAll(/data-i18n="(\w+)"[^>]*>([^<]*)</g)) {
      assert.equal(plain(text), locales.en[key].message, `${file} ${key}`);
    }
  }
});
