const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');
const Config = require('./core/config');
const detect = require('./core/detect');
const proxy = require('./core/proxy');
const launch = require('./core/launch');
const MLog = require('./core/mlog');
const { Market } = require('./core/market');
const { UpdateManager, RELEASES_PAGE_URL } = require('./core/updater');
const companionCdp = require('./core/companion-cdp');
const tun = require('./core/tun');
const { createGuard } = require('./core/gemini-guard');

let win = null;
let cfg = null;
let mlog = null;
let market = null;
let updater = null;
let lastBestProxy = null;
// The desktop clients this launcher started, one record per target:
// { pid, at, bootAt, verified }.
const launched = { desktop: null, gemini: null };
// Config keys are kept separate per target so an existing config.json keeps
// its remembered Antigravity record untouched.
const LAUNCHED_KEYS = { desktop: 'launchedDesktop', gemini: 'launchedGemini' };
const TARGET_KINDS = ['desktop', 'gemini', 'cli'];
let companion = null;
let lastCompanionStatus = null;
// The Gemini guard and the proxy client's controller it drives; the
// controller lookup is cached (undefined = not looked yet, null = none found).
let guard = null;
let guardController;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const bootTime = () => Date.now() - os.uptime() * 1000;

function forgetLaunched(kind) {
  launched[kind] = null;
  if (cfg.data[LAUNCHED_KEYS[kind]]) cfg.set({ [LAUNCHED_KEYS[kind]]: null });
}

// Is the running client the one this launcher started? A PID on its own is no
// proof — Windows reuses them readily — so a record restored from an earlier
// run is checked against the process's real start time before it is trusted.
// Elsewhere there is no cheap way to read that time, so the check falls back
// to "same boot", which at least rules out everything before a restart.
async function launchedPidAmong(kind, running) {
  const rec = launched[kind];
  if (!rec) return null;
  if (!running.some(r => r.pid === rec.pid)) { forgetLaunched(kind); return null; }
  if (!rec.verified) {
    let mine = false;
    if (process.platform === 'win32') {
      const startedAt = await launch.processStartEpoch(rec.pid);
      mine = launched[kind] === rec && startedAt !== null && Math.abs(startedAt - rec.at) < 15000;
    } else {
      mine = Math.abs(bootTime() - rec.bootAt) < 3600 * 1000;
    }
    if (!mine) { forgetLaunched(kind); return null; }
    rec.verified = true;
  }
  return rec.pid;
}

// One snapshot of "what is running", shared by the probe and the status poll
// so overlapping callers never read the process table twice at once.
let statusInFlight = null;
function processStatus() {
  if (!statusInFlight) {
    statusInFlight = (async () => {
      const list = await launch.listProcesses();
      const desktop = resolveTarget();
      const gemini = resolveGeminiTarget();
      const desktopRunning = launch.pickRunning(list, desktop.path);
      const geminiRunning = launch.pickRunning(list, gemini.path, detect.GEMINI_EXE);
      return {
        desktop: { running: desktopRunning, launchedPid: await launchedPidAmong('desktop', desktopRunning) },
        gemini: { running: geminiRunning, launchedPid: await launchedPidAmong('gemini', geminiRunning) },
        sessions: launch.pickCliSessions(list),
      };
    })().finally(() => { statusInFlight = null; });
  }
  return statusInFlight;
}

const APP_NAME = { en: 'Antigravity Launcher', zh: '反重力代理启动器' };

const emit = (channel, payload) => { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); };
// Logs travel as {k, p} so the renderer can translate them — and re-translate
// them if the language changes after they were written.
const log = (level, k, p) => emit('log', { level, k, p, ts: Date.now() });

function resolveTarget() {
  const saved = cfg.data.targetPath && detect.exists(cfg.data.targetPath)
    && detect.isTargetCandidate(cfg.data.targetPath) ? cfg.data.targetPath : null;
  return saved ? detect.pack(saved, 'saved') : detect.detect();
}

