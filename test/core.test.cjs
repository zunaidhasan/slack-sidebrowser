'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const store = require('../sb_store.cjs');
const lock = require('../sb_lock.cjs');
const search = require('../sb_search.cjs');
const blocker = require('../sb_blocker.cjs');
const tabs = require('../sb_tabs.cjs');
const updater = require('../sb_update.cjs');

function temporaryDirectory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slack-sidebrowser-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function pinFlowHarness(hasPin) {
  const main = fs.readFileSync(path.join(__dirname, '..', 'sb_main.js'), 'utf8');
  const start = main.indexOf('function unlockSuccess() {');
  const end = main.indexOf('\n// ===================== SECRET PHRASE TRIGGER', start);
  assert.ok(start >= 0 && end > start, 'PIN flow source exists');
  const windows = [];
  const timers = [];
  const logs = [];
  class FakeWindow {
    constructor() {
      this.handlers = {};
      this.destroyed = false;
      this.webContents = { once() {} };
      windows.push(this);
    }
    setMenu() {}
    on(name, callback) { this.handlers[name] = callback; }
    loadFile(_file, options) { this.mode = options.query.mode; return Promise.resolve(); }
    show() { this.visible = true; }
    focus() {}
    isDestroyed() { return this.destroyed; }
    close() {
      if (this.destroyed) return;
      this.destroyed = true;
      if (this.handlers.closed) this.handlers.closed();
    }
  }
  const prelude = `
    let unlockWin = null, unlockBusy = false, unlockResolve = null;
    let unlockMode = 'verify', forceSetPin = false, UNLOCKED = false;
    let minimized = false, manualHide = false;
    const PIN_FILE = 'sb_pin.json';
    const S = { parent: null };
    let storedPin = ${hasPin ? "'1234'" : 'null'};
    const pinStore = {
      read: () => storedPin ? { hash: 'stored' } : null,
      write: (_file, pin) => { storedPin = String(pin); return true; },
      verify: (_file, pin) => ({ ok: storedPin === String(pin) }),
    };
    function pinRead() { return pinStore.read(PIN_FILE); }
    function pinWrite(pin) { return pinStore.write(PIN_FILE, pin); }
    const ipcHandlers = {};
    const ipcMain = { handle: (channel, handler) => { ipcHandlers[channel] = handler; } };
    ${main.slice(start, end)}
    globalThis.pinTest = {
      changePin,
      unlockSuccess,
      submitPin: (pin) => ipcHandlers['sb-pin-submit']({}, pin),
      currentPin: () => storedPin,
      state: () => ({ unlockBusy, forceSetPin }),
    };
  `;
  const sandbox = {
    BrowserWindow: FakeWindow,
    MOD_DIR: 'C:\\mock\\slack-browser',
    fs: { existsSync: () => hasPin },
    path,
    isSelfDMActive: async () => true,
    log(...args) { logs.push(args.join(' ')); },
    sendStatus() {},
    setTimeout(callback) { timers.push(callback); return timers.length; },
  };
  vm.runInNewContext(prelude, sandbox);
  return { api: sandbox.pinTest, windows, timers, logs };
}

test('profiles isolate their partitions and validate home URLs', (t) => {
  const dir = temporaryDirectory(t);
  store.setDir(dir);

  const profiles = store.listProfiles();
  assert.deepEqual(profiles.map((profile) => profile.id), ['work', 'personal', 'research']);
  assert.equal(store.partitionFor('research'), 'persist:slack-embedded-browser-research');
  assert.equal(store.setProfileHome('work', 'file:///secret'), null);
  assert.equal(store.setProfileHome('work', 'https://example.com').home, 'https://example.com/');
  assert.equal(store.addProfile({ name: 'Unsafe', home: 'file:///secret' }), null);
  assert.equal(store.addProfile({ name: 'Docs', home: 'https://docs.example' }).home, 'https://docs.example/');
  assert.equal(store.setActiveProfile('research'), 'research');
});

