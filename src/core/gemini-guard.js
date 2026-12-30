// Watches Gemini's diagnostic log and lends it TUN for the moments its
// direct curl has to reach Google: a sign-in, the token refresh it forces at
// every start and the ~50-min renewal. When one of those begins — or has
// already died on the direct connection — TUN is switched on through the
// proxy client's controller and switched back off as soon as a token arrives.
// Nothing else about the proxy client is touched, and a TUN the user switched
// on themselves is left alone.
const fs = require('fs');
const path = require('path');

// absl lines from the OAuth code, matched against the file:line form the
// diagnostic log uses. Right after every token Gemini also exchanges its
// sign-in cookies over the same direct curl, about 3 s later, and unlike the
// refresh that request is not retried when the network changes — so TUN has
// to still be on when it starts. A cookie exchange that begins on its own
// cannot be rescued at all: the in-flight request is doomed by the time TUN
// is up, so those lines never start a pulse.
const OK = /Received access token|Received refresh token|Stored credential successfully/;
const DONE = /Exchanged sign-in cookies|Failed to exchange cookies/;
const COOKIE = /Exchanging sign-in cookies/;
const NEED = /Refreshing access token|Exchanging authorization code|Failed to refresh access token|Failed to obtain access token|Failed to exchange auth code/;
const CURL_FAIL = /Remapped curl code \d+ to 86/;
function kindOf(line) {
  if (OK.test(line)) return 'ok';
  if (DONE.test(line)) return 'done';
  if (COOKIE.test(line)) return 'cookie';
  if (NEED.test(line)) return 'need';
  if (CURL_FAIL.test(line)) return 'curl';
  return null;
}

function createGuard({
  controller, request, logDir, onLog = () => {},
  pollMs = 4000, fastMs = 700, pulseTimeoutMs = 45000, tailMs = 12000, maxFails = 3, now = Date.now,
}) {
  let timer = null, file = null, offset = 0, pulse = null, fails = 0, stopped = true, busy = false;
  // True from "Exchanging sign-in cookies" until its result line, so the curl
  // failure in between is attributed to the exchange and not to a refresh.
  let cookiePending = false;

  const newest = () => {
    let best = null;
    for (const f of fs.readdirSync(logDir)) {
      if (!/^diagnostic.*\.log$/.test(f)) continue;
      const p = path.join(logDir, f);
      let m;
      try { m = fs.statSync(p).mtimeMs; } catch { continue; }
      if (!best || m > best.m) best = { p, m };
    }
    return best ? best.p : null;
  };

  // Complete lines appended since the last call. A file seen for the first
  // time is read from its end — old failures must not trigger anything — but
  // a file that replaced another one (Gemini restarted) is read from the top.
  const readNew = () => {
    let p;
    try { p = newest(); } catch { return []; }
    if (!p) return [];
    if (p !== file) {
      offset = file === null ? fs.statSync(p).size : 0;
      file = p;
      fails = 0;
    }
    const size = fs.statSync(p).size;
    if (size < offset) offset = 0;
    if (size === offset) return [];
    const fd = fs.openSync(p, 'r');
    const buf = Buffer.alloc(size - offset);
    try { fs.readSync(fd, buf, 0, buf.length, offset); } finally { fs.closeSync(fd); }
    const text = buf.toString('utf8');
    const cut = text.lastIndexOf('\n');
    if (cut < 0) return []; // the last line is still being written
    offset += Buffer.byteLength(text.slice(0, cut + 1));
    return text.slice(0, cut + 1).split('\n').filter(Boolean);
  };

  const patchTun = (enable, tun) => request(controller, 'PATCH', '/configs', { tun: { ...tun, enable } });
  const schedule = ms => {
    clearInterval(timer);
    timer = setInterval(() => { tick(); }, ms);
  };

  async function startPulse() {
    const r = await request(controller, 'GET', '/configs', undefined, 3000);
    const tun = r.json && r.json.tun;
    if (!tun) throw new Error('controller reports no tun section');
    if (tun.enable) { onLog('sys', 'log.guardTunWasOn'); return; }
    await patchTun(true, tun);
    pulse = { at: now(), okAt: undefined, tun };
    onLog('ok', 'log.guardOn', { client: controller.source });
    schedule(fastMs);
  }

  // TUN goes back off however the pulse ended. The PATCH is retried because
  // leaving it on is the one outcome the user would have to fix by hand.
  async function finish(ok) {
    const p = pulse;
    pulse = null;
    schedule(pollMs);
    if (!p) return;
    const secs = Math.max(1, Math.round((now() - p.at) / 1000));
    let err = null;
    for (let i = 0; i < 3; i++) {
      try { await patchTun(false, p.tun); err = null; break; } catch (e) { err = e; await new Promise(r => setTimeout(r, 500)); }
    }
    if (err) { onLog('err', 'log.guardRestoreFail', { msg: err.message }); return; }
    if (ok) { fails = 0; onLog('ok', 'log.guardOff', { n: secs }); }
    else { fails++; onLog('warn', fails >= maxFails ? 'log.guardGaveUp' : 'log.guardFail', { n: secs, fails }); }
  }

  // One pass over what Gemini wrote since last time. Resolves once any TUN
  // switch it caused has been carried out, so callers (and tests) can await it.
  async function tick() {
    if (stopped || busy) return;
    busy = true;
    try {
      const lines = readNew();
      const marks = [];
      for (const l of lines) {
        const k = kindOf(l);
        if (!k) continue;
        if (k === 'cookie') { cookiePending = true; continue; }
        if (k === 'curl') { if (cookiePending) continue; marks.push('need'); continue; }
        cookiePending = false;
        marks.push(k);
      }
      if (pulse) {
        // The token is in hand: TUN stays on only until the cookie exchange
        // that follows has ended — or a little longer when none is coming.
        if (pulse.okAt === undefined && marks.includes('ok')) pulse.okAt = now();
        if (pulse.okAt !== undefined) {
          const afterOk = marks.slice(marks.indexOf('ok') + 1);
          if (afterOk.includes('done') || now() - pulse.okAt >= tailMs) await finish(true);
        } else if (now() - pulse.at > pulseTimeoutMs) {
          // Nothing came of the pulse: off it goes.
          await finish(false);
        }
      } else if (marks[marks.length - 1] === 'need' && fails < maxFails) {
        // Only an unanswered request counts: a "need" that a later "ok" in
        // the same batch already satisfied needs nothing.
        await startPulse();
      }
    } catch (err) {
      // The controller could not be reached or refused; a pulse that did get
      // as far as switching TUN on is wound down first.
      if (pulse) await finish(false).catch(() => {});
      fails++;
      onLog('warn', fails >= maxFails ? 'log.guardGaveUp' : 'log.guardFail', { n: 0, fails, why: err.message });
    } finally {
      busy = false;
    }
  }

  function start() {
    stopped = false; file = null; offset = 0; fails = 0;
    schedule(pollMs);
  }

  // Resolves once TUN is back off (when it was on).
  async function stop() {
    stopped = true;
    clearInterval(timer);
    timer = null;
    if (!pulse) return;
    const p = pulse;
    pulse = null;
    try { await patchTun(false, p.tun); } catch (err) { onLog('err', 'log.guardRestoreFail', { msg: err.message }); }
  }

  return { start, stop, tick, state: () => ({ pulsing: !!pulse, fails, file }) };
}

module.exports = { createGuard, kindOf, OK, DONE, COOKIE, NEED, CURL_FAIL };