// Detection is re-run by the probe; the 4-second status poll only needs the
// path, so the result is kept until the next probe or manual choice. Without
// this, a machine that has no Gemini installed would run the mdfind fallback
// on every poll.
let geminiTargetCache = null;
function resolveGeminiTarget() {
  if (!geminiTargetCache) {
    const saved = cfg.data.geminiPath && detect.isGeminiCandidate(cfg.data.geminiPath) ? cfg.data.geminiPath : null;
    geminiTargetCache = saved ? detect.packGemini(saved, 'saved') : detect.detectGemini();
  }
  return geminiTargetCache;
}

// One resolver per launch target; the launch handler routes by kind.
function resolveTargetOf(kind) {
  if (kind === 'cli') return resolveCliTarget();
  return kind === 'gemini' ? resolveGeminiTarget() : resolveTarget();
}

function resolveCliTarget() {
  const saved = cfg.data.cliPath && detect.exists(cfg.data.cliPath) ? cfg.data.cliPath : null;
  return saved ? detect.packCli(saved, 'saved') : detect.detectCli();
}

const winState = () => ({
  maximized: win.isMaximized(),
  fullscreen: win.isFullScreen(),
  minimized: win.isMinimized(),
  visible: !win.isMinimized() && win.isVisible() && !win.isDestroyed(),
});

// Windows only lets the process that received the last input event take the
// foreground, so a double-clicked launcher — or the portable build's child
// process, which the stub spawns and never owns — can come up behind. The
// always-on-top toggle is the usual way to claim it without staying on top.
function bringToForeground() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  if (process.platform === 'win32') {
    win.setAlwaysOnTop(true);
    win.setAlwaysOnTop(false);
    win.moveTop();
  }
  win.focus();
}

function createWindow() {
  const isMac = process.platform === 'darwin';
  win = new BrowserWindow({
    width: 1300,
    height: 840,
    minWidth: 900,
    minHeight: 620,
    show: false,
    backgroundColor: '#0a0c0d',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    title: `${APP_NAME.en} · ${APP_NAME.zh}`,
    resizable: true,
    maximizable: true,
    fullscreenable: true,
    ...(isMac
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 20, y: 20 } }
      : { frame: false }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => {
    win.show();
    bringToForeground();
  });

  const pushState = () => emit('win-state', winState());
  const pushVisible = () => emit('visibility', winState());
  for (const ev of ['minimize', 'restore', 'show', 'hide', 'focus', 'blur']) win.on(ev, pushVisible);
  for (const ev of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) win.on(ev, pushState);

  // F11 toggles fullscreen; the menu bar is absent so nothing else claims it.
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') { e.preventDefault(); win.setFullScreen(!win.isFullScreen()); }
  });
}

// What the next desktop launch would pass, for the renderer's read-only
// preview. The verified best endpoint is preferred; before a scan has run the
// saved proxy URL is parsed directly, which yields the same host:port the
// flags need without touching the network.
const companionNeedsCdp = () => Boolean(cfg && (cfg.data.soundAlerts !== false || cfg.data.groupBadges !== false));

function previewLaunchArgs() {
  const ep = lastBestProxy || (cfg.data.proxyUrl ? proxy.parseProxyUrl(cfg.data.proxyUrl) : null);
  return launch.buildLaunchArgs(ep, {
    cdpDebug: Boolean(cfg.data.cdpDebug || companionNeedsCdp()),
    extraArgs: cfg.data.extraArgs,
  });
}

ipcMain.handle('boot', () => ({
  platform: process.platform,
  appVersion: app.getVersion(),
  config: cfg.data,
  launchArgs: previewLaunchArgs(),
  companion: lastCompanionStatus || companion?.getStatus() || null,
  name: APP_NAME,
  cliTarget: resolveCliTarget(),
  geminiTarget: resolveGeminiTarget(),
  // The directory an unset CH04 falls back to, so the card can say what
  // "default" actually means instead of leaving the user to guess.
  defaultWorkDir: launch.defaultWorkDir(),
  state: win ? winState() : { maximized: false, fullscreen: false, minimized: false, visible: true },
}));