test('invalid saved profile home URLs fall back to the default', (t) => {
  const dir = temporaryDirectory(t);
  store.setDir(dir);
  fs.writeFileSync(path.join(dir, 'sb_ui.json'), JSON.stringify({
    profiles: [{ id: 'custom', name: 'Custom', home: 'file:///secret' }],
    activeProfile: 'custom',
  }));

  assert.equal(store.getProfile('custom').home, store.DEFAULT_HOME);
  assert.equal(store.getActiveProfileId(), 'custom');
});

test('legacy bookmarks migrate into Personal and bookmark caps are enforced', (t) => {
  const dir = temporaryDirectory(t);
  store.setDir(dir);
  fs.writeFileSync(path.join(dir, 'sb_bookmarks.json'), JSON.stringify([{ url: 'https://legacy.example', title: 'Legacy' }]));

  store.listProfiles();
  assert.equal(store.listBookmarks('personal')[0].url, 'https://legacy.example');
  for (let i = 0; i < store.MAX_BOOKMARKS + 3; i++) {
    store.addBookmark('https://example.test/' + i, 'Page ' + i, 'work');
  }
  assert.equal(store.listBookmarks('work').length, store.MAX_BOOKMARKS);
  assert.equal(store.listBookmarks('personal').length, 1);
});

test('removing a profile never removes the last profile', (t) => {
  const dir = temporaryDirectory(t);
  store.setDir(dir);
  store.listProfiles();
  for (const profile of store.listProfiles()) store.removeProfile(profile.id);
  assert.equal(store.listProfiles().length, 1);
});

test('history and downloads retain bounded, updateable per-profile records', (t) => {
  const dir = temporaryDirectory(t);
  store.setDir(dir);
  store.listProfiles();
  for (let i = 0; i < store.MAX_HISTORY + 2; i++) {
    store.addHistory('https://history.example/' + i, 'History ' + i, 'work');
  }
  assert.equal(store.listHistory('work').length, store.MAX_HISTORY);

  store.addDownload({ id: 'download-1', url: 'https://files.example/a.zip', state: 'progressing' }, 'work');
  store.updateDownload('download-1', { state: 'completed', bytes: 42 }, 'work');
  assert.equal(store.listDownloads('work')[0].state, 'completed');
  assert.equal(store.listDownloads('personal').length, 0);
});

test('PIN storage uses scrypt and upgrades legacy SHA-256 records', (t) => {
  const dir = temporaryDirectory(t);
  const file = path.join(dir, 'sb_pin.json');
  assert.equal(lock.write(file, '1234'), true);
  assert.equal(lock.read(file).algorithm, 'scrypt');
  assert.equal(lock.write(file, '4321'), true);
  assert.equal(lock.verify(file, '4321').ok, true);
  assert.equal(lock.verify(file, 'wrong').ok, false);

  const legacyPin = '5678';
  fs.writeFileSync(file, JSON.stringify({
    hash: crypto.createHash('sha256').update(legacyPin).digest('hex'),
    set: new Date().toISOString(),
  }));
  const verified = lock.verify(file, legacyPin);
  assert.equal(verified.ok, true);
  assert.equal(verified.migrated, true);
  assert.equal(lock.read(file).algorithm, 'scrypt');
});

