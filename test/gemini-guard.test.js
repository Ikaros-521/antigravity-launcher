const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createGuard, kindOf } = require('../src/core/gemini-guard');

// Lines as Gemini's diagnostic log writes them (absl prefix, then file:line).
const L = {
  refresh: '20261230-155336.530 [q] [oauth_credential.cc :720] Refreshing access token',
  curlFail: '20261230-155348.626 [q] [curl_api.cc :192] Remapped curl code 28 to 86: [REDACTED:string:C***43]',
  failed: '20261230-155348.627 [q] [oauth_credential.cc :771] Failed to refresh access token. Transport error: 86',
  obtained: '20261230-155350.060 [q] [oauth_credential.cc :412] Received access token for \'user1\', fst=1, scopes=\'...\'',
  stored: '20261230-155350.313 [q] [oauth_credential.cc :915] Stored credential successfully for \'user1\'',
  cookieStart: '20261230-184346.408 [q] [oauth_credential.cc :948] Exchanging sign-in cookies',
  cookieFail: '20261230-184352.414 [q] [oauth_credential.cc :958] Failed to exchange cookies. Transport error: 86',
  cookieOk: '20261230-155359.461 [q] [oauth_credential.cc :981] Exchanged sign-in cookies, expires in 1798617832349ms',
  noise: '20261230-155359.161 [q] [ContentDownloadServiceImpl.swift performDownload(_:):213] ContentDownloadService: Downloading standard content',
};

test('kindOf tells token obtained / request wanted / cookie exchange / nothing', () => {
  assert.equal(kindOf(L.refresh), 'need');
  assert.equal(kindOf(L.curlFail), 'curl');
  assert.equal(kindOf(L.failed), 'need');
  assert.equal(kindOf(L.obtained), 'ok');
  assert.equal(kindOf(L.stored), 'ok');
  assert.equal(kindOf(L.cookieStart), 'cookie');
  assert.equal(kindOf(L.cookieFail), 'done');
  assert.equal(kindOf(L.cookieOk), 'done');
  assert.equal(kindOf('Exchanging authorization code'), 'need');
  assert.equal(kindOf('Failed to exchange auth code'), 'need');
  assert.equal(kindOf(L.noise), null);
});