// The macOS client does all of its OAuth over an embedded curl that connects
// directly — neither the env block nor the system proxy reaches it. That
// covers sign-in, the token refresh it forces at every start (reason=init)
// and the ~50-min renewal (same oauth_credential.cc:720 call), so a Gemini
// started without TUN has no access token and every request ends in
// "something went wrong"; with TUN off at a renewal the old token simply
// runs out about an hour after the start. In between, the system proxy
// carries the app and TUN can be off.
//
// Its other transports (Chromium net, NSURLSession, WKWebView) follow the
// macOS system proxy and nothing else, so an endpoint that was found by
// scanning ports or typed in by hand leaves them connecting directly.
function geminiMacHints() {
  if (process.platform !== 'darwin') return;
  log('warn', 'log.geminiTun');
  if (!proxy.macSystemProxy().length) log('warn', 'log.geminiSysProxy');
}

// The guard switches TUN on for exactly those moments through the proxy
// client's own controller (Clash Verge Rev is found automatically) and off
// again once Gemini has its token, so neither the start nor the hourly
// renewal needs a hand on the TUN switch. Off by default: it does flip a
// whole-machine setting, if only for seconds.
const GEMINI_LOG_DIR = () => path.join(os.homedir(), 'Library', 'Caches', 'com.google.GeminiMacOS', 'Logs');

async function ensureGuard() {
  if (process.platform !== 'darwin' || !cfg.data.geminiTunGuard) {
    if (guard) { void guard.stop(); guard = null; }
    return null;
  }
  if (guard) return guard;
  if (guardController === undefined) guardController = await tun.findController();
  if (!guardController) { log('warn', 'log.guardNoClient'); return null; }
  guard = createGuard({
    controller: guardController,
    request: tun.request,
    logDir: GEMINI_LOG_DIR(),
    onLog: (level, k, p) => log(level, k, p),
  });
  guard.start();
  log('ok', 'log.guardStarted', { client: guardController.source, v: guardController.version });
  return guard;
}

ipcMain.handle('set-gemini-tun-guard', async (e, on) => {
  cfg.set({ geminiTunGuard: !!on });
  log('ok', on ? 'log.guardEnabled' : 'log.guardDisabled');
  const g = await ensureGuard();
  return { enabled: cfg.data.geminiTunGuard, active: !!g };
});

ipcMain.handle('probe', async () => {
  geminiTargetCache = null;
  const out = {
    target: null, geminiTarget: null, cliTarget: null, proxyBest: null, results: [],
    desktop: { running: [], launchedPid: null }, gemini: { running: [], launchedPid: null }, sessions: [],
  };

  out.target = resolveTarget();
  log(out.target.found ? 'ok' : 'warn',
    out.target.found ? 'log.foundTarget' : 'log.noTarget',
    out.target.found ? { path: out.target.path, source: out.target.source } : undefined);

  out.geminiTarget = resolveGeminiTarget();
  log(out.geminiTarget.found ? 'ok' : 'warn',
    out.geminiTarget.found ? 'log.foundGemini' : 'log.noGemini',
    out.geminiTarget.found ? { path: out.geminiTarget.path, source: out.geminiTarget.source } : undefined);
  // geminiMacHints: why Gemini needs TUN (sign-in and token refresh), and
  // whether the app's other traffic can follow a proxy at all.
  if (out.geminiTarget.found) geminiMacHints();

  out.cliTarget = resolveCliTarget();
  log(out.cliTarget.found ? 'ok' : 'warn',
    out.cliTarget.found ? 'log.foundCli' : 'log.noCli',
    out.cliTarget.found ? { path: out.cliTarget.path, source: out.cliTarget.source } : undefined);

  const best = await proxy.scan(cfg.data.proxyUrl, r => {
    emit('probe:candidate', {
      host: r.host, port: r.port, scheme: r.scheme,
      endpoint: `${r.scheme}://${r.host}:${r.port}`,
      origin: r.origin, kind: r.kind, loginOk: r.loginOk, modelOk: r.modelOk, detail: r.detail,
    });
  });
  out.proxyBest = best.best;
  lastBestProxy = best.best;
  out.results = best.results;
  out.noProxy = launch.NO_PROXY_VALUE;
  log(best.best ? 'ok' : 'err', best.best ? 'log.proxyOk' : 'log.proxyNone',
    best.best && {
      ep: launch.redact(best.best), kind: best.best.kind,
      model: best.best.modelOk ? 'log.proxyOk.yes' : 'log.proxyOk.no',
    });

  const status = await processStatus();
  Object.assign(out, status);
  logRunning('desktop', status.desktop);
  logRunning('gemini', status.gemini);

  return out;
});