test('PIN setup opens a set dialog and PIN changes verify before setting a replacement', async () => {
  const setup = pinFlowHarness(false);
  assert.equal((await setup.api.changePin()).ok, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(setup.windows.map((win) => win.mode), ['set'], JSON.stringify({ state: setup.api.state(), logs: setup.logs }));
  setup.windows[0].close();
  assert.equal(setup.api.state().forceSetPin, false);

  const change = pinFlowHarness(true);
  assert.equal((await change.api.changePin()).ok, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(change.windows.map((win) => win.mode), ['verify']);
  const wrongPin = await change.api.submitPin('wrong');
  assert.equal(wrongPin.ok, false);
  assert.equal(wrongPin.msg, 'Wrong PIN.');
  assert.equal((await change.api.submitPin('1234')).ok, true);
  change.timers.shift()();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(change.windows.map((win) => win.mode), ['verify', 'set']);
  assert.equal(change.api.state().forceSetPin, true);
  assert.equal((await change.api.submitPin('5678')).ok, true);
  assert.equal(change.api.currentPin(), '5678');
  change.windows[1].close();
  assert.equal(change.api.state().forceSetPin, false);
});

test('tab registry owns active tab state and monotonically unique IDs', () => {
  const registry = tabs.createRegistry();
  const first = { id: registry.nextId() };
  const second = { id: registry.nextId() };
  assert.equal(first.id, 't1');
  assert.equal(registry.add(first), true);
  assert.equal(registry.add(second), true);
  assert.equal(registry.add(first), false);
  registry.all().pop();
  assert.equal(registry.all().length, 2);
  assert.equal(registry.setActive(second.id), second.id);
  assert.equal(registry.find(second.id), second);
  assert.deepEqual(registry.remove(second.id), { tab: second, index: 1 });
  assert.equal(registry.activeId(), null);
  assert.equal(registry.nextId(), 't3');
  registry.clear();
  assert.deepEqual(registry.all(), []);
});

test('updater hashes binary payloads byte-for-byte and normalizes source newlines', (t) => {
  const dir = temporaryDirectory(t);
  const binary = path.join(dir, 'app.new.asar');
  const bytes = Buffer.from([0xff, 0x00, 0x80, 0x0d, 0x0a]);
  fs.writeFileSync(binary, bytes);
  assert.equal(updater.hashFile(binary), crypto.createHash('sha256').update(bytes).digest('hex'));

  const windowsText = path.join(dir, 'source.cjs');
  const unixText = path.join(dir, 'source-copy.cjs');
  fs.writeFileSync(windowsText, 'line one\r\nline two\r\n');
  fs.writeFileSync(unixText, 'line one\nline two\n');
  assert.equal(updater.hashFile(windowsText), updater.hashFile(unixText));
  assert.equal(updater.REPO, 'zunaidhasan/slack-sidebrowser');
});

test('updater quotes user paths and allows Slack restart for its installer fallback', () => {
  const command = updater.buildInstallerCommand(
    'C:\\Users\\Win 11\\AppData\\Local\\Temp\\sb-install.ps1',
    'C:\\Users\\Win 11\\.slack-browser'
  );
  assert.match(command, /-File "C:\\Users\\Win 11\\AppData\\Local\\Temp\\sb-install\.ps1"/);
  assert.match(command, /-HomeDir "C:\\Users\\Win 11\\\.slack-browser" -AllowSlackRestart/);
});

test('secret phrase editor saves through the preload bridge', async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'sb_phrase.html'), 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(script, 'phrase editor script exists');
  const elements = new Map();
  for (const id of ['cur', 'phrase', 'err', 'go']) {
    elements.set(id, {
      value: id === 'phrase' ? 'new secret phrase' : '',
      textContent: '',
      listeners: {},
      addEventListener(event, callback) { this.listeners[event] = callback; },
      focus() {},
    });
  }
  let savedPhrase = '';
  let closed = false;
  const window = {
    sb: {
      phraseGet: async () => 'old secret phrase',
      phraseSet: async (phrase) => { savedPhrase = phrase; return { ok: true }; },
    },
    close() { closed = true; },
  };
  vm.runInNewContext(script[1], {
    window,
    document: { getElementById: (id) => elements.get(id) },
    addEventListener() {},
  });
  await Promise.resolve();
  await elements.get('go').listeners.click();
  assert.equal(savedPhrase, 'new secret phrase');
  assert.equal(closed, true);
});

test('secret phrase changes are applied to the active Slack renderer immediately', async () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'sb_main.js'), 'utf8');
  const start = main.indexOf('async function syncPhraseToSlack(phrase) {');
  const end = main.indexOf('\nlet phraseBusy', start);
  assert.ok(start >= 0 && end > start, 'phrase sync source exists');
  const scripts = [];
  const sandbox = {
    S: { parent: { webContents: { isDestroyed: () => false, executeJavaScript: (script) => { scripts.push(script); return Promise.resolve(); } } } },
    getLiveWebContents: (owner) => owner && owner.webContents,
    log() {},
  };
  await vm.runInNewContext(`(async () => { ${main.slice(start, end)}; globalThis.syncPhrase = syncPhraseToSlack; })()`, sandbox);
  await sandbox.syncPhrase('my "updated" phrase');
  assert.deepEqual(scripts, ['window.__sbPhraseText = "my \\"updated\\" phrase";']);
});

