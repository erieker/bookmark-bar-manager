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