// CH03 narration for one desktop target: which instances are up and whether
// the launcher itself started them. The Gemini lines name their target, so a
// probe does not read as if the same line were logged twice.
function logRunning(kind, s) {
  const keys = kind === 'gemini'
    ? { launched: 'log.runningLaunchedGemini', stale: 'log.runningGemini', clean: 'log.cleanGemini' }
    : { launched: 'log.runningLaunched', stale: 'log.running', clean: 'log.clean' };
  if (s.launchedPid) {
    log('ok', keys.launched, { pid: s.launchedPid });
    return;
  }
  log(s.running.length ? 'warn' : 'ok', s.running.length ? keys.stale : keys.clean,
    s.running.length && { n: s.running.length, pids: s.running.map(r => r.pid).join(', ') });
}

// The pre-flight gate runs for both launch targets, so the scan → check →
// report sequence lives here once.
async function runPreflight(best) {
  emit('launch:stage', 'preflight');
  const check = await proxy.checkGoogle(best, {
    onAttempt: a => { if (!a.ok) log('warn', 'log.preflightTry', { n: a.attempt, reason: a.reason }); },
  });
  log(check.ok ? 'ok' : 'err', check.ok ? 'log.preflightOk' : 'log.preflightFail',
    check.ok ? { ep: launch.redact(best), status: check.status, ms: check.ms }
      : { ep: launch.redact(best), reason: check.reason });
  return check.ok;
}

ipcMain.handle('launch', async (e, { targetKind = 'desktop' } = {}) => {
  const kind = TARGET_KINDS.includes(targetKind) ? targetKind : 'desktop';
  const cli = kind === 'cli';
  const target = resolveTargetOf(kind);
  if (!target.found) {
    return { ok: false, errKey: cli ? 'err.noCli' : kind === 'gemini' ? 'err.noGemini' : 'err.noTarget' };
  }

  // Refusals that need no network come first, so a client that is already up
  // is reported at once instead of after a scan and a Google round trip.
  if (!cli) {
    const running = launch.pickRunning(await launch.listProcesses(), target.path);
    if (running.length) {
      return { ok: false, needsQuit: true, running, launchedPid: await launchedPidAmong(kind, running), errKey: 'err.stale' };
    }
  }

  const best = await proxy.scan(cfg.data.proxyUrl).then(r => r.best);
  if (!best) return { ok: false, errKey: 'err.noProxy' };
  lastBestProxy = best;

  if (cfg.data.preflight) {
    if (!(await runPreflight(best))) return { ok: false, errKey: 'err.googleUnreachable', reason: 'preflight' };
  } else {
    log('sys', 'log.preflightSkip');
  }
  emit('launch:stage', 'spawning');
  // Gemini on macOS keeps needing TUN at every start (forced token refresh);
  // the system-proxy line is about its remaining traffic.
  if (kind === 'gemini' && process.platform === 'darwin') geminiMacHints();

  if (cli) {
    log('ok', 'log.foundCli', { path: target.path, source: target.source });
    const before = new Set(launch.pickCliSessions(await launch.listProcesses()).map(s => s.pid));
    const res = launch.launchCli(best, target.path, { workDir: cfg.data.workDir });
    log('ok', 'log.launchedCli', { dir: res.dir, ep: launch.redact(best) });
    const { sessions, own } = await waitForNewSession(before);
    if (!own.length) log('warn', 'log.cliNotSeen');
    return { ok: true, cli: true, sessions, own, endpoint: launch.redact(best), kind: best.kind };
  }

  // CDP is a Chromium feature, so the session companion exists for the
  // Electron client only; the native Gemini shell has no DevTools port.
  const effectiveCdp = kind === 'desktop' && Boolean(cfg.data.cdpDebug || companionNeedsCdp());
  const res = await launch.launch(best, target.path, {
    targetKind: kind,
    cdpDebug: effectiveCdp,
    extraArgs: cfg.data.extraArgs,
  },
    msg => log('sys', 'log.raised', { msg }),
    pid => { launched[kind] = { pid, at: Date.now(), bootAt: bootTime(), verified: true }; });
  if (res.spawnError) {
    forgetLaunched(kind);
    log('err', 'log.spawnFail', { msg: res.spawnError.message });
    return { ok: false, errKey: 'err.noProxy' };
  }
  if (res.earlyExit) {
    forgetLaunched(kind);
    log('err', 'log.earlyExit', { code: res.earlyExit.code });
    const running = launch.pickRunning(await launch.listProcesses(), target.path);
    return { ok: false, errKey: 'err.earlyExit', earlyExit: res.earlyExit, running };
  }
  log('ok', 'log.launched', { pid: res.pid, ep: launch.redact(best) });
  if (res.args && res.args.length) log('sys', 'log.args', { args: res.args.join(' ') });
  // Kept across restarts: a launcher reopened later still knows this client is
  // the proxied one, and does not offer to kill it as a stale instance.
  const { pid, at, bootAt } = launched[kind];
  cfg.set({ [LAUNCHED_KEYS[kind]]: { pid, at, bootAt } });
  if (kind === 'desktop' && companion && effectiveCdp) {
    setTimeout(() => { void companion?.syncOnce(); }, 1800).unref?.();
    setTimeout(() => { void companion?.syncOnce(); }, 4500).unref?.();
  }
  return {
    ok: true, pid: res.pid, launchedPid: res.pid,
    running: launch.pickRunning(await launch.listProcesses(), target.path),
    endpoint: launch.redact(best), kind: best.kind,
  };
});