test('PIN and secret phrase actions live in the toolbar menu, not Settings', () => {
  const toolbar = fs.readFileSync(path.join(__dirname, '..', 'sb_toolbar.html'), 'utf8');
  const settings = fs.readFileSync(path.join(__dirname, '..', 'sb_settings.html'), 'utf8');
  assert.match(toolbar, /id="m-pin"[^>]*>[\s\S]*?Set \/ change PIN/);
  assert.match(toolbar, /id="m-phrase"[^>]*>[\s\S]*?Change secret phrase/);
  assert.match(toolbar, /runMenuAction\('sb-change-pin'/);
  assert.match(toolbar, /runMenuAction\('sb-change-phrase'/);
  assert.match(toolbar, /window\.sbInvoke/);
  assert.doesNotMatch(settings, /id="b-pin"|id="b-phrase"/);
  assert.doesNotMatch(settings, /b-upd|sb-update-check/);
  const updateHandler = toolbar.match(/getElementById\('m-upd'\)\.addEventListener\('click', \(\) => \{([\s\S]*?)\n  \}\);/);
  assert.ok(updateHandler);
  assert.match(updateHandler[1], /confirm\(/);
  assert.match(updateHandler[1], /send\('sb-update-check'\)/);
});

test('status delivery supports BrowserView owners and skips destroyed webContents', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'sb_main.js'), 'utf8');
  const start = main.indexOf('function getLiveWebContents(owner) {');
  const end = main.indexOf('\nfunction normalizedVersion', start);
  assert.ok(start >= 0 && end > start, 'status delivery source exists');
  const sandbox = { log() {} };
  vm.runInNewContext(`
    const sent = [];
    let S, settingsWin;
    ${main.slice(start, end)}
    globalThis.statusTest = {
      run(toolbar, settings) {
        S = { toolbar };
        settingsWin = settings;
        sendStatus('ready', 'ok');
      },
      sent,
    };
  `, sandbox);

  const sent = [];
  const toolbar = { webContents: { isDestroyed: () => false, send: (...args) => sent.push(['toolbar', ...args]) } };
  const settings = { webContents: { isDestroyed: () => false, send: (...args) => sent.push(['settings', ...args]) } };
  sandbox.statusTest.run(toolbar, settings);
  sandbox.statusTest.run({ webContents: { isDestroyed: () => true, send() { assert.fail('destroyed webContents must not receive status'); } } }, null);
  assert.deepEqual(sent.map(([owner]) => owner), ['toolbar', 'settings']);
});

test('fuzzy search ranks exact and prefix matches before subsequences', () => {
  const items = [
    { title: 'Research notes', url: 'https://example.com' },
    { title: 'Search', url: 'https://search.example' },
    { title: 'Read this', url: 'https://example.com' },
  ];
  assert.deepEqual(search.filterItems(items, 'search').slice(0, 2), [items[1], items[0]]);
  assert.equal(search.score(items[0], 'rsearch') >= 0, true);
  assert.equal(search.score(items[2], 'xyz'), -1);
});

test('blocker honors network rules and exceptions', (t) => {
  const dir = temporaryDirectory(t);
  const list = path.join(dir, 'rules.txt');
  fs.writeFileSync(list, '||ads.example^\n@@||ads.example/allow^\n');
  blocker.loadList(list);
  assert.equal(blocker.shouldBlock('https://ads.example/banner'), true);
  assert.equal(blocker.shouldBlock('https://ads.example/allow/image'), false);
  blocker.setEnabled(false);
  assert.equal(blocker.shouldBlock('https://ads.example/banner'), false);
  blocker.setEnabled(true);
});