// A guard wired to a fake controller: every request is recorded, the tun
// block lives in `core`, and the clock only moves when the test says so.
function harness(t, { enable = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agyguard-'));
  const core = { tun: { enable, stack: 'Mips', 'auto-route': true } };
  const calls = [];
  const logs = [];
  let clock = 1_000_000;
  const request = async (ctrl, method, p, body) => {
    calls.push({ method, p, body });
    if (method === 'GET') return { status: 200, json: { tun: core.tun }, text: '' };
    core.tun = body.tun;
    return { status: 204, json: null, text: '' };
  };
  const guard = createGuard({
    controller: { socketPath: '/fake.sock', secret: 'x', source: 'Clash Verge Rev' },
    request, logDir: dir, onLog: (level, k, p) => logs.push({ level, k, ...p }),
    pulseTimeoutMs: 45000, maxFails: 3, now: () => clock,
  });
  t.after(async () => { await guard.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const file = path.join(dir, 'diagnostic20261230-150343-10DC.log');
  const h = {
    dir, core, calls, logs, guard, file,
    append: (...lines) => fs.appendFileSync(file, lines.map(l => l + '\n').join('')),
    advance: ms => { clock += ms; },
    patches: () => calls.filter(c => c.method === 'PATCH').map(c => c.body.tun),
    keys: () => logs.map(l => l.k),
  };
  // A log that already exists when the guard starts is history; start with
  // one line of it so every later append counts as new.
  h.start = async () => { guard.start(); h.append(L.noise); await guard.tick(); };
  return h;
}

test('history is ignored; a token request switches TUN on, the token switches it off', async t => {
  const h = harness(t);
  h.append(L.refresh, L.curlFail, L.failed);
  await h.start();
  assert.equal(h.calls.length, 0, 'old failures from before the guard looked trigger nothing');

  h.append(L.refresh);
  await h.guard.tick();
  assert.equal(h.guard.state().pulsing, true);
  assert.deepEqual(h.patches(), [{ enable: true, stack: 'Mips', 'auto-route': true }]);
  assert.equal(h.keys().at(-1), 'log.guardOn');

  // Retries failing while TUN is still coming up keep the pulse going.
  h.advance(10_000);
  h.append(L.curlFail, L.failed);
  await h.guard.tick();
  assert.equal(h.guard.state().pulsing, true);
  assert.equal(h.patches().length, 1);

  h.advance(2000);
  // The real sequence: token, then about 3 s later the cookie exchange ends.
  h.append(L.obtained, L.stored);
  await h.guard.tick();
  assert.equal(h.guard.state().pulsing, true, 'TUN stays on for the cookie exchange that follows');
  h.advance(3000);
  h.append(L.cookieStart, L.cookieOk);
  await h.guard.tick();
  assert.equal(h.guard.state().pulsing, false);
  assert.deepEqual(h.patches().at(-1), { enable: false, stack: 'Mips', 'auto-route': true });
  assert.equal(h.keys().at(-1), 'log.guardOff');
  assert.equal(h.logs.at(-1).n, 15, 'pulse length in whole seconds');
});

test('after a token, TUN goes off by itself when no cookie exchange follows', async t => {
  const h = harness(t);
  await h.start();
  h.append(L.refresh);
  await h.guard.tick();
  h.append(L.obtained);
  await h.guard.tick();
  assert.equal(h.guard.state().pulsing, true);
  h.advance(11_999);
  await h.guard.tick();
  assert.equal(h.guard.state().pulsing, true, 'still inside the 12 s tail');
  h.advance(1);
  await h.guard.tick();
  assert.equal(h.guard.state().pulsing, false);
  assert.equal(h.keys().at(-1), 'log.guardOff', 'the token still counts as a success');
});

test('a cookie exchange that begins on its own starts nothing', async t => {
  const h = harness(t);
  await h.start();
  h.append(L.cookieStart, L.curlFail, L.cookieFail);
  await h.guard.tick();
  assert.equal(h.calls.length, 0, 'the in-flight request is doomed either way');
  // A refresh failure after it is still seen: the cookie context ends with
  // the exchange's result line.
  h.append(L.refresh, L.curlFail, L.failed);
  await h.guard.tick();
  assert.equal(h.guard.state().pulsing, true);
});

test('a half-written line waits for its newline', async t => {
  const h = harness(t);
  await h.start();
  h.append(L.refresh);
  await h.guard.tick();
  assert.equal(h.guard.state().pulsing, true);
  fs.appendFileSync(h.file, L.cookieOk.slice(0, 60));
  await h.guard.tick();
  assert.equal(h.guard.state().pulsing, true, 'incomplete line is not consumed');
  fs.appendFileSync(h.file, L.cookieOk.slice(60) + '\n');
  await h.guard.tick();
  assert.equal(h.guard.state().pulsing, true, 'a cookie result before any token does not end the pulse');
  fs.appendFileSync(h.file, L.obtained + '\n');
  await h.guard.tick();
  h.advance(12_000);
  await h.guard.tick();
  assert.equal(h.guard.state().pulsing, false);
});

test('a request that already succeeded in the same batch needs no TUN', async t => {
  const h = harness(t);
  await h.start();
  h.append(L.refresh, L.curlFail, L.obtained);
  await h.guard.tick();
  assert.equal(h.calls.length, 0);
});

test('TUN the user switched on is left alone', async t => {
  const h = harness(t, { enable: true });
  await h.start();
  h.append(L.refresh);
  await h.guard.tick();
  assert.equal(h.guard.state().pulsing, false);
  assert.equal(h.patches().length, 0);
  assert.deepEqual(h.keys(), ['log.guardTunWasOn']);
});

test('a pulse without a token is cut off, counted, and given up after maxFails', async t => {
  const h = harness(t);
  await h.start();
  h.append(L.refresh);
  await h.guard.tick();
  h.advance(45_001);
  await h.guard.tick();
  assert.equal(h.guard.state().pulsing, false);
  assert.equal(h.patches().at(-1).enable, false);
  assert.equal(h.keys().at(-1), 'log.guardFail');
  assert.equal(h.logs.at(-1).n, 45);

  for (let i = 2; i <= 3; i++) {
    h.append(L.refresh);
    await h.guard.tick();
    assert.equal(h.guard.state().pulsing, true, `pulse ${i}`);
    h.advance(45_001);
    await h.guard.tick();
  }
  assert.equal(h.keys().at(-1), 'log.guardGaveUp');
  // Nothing is switched any more until Gemini starts afresh.
  h.append(L.refresh, L.failed);
  await h.guard.tick();
  assert.equal(h.patches().length, 6, 'three pulses, on and off each');

  const fresh = path.join(h.dir, 'diagnostic20261230-170000-BEEF.log');
  fs.writeFileSync(fresh, L.refresh + '\n');
  await h.guard.tick();
  assert.equal(h.guard.state().pulsing, true, 'a new log file resets the count');
  assert.equal(h.patches().length, 7);
});

test('stop() switches a live pulse back off and ends the watch', async t => {
  const h = harness(t);
  await h.start();
  h.append(L.refresh);
  await h.guard.tick();
  assert.equal(h.guard.state().pulsing, true);
  await h.guard.stop();
  assert.equal(h.guard.state().pulsing, false);
  assert.equal(h.patches().at(-1).enable, false);
  h.append(L.refresh);
  await h.guard.tick();
  assert.equal(h.patches().length, 2, 'nothing happens after stop');
});

test('an unreachable controller is reported and counted, never left half done', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agyguard-'));
  const logs = [];
  const guard = createGuard({
    controller: { socketPath: '/fake.sock', source: 'Clash Verge Rev' },
    request: async () => { throw new Error('connect ENOENT /fake.sock'); },
    logDir: dir, onLog: (level, k, p) => logs.push({ level, k, ...p }), maxFails: 2,
  });
  t.after(async () => { await guard.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  guard.start();
  const file = path.join(dir, 'diagnostic1.log');
  fs.writeFileSync(file, L.noise + '\n');
  await guard.tick();
  fs.appendFileSync(file, L.failed + '\n');
  await guard.tick();
  fs.appendFileSync(file, L.failed + '\n');
  await guard.tick();
  assert.equal(guard.state().pulsing, false);
  assert.equal(guard.state().fails, 2);
  assert.deepEqual(logs.map(l => l.k), ['log.guardFail', 'log.guardGaveUp']);
  assert.equal(logs[0].why, 'connect ENOENT /fake.sock');
});