// agy comes up a moment after its terminal opens. Wait for the new session so
// CH03 can report it rather than "none running", and say which process it is
// so the bar can follow that session and not some other agy the user runs.
async function waitForNewSession(before) {
  let own = [];
  for (let i = 0; i < 15 && !own.length; i++) {
    await sleep(400);
    own = launch.pickCliSessions(await launch.listProcesses()).filter(s => !before.has(s.pid));
  }
  return { sessions: launch.pickCliSessions(await launch.listProcesses()), own: own.map(s => s.pid) };
}

ipcMain.handle('status', () => processStatus());

ipcMain.handle('quit-instances', async (e, pids) => {
  launch.killInstances(pids || []);
  log('warn', 'log.killed', { pids: (pids || []).join(', ') });
  await sleep(500);
  return processStatus();
});

// The file dialog is the same for every launch target; only its caption and
// the Windows filter name differ.
async function chooseExecutable(title, exeName) {
  const r = await dialog.showOpenDialog(win, {
    title,
    properties: ['openFile'],
    filters: process.platform === 'win32'
      ? [{ name: exeName, extensions: ['exe'] }]
      : [{ name: 'All files', extensions: ['*'] }],
  });
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
}

ipcMain.handle('choose-target', async () => {
  const chosen = await chooseExecutable('Antigravity executable', 'Antigravity.exe');
  if (!chosen) return null;
  cfg.set({ targetPath: chosen });
  log('ok', 'log.manualTarget', { path: chosen });
  return chosen;
});

ipcMain.handle('choose-gemini', async () => {
  const chosen = await chooseExecutable('Gemini executable', detect.GEMINI_EXE);
  if (!chosen) return null;
  cfg.set({ geminiPath: chosen });
  geminiTargetCache = null;
  log('ok', 'log.manualGemini', { path: chosen });
  return chosen;
});

ipcMain.handle('choose-work-dir', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Select Working Directory / 选择工作目录',
    properties: ['openDirectory', 'createDirectory'],
    defaultPath: cfg.data.workDir || app.getPath('home'),
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const chosen = r.filePaths[0];
  cfg.set({ workDir: chosen });
  log('ok', 'log.workDirSet', { path: chosen });
  return chosen;
});

