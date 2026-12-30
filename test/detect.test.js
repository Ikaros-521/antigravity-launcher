const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const detect = require('../src/core/detect');

// The tests that build .app bundles only mean something on macOS.
const mac = { skip: process.platform !== 'darwin' };

function appDirectory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-detect-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A minimal .app bundle: the Info.plist plus the executable it names.
function makeBundle(root, name, { id, exec = 'Gemini', version = '1.2.3', withExec = true } = {}) {
  const app = path.join(root, name);
  fs.mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true });
  fs.writeFileSync(path.join(app, 'Contents', 'Info.plist'), [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<plist version="1.0"><dict>',
    `  <key>CFBundleExecutable</key><string>${exec}</string>`,
    `  <key>CFBundleIdentifier</key><string>${id}</string>`,
    `  <key>CFBundleShortVersionString</key><string>${version}</string>`,
    '</dict></plist>',
    '',
  ].join('\n'));
  if (withExec) fs.writeFileSync(path.join(app, 'Contents', 'MacOS', exec), '#!/bin/sh\n');
  return app;
}

const execOf = app => {
  const plist = fs.readFileSync(path.join(app, 'Contents', 'Info.plist'), 'utf8');
  return path.join(app, 'Contents', 'MacOS', plist.match(/<string>([^<]+)<\/string>/)[1]);
};

test('geminiMacCandidates keeps only bundles that carry the real executable and nothing named like a wrapper', mac, t => {
  const dir = appDirectory(t);
  const real = makeBundle(dir, 'Gemini.app', { id: detect.GEMINI_BUNDLE_ID });
  const renamed = makeBundle(dir, 'Gemini 2.app', { id: detect.GEMINI_BUNDLE_ID, exec: 'Gemini 2' });
  const wrapper = makeBundle(dir, 'Gemini Notes.app', { id: 'com.example.wrapper' });
  const helper = makeBundle(dir, 'GeminiAppLauncher.app', { id: detect.GEMINI_BUNDLE_ID, exec: 'GeminiAppLauncher' });
  const broken = makeBundle(dir, 'Gemini Broken.app', { id: detect.GEMINI_BUNDLE_ID, withExec: false });

  assert.deepEqual(detect.geminiMacCandidates([dir]).sort(), [execOf(real), execOf(renamed)].sort());
  for (const app of [wrapper, helper, broken]) {
    assert.equal(detect.geminiMacCandidates([dir]).includes(execOf(app)), false, path.basename(app));
  }
  // A missing directory is simply not scanned.
  assert.deepEqual(detect.geminiMacCandidates([path.join(dir, 'nope')]), []);
});

test('the Antigravity and Gemini scans never pick up each other\'s client', mac, t => {
  const dir = appDirectory(t);
  // Antigravity.app is trusted by its exact name even without the language
  // server; the Gemini bundle must not pass the Antigravity name filter, and
  // Antigravity must not pass the Gemini bundle-id check.
  const antigravity = makeBundle(dir, 'Antigravity.app', { id: 'com.google.antigravity', exec: 'Antigravity' });
  const gemini = makeBundle(dir, 'Gemini.app', { id: detect.GEMINI_BUNDLE_ID });

  assert.deepEqual(detect.macCandidates([dir]), [execOf(antigravity)]);
  assert.deepEqual(detect.geminiMacCandidates([dir]), [execOf(gemini)]);
});

test('packGemini reports the bundle version next to the resolved path', mac, t => {
  const dir = appDirectory(t);
  const exec = execOf(makeBundle(dir, 'Gemini.app', { id: detect.GEMINI_BUNDLE_ID, version: '9.8.7' }));

  assert.deepEqual(detect.packGemini(exec, 'saved'), {
    found: true,
    kind: 'gemini',
    path: fs.realpathSync(exec),
    source: 'saved',
    processName: 'Gemini',
    version: '9.8.7',
  });
  // Outside any bundle there is no plist to read, which is not an error.
  assert.equal(detect.packGemini(process.execPath, 'saved').version, null);
});

test('isGeminiCandidate refuses the launcher helper that ships inside the bundle', mac, t => {
  const dir = appDirectory(t);
  const app = makeBundle(dir, 'Gemini.app', { id: detect.GEMINI_BUNDLE_ID });
  const helperDir = path.join(app, 'Contents', 'Helpers', 'GeminiAppLauncher.app', 'Contents', 'MacOS');
  fs.mkdirSync(helperDir, { recursive: true });
  const helper = path.join(helperDir, 'GeminiAppLauncher');
  fs.writeFileSync(helper, '#!/bin/sh\n');

  assert.equal(detect.isGeminiCandidate(execOf(app)), true);
  assert.equal(detect.isGeminiCandidate(helper), false);
  assert.equal(detect.isGeminiCandidate(path.join(dir, 'missing')), false);
  assert.equal(detect.isGeminiCandidate(null), false);
});

test('isGeminiBundle is decided by the bundle identifier alone', mac, t => {
  const dir = appDirectory(t);
  assert.equal(detect.isGeminiBundle(makeBundle(dir, 'Gemini.app', { id: detect.GEMINI_BUNDLE_ID })), true);
  assert.equal(detect.isGeminiBundle(makeBundle(dir, 'Gemini Other.app', { id: 'com.example.gemini' })), false);
  assert.equal(detect.isGeminiBundle(path.join(dir, 'NoPlist.app')), false);
});

test('geminiWinCandidates puts the per-user Google install first and stays well-formed without env', () => {
  const exe = 'Gemini.exe';
  const full = detect.geminiWinCandidates({ LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, exe);
  assert.equal(full[0], path.join('C:\\Users\\u\\AppData\\Local', 'Google', 'Gemini', exe));
  assert.equal(full.length, 4);
  assert.ok(full.every(p => p.endsWith(exe) && !p.includes('undefined')));

  const bare = detect.geminiWinCandidates({}, exe);
  assert.equal(bare[0], path.join('Google', 'Gemini', exe));
  assert.equal(bare[2], path.join('C:\\Program Files', 'Google', 'Gemini', exe));
});

test('cliCandidates includes the agy bundled with Gemini.app on macOS only', () => {
  const env = { HOME: '/Users/u', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' };
  const mac = detect.cliCandidates({ platform: 'darwin', env });
  assert.ok(mac.includes(path.join('/Applications', 'Gemini.app', 'Contents', 'Helpers', detect.CLI_EXE)));
  assert.ok(mac.includes(path.join('/Users/u', 'Applications', 'Gemini.app', 'Contents', 'Helpers', detect.CLI_EXE)));
  // A standalone install still wins: the bundled copy is only a fallback.
  const rank = prefix => mac.findIndex(c => c.startsWith(prefix));
  assert.ok(rank(path.join('/Applications', 'Gemini.app')) > rank(path.join(env.LOCALAPPDATA, 'agy', 'bin')));

  for (const other of ['linux', 'win32']) {
    assert.equal(detect.cliCandidates({ platform: other, env }).some(p => p.includes('Gemini.app')), false, other);
  }
});