ipcMain.handle('clear-work-dir', () => {
  cfg.set({ workDir: null });
  log('ok', 'log.workDirCleared', { path: launch.defaultWorkDir() });
  return null;
});

ipcMain.handle('set-ask-work-dir', (e, on) => {
  cfg.set({ askWorkDir: !!on });
  log('ok', on ? 'log.askDirOn' : 'log.askDirOff');
  return cfg.data.askWorkDir;
});

ipcMain.handle('open-terminal', async (e, { type }) => {
  let best = lastBestProxy;
  if (!best) {
    const scanRes = await proxy.scan(cfg.data.proxyUrl);
    best = scanRes.best;
    lastBestProxy = best;
  }
  const res = launch.openTerminal({
    type: type || 'powershell',
    workDir: cfg.data.workDir,
    ep: best,
  });
  log('ok', 'log.terminalOpened', {
    type: (type || 'powershell').toUpperCase(),
    dir: res.dir,
    ep: best ? launch.redact(best) : 'DIRECT',
  });
  return res;
});

ipcMain.handle('diagnose-network', async () => {
  let best = lastBestProxy;
  if (!best) {
    const scanRes = await proxy.scan(cfg.data.proxyUrl);
    best = scanRes.best;
    lastBestProxy = best;
  }
  const [pings, ipInfo] = await Promise.all([
    proxy.pingTargets(best),
    proxy.fetchIpInfo(best),
  ]);

  if (ipInfo.direct) {
    log('ok', 'log.directIp', { ip: ipInfo.direct.ip, country: ipInfo.direct.country || '' });
  }
  if (ipInfo.proxy) {
    log('ok', 'log.proxyIp', { ip: ipInfo.proxy.ip, country: ipInfo.proxy.country || '' });
  }
  for (const p of pings) {
    if (p.ok) {
      log('ok', 'log.pingOk', { label: p.label, rtt: `${p.rtt}ms` });
    } else {
      log('warn', 'log.pingFail', { label: p.label, reason: p.reason });
    }
  }

  return { pings, ipInfo, proxy: best };
});

ipcMain.handle('get-proxy-commands', async () => {
  let best = lastBestProxy;
  if (!best) {
    const scanRes = await proxy.scan(cfg.data.proxyUrl);
    best = scanRes.best;
    lastBestProxy = best;
  }
  return launch.buildProxyCommands(best);
});

ipcMain.handle('set-proxy', (e, url) => {
  cfg.set({ proxyUrl: url || null });
  lastBestProxy = null;
  log('ok', url ? 'log.manualProxy' : 'log.clearedProxy', url && { url });
  return cfg.data;
});

ipcMain.handle('choose-cli', async () => {
  const chosen = await chooseExecutable('agy executable', detect.CLI_EXE);
  if (!chosen) return null;
  cfg.set({ cliPath: chosen });
  log('ok', 'log.manualCli', { path: chosen });
  return chosen;
});

ipcMain.handle('set-preflight', (e, on) => {
  cfg.set({ preflight: !!on });
  log('ok', on ? 'log.preflightOn' : 'log.preflightOff');
  return cfg.data.preflight;
});

// Partial patch of the desktop launch-args settings; either field may be
// omitted to change only the other. Returns the refreshed preview so the
// renderer never re-derives the argv itself.
ipcMain.handle('set-launch-args', (e, patch = {}) => {
  const next = {
    cdpDebug: patch.cdpDebug === undefined ? !!cfg.data.cdpDebug : !!patch.cdpDebug,
    extraArgs: patch.extraArgs === undefined ? String(cfg.data.extraArgs || '') : String(patch.extraArgs),
  };
  cfg.set(next);
  log('ok', next.cdpDebug ? 'log.cdpOn' : 'log.cdpOff');
  if (patch.extraArgs !== undefined) log('ok', 'log.argsSaved');
  return previewLaunchArgs();
});

ipcMain.handle('set-companion-config', async (_e, patch = {}) => {
  const next = {};
  if (typeof patch.soundAlerts === 'boolean') next.soundAlerts = patch.soundAlerts;
  if (typeof patch.groupBadges === 'boolean') next.groupBadges = patch.groupBadges;
  if (patch.soundVolume !== undefined) {
    const v = Number(patch.soundVolume);
    if (Number.isFinite(v)) next.soundVolume = Math.max(0, Math.min(1, v));
  }
  const prevSound = cfg.data.soundAlerts !== false;
  const prevBadges = cfg.data.groupBadges !== false;
  cfg.set(next);
  if ('soundAlerts' in next && next.soundAlerts !== prevSound) {
    log('ok', next.soundAlerts ? 'log.soundAlertsOn' : 'log.soundAlertsOff');
  }
  if ('groupBadges' in next && next.groupBadges !== prevBadges) {
    log('ok', next.groupBadges ? 'log.groupBadgesOn' : 'log.groupBadgesOff');
  }
  const status = companion ? await companion.pushConfig() : null;
  return {
    ok: true,
    config: {
      soundAlerts: cfg.data.soundAlerts !== false,
      soundVolume: cfg.data.soundVolume ?? 0.75,
      groupBadges: cfg.data.groupBadges !== false,
    },
    launchArgs: previewLaunchArgs(),
    status,
  };
});

ipcMain.handle('open-external', (e, url) => {
  if (/^https?:\/\//.test(url)) shell.openExternal(url);
});

/* --- plugin market --------------------------------------------------------- */

// Market events go straight to the card that started them; only milestone
// keys (log.*) also become console lines, so per-chunk download progress does
// not flood the console. Everything lands in the market log file regardless.
function marketEmit(id, ev) {
  emit('market:event', { id, ...ev });
  if (ev.k && ev.k.startsWith('log.')) log(ev.level, ev.k, ev.p);
}

ipcMain.handle('market-boot', () => market.boot());
ipcMain.handle('market-install', (e, id) => market.install(id));
ipcMain.handle('market-update', (e, id) => market.install(id, { update: true }));
ipcMain.handle('market-cancel', (e, id) => ({ cancelled: market.cancel(id) }));

ipcMain.handle('market-uninstall', async (e, id) => {
  const entry = market.catalog().find(p => p.id === id);
  if (!entry) return { ok: false, errKey: 'err.mktUnknown' };
  const r = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['卸载 Uninstall', '取消 Cancel'],
    defaultId: 1,
    cancelId: 1,
    title: 'Plugin Market',
    message: `${entry.name}`,
    detail: '卸载会将插件目录移入回收站 / Uninstall moves the plugin directory to the trash.',
  });
  if (r.response !== 0) return { ok: false, cancelled: true };
  return market.uninstall(id);
});

ipcMain.handle('market-set-settings', (e, patch = {}) => {
  const r = market.setSettings(patch);
  if (r.ok && patch.mirror !== undefined) log('ok', 'log.mktMirrorSet', { mirror: patch.mirror || 'DIRECT' });
  if (r.ok && patch.pluginsRoot !== undefined) {
    log('ok', patch.pluginsRoot ? 'log.mktRootSet' : 'log.mktRootReset', { path: patch.pluginsRoot || '' });
  }
  return r;
});

ipcMain.handle('market-test-mirror', (e, url) => market.testMirror(url));

ipcMain.handle('market-choose-plugins-root', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Plugins directory / 插件目录',
    properties: ['openDirectory', 'createDirectory'],
    defaultPath: (cfg.data.market && cfg.data.market.pluginsRoot) || undefined,
  });
  if (r.canceled || !r.filePaths[0]) return null;
  market.setSettings({ pluginsRoot: r.filePaths[0] });
  log('ok', 'log.mktRootSet', { path: r.filePaths[0] });
  return market.boot();
});

ipcMain.handle('market-refresh-catalog', () => market.refreshCatalog());
// Open today's log file straight in the default text editor; fall back to
// the folder when nothing has been logged yet (or the file has no viewer).
ipcMain.handle('market-open-logs', async () => {
  const file = mlog.file();
  if (fs.existsSync(file)) {
    const err = await shell.openPath(file);
    if (!err) return;
  }
  await shell.openPath(mlog.dir);
});

/* --- app self-update -------------------------------------------------------- */

ipcMain.handle('update-check', (e, opts) => updater.check(opts || {}));

ipcMain.handle('update-download', (e, payload = {}) => updater.download({
  downloadUrl: payload.downloadUrl,
  fileName: payload.fileName,
  manifestUrl: payload.manifestUrl,
  onProgress: p => emit('update:progress', p),
}));

ipcMain.handle('update-cancel', () => ({ cancelled: updater.cancel() }));
ipcMain.handle('update-install', (e, filePath) => updater.install(filePath));
ipcMain.handle('update-open-releases', () => shell.openExternal(RELEASES_PAGE_URL));


ipcMain.on('win', (e, action) => {
  if (!win) return;
  if (action === 'minimize') win.minimize();
  else if (action === 'close') win.close();
  else if (action === 'maximize') {
    if (win.isMaximized()) win.unmaximize(); else win.maximize();
  }
  else if (action === 'fullscreen') win.setFullScreen(!win.isFullScreen());
});

// Without this, a second double-click starts a second instance whose window
// can land behind the first, which reads as "it opened in the background".
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => bringToForeground());
}

app.whenReady().then(() => {
  cfg = new Config(app.getPath('userData'));
  mlog = new MLog(app.getPath('userData'));
  market = new Market({
    cfg,
    userData: app.getPath('userData'),
    mlog,
    emit: marketEmit,
    trash: p => shell.trashItem(p),
  });
  updater = new UpdateManager({
    cfg,
    appVersion: app.getVersion(),
    mlog,
    emit: (channel, payload) => emit(channel, payload),
  });
  // Silent update check shortly after boot; a found update surfaces as the
  // rail chip + console line, never as a modal. Failures stay in the log.
  if (cfg.data.autoCheckUpdate !== false) {
    setTimeout(async () => {
      try {
        const res = await updater.check({ manual: false });
        if (res.hasUpdate) {
          log('warn', 'log.updFound', { v: res.latestVersion });
          emit('update:found', res);
        }
      } catch { /* background check is best-effort */ }
    }, 5000);
  }
  // Clients left running by an earlier launcher run: trusted only after their
  // start time is checked, which launchedPidAmong does on first sight.
  for (const kind of ['desktop', 'gemini']) {
    const saved = cfg.data[LAUNCHED_KEYS[kind]];
    launched[kind] = saved && Number.isInteger(saved.pid) ? { ...saved, verified: false } : null;
  }
  companion = companionCdp.createCompanionManager({
    getConfig: () => cfg.data,
    onStatus: status => {
      lastCompanionStatus = status;
      emit('companion:status', status);
    },
    onSound: ev => {
      emit('companion:sound', ev);
      log(
        ev.kind === 'question' ? 'warn' : 'ok',
        ev.kind === 'question' ? 'log.soundQuestion' : 'log.soundComplete',
        { title: ev.title || '—' },
      );
    },
    onLog: (lvl, k, p) => log(lvl, k, p),
  });
  createWindow();
  if (process.versions.electron) companion.start(3500);
  // A remembered guard setting comes back after the window is up.
  if (cfg.data.geminiTunGuard) setTimeout(() => { void ensureGuard(); }, 1500).unref?.();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
    else bringToForeground();
  });
});

let quitAfterRestore = false;
app.on('before-quit', e => {
  companion?.stop();
  // TUN the guard switched on must not outlive the launcher; hold the quit
  // for the one request that switches it back off.
  if (guard && guard.state().pulsing && !quitAfterRestore) {
    e.preventDefault();
    quitAfterRestore = true;
    void guard.stop().finally(() => app.quit());
  } else if (guard) {
    void guard.stop();
  }
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
// An install in flight when the window closes: abort it so no orphaned
// download keeps running after the app is gone.
app.on('will-quit', () => {
  if (market) market.cancelAll();
  if (updater) updater.cancel();
});
