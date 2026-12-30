const $ = id => document.getElementById(id);
const t = (k, p) => window.I18N.t(k, p);
const tunnel = document.querySelector('.tunnel');

const els = {
  root: document.documentElement,
  osChip: $('osChip'), revChip: $('revChip'), langSeg: $('langSeg'), themeSeg: $('themeSeg'),
  nodeLocal: $('nodeLocal'), nodeProxy: $('nodeProxy'),
  localIpReadout: $('localIpReadout'),
  proxyReadout: $('proxyReadout'), proxyKindReadout: $('proxyKindReadout'),
  laneLogin: $('laneLogin'), laneGithub: $('laneGithub'), laneCloudflare: $('laneCloudflare'), laneModel: $('laneModel'),
  rttGoogle: $('rttGoogle'), rttGithub: $('rttGithub'), rttCloudflare: $('rttCloudflare'),
  btnToggleIp: $('btnToggleIp'), btnDiagnose: $('btnDiagnose'),
  ch01: $('ch01'), ch01Value: $('ch01Value'), ch01Meta: $('ch01Meta'),
  ch02: $('ch02'), ch02Value: $('ch02Value'), ch02Meta: $('ch02Meta'),
  ch03: $('ch03'), ch03Value: $('ch03Value'), ch03Meta: $('ch03Meta'),
  ch04: $('ch04'), ch04Value: $('ch04Value'), ch04Meta: $('ch04Meta'),
  ch05: $('ch05'), ch05Value: $('ch05Value'), ch05Meta: $('ch05Meta'),
  soundToggle: $('soundToggle'), badgesToggle: $('badgesToggle'), soundVolume: $('soundVolume'),
  btnTestComplete: $('btnTestComplete'), btnTestQuestion: $('btnTestQuestion'),
  btnChoose: $('btnChoose'), btnChooseCli: $('btnChooseCli'), targetSeg: $('targetSeg'),
  btnKill: $('btnKill'), btnProxyManual: $('btnProxyManual'),
  btnChooseWorkDir: $('btnChooseWorkDir'), btnClearWorkDir: $('btnClearWorkDir'), askDirToggle: $('askDirToggle'),
  copyBar: $('copyBar'),
  proxyForm: $('proxyForm'), proxyInput: $('proxyInput'),
  proxyApply: $('proxyApply'), proxyClear: $('proxyClear'),
  launchBar: $('launchBar'), lbKey: $('lbKey'), lbCn: $('lbCn'), lbTarget: $('lbTarget'),
  preflightToggle: $('preflightToggle'), guardToggle: $('guardToggle'),
  cdpToggle: $('cdpToggle'), argsInput: $('argsInput'), argsApply: $('argsApply'),
  argsClear: $('argsClear'), argsPreview: $('argsPreview'), argsCopy: $('argsCopy'),
  consoleBody: $('consoleBody'), envGrid: $('envGrid'),
  plateCn: $('plateCn'), btnMax: $('btnMax'), btnFull: $('btnFull'),
  btnAbout: $('btnAbout'), aboutModal: $('aboutModal'), btnAboutClose: $('btnAboutClose'), aboutVersion: $('aboutVersion'),
  updChip: $('updChip'), btnCheckUpdate: $('btnCheckUpdate'),
  updatePanel: $('updatePanel'), updCurVer: $('updCurVer'), updNewVer: $('updNewVer'), updNotes: $('updNotes'),
  updProgress: $('updProgress'), updPhase: $('updPhase'), updFill: $('updFill'),
  btnDownloadUpd: $('btnDownloadUpd'), btnCancelUpd: $('btnCancelUpd'), btnInstallUpd: $('btnInstallUpd'),
  btnOpenReleases: $('btnOpenReleases'), updErr: $('updErr'),
  btnMarket: $('btnMarket'),
  marketModal: $('marketModal'), btnMarketClose: $('btnMarketClose'), btnMarketLogs: $('btnMarketLogs'),
  marketMirror: $('marketMirror'), marketMirrorCustom: $('marketMirrorCustom'),
  btnTestMirror: $('btnTestMirror'), mirrorTestResult: $('mirrorTestResult'),
  marketRoot: $('marketRoot'), btnMarketRoot: $('btnMarketRoot'), btnMarketRootReset: $('btnMarketRootReset'),
  btnRefreshCatalog: $('btnRefreshCatalog'), marketGrid: $('marketGrid'), marketFilter: $('marketFilter'),
};

let appName = { en: 'Antigravity Launcher', zh: '反重力代理启动器' };

const EYE_ICONS = {
  show: `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`,
  hide: `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`,
};

function maskIp(ip) {
  if (!ip) return '—';
  const parts = String(ip).trim().split('.');
  if (parts.length === 4) {
    return `${parts[0]}.***.***.${parts[3]}`;
  }
  return ip.length > 7 ? `${ip.slice(0, 3)}****${ip.slice(-3)}` : '****';
}

/* Three parallel launch targets: the Antigravity desktop client, the Gemini
   desktop app and the terminal CLI. CH01 (the proxy endpoint) is a fact about
   the machine and shared by all; everything else — binary, process tree,
   launch state — is per target, so each can be started and relaunched without
   disturbing the others. */
const idleBar = { phase: 'idle', params: {} };
const state = {
  platform: 'win32',
  best: null,
  profiles: {
    desktop: { target: null, running: [], launchedPid: null, bar: { ...idleBar, params: {} } },
    gemini: { target: null, running: [], launchedPid: null, bar: { ...idleBar, params: {} } },
    cli: { target: null, sessions: [], own: [], bar: { ...idleBar, params: {} } },
  },
  tab: 'desktop',
  // The desktop client's effective argv, computed in the main process and
  // kept here only for the read-only preview line.
  launchArgs: [],
  // CH04: where the CLI terminal and the quick terminals open. Unset means
  // the platform user directory, which main reports as defaultWorkDir.
  workDir: null,
  askWorkDir: false,
  defaultWorkDir: null,
  companion: {
    soundAlerts: true,
    soundVolume: 0.75,
    groupBadges: true,
    status: { enabled: true, attached: false, pages: 0, counts: { running: 0, question: 0, completed: 0 } },
  },
  ipInfo: { direct: null, proxy: null },
  pings: [],
  diagnosing: false,
  ipMasked: localStorage.getItem('agy.ipMasked') !== 'false', // 默认隐藏，防截图泄露
  probing: false,
  logs: [],
  // CH05 plugin market: boot snapshot from main, in-flight installs keyed by
  // catalog id, and DOM refs per card so progress updates stay cheap.
  market: { boot: null, busy: {}, cards: new Map(), filter: 'all' },
  // App self-update: check result, download phase, downloaded installer path.
  upd: { phase: 'idle', info: null, filePath: null },
};
const cur = () => state.profiles[state.tab];
let statusBusy = false;

const OS_LABEL = { win32: 'WINDOWS', darwin: 'MACOS', linux: 'LINUX' };
const url = ep => ep && `${ep.scheme}://${ep.host}:${ep.port}`;
const soundEngine = window.AGSoundEngine ? window.AGSoundEngine.createSoundEngine() : null;

/* --- theme & language ---------------------------------------------------- */

const THEME_KEY = 'agy.theme';
function applyTheme(mode) {
  els.root.dataset.theme = mode;
  localStorage.setItem(THEME_KEY, mode);
  els.themeSeg.querySelectorAll('button').forEach(b =>
    b.setAttribute('aria-pressed', String(b.dataset.theme === mode)));
}
function applyLang(lang) {
  window.I18N.setLang(lang);
  document.body.classList.toggle('lang-zh', lang === 'zh');
  window.I18N.applyStatic(document);
  els.langSeg.querySelectorAll('button').forEach(b =>
    b.setAttribute('aria-pressed', String(b.dataset.lang === lang)));
  repaint();
}
els.themeSeg.addEventListener('click', e => {
  const b = e.target.closest('button[data-theme]');
  if (b) applyTheme(b.dataset.theme);
});
els.langSeg.addEventListener('click', e => {
  const b = e.target.closest('button[data-lang]');
  if (b) applyLang(b.dataset.lang);
});

/* --- spotlight tracking --------------------------------------------------- */

let rafId = null;
const pending = new Map();
function flushSpotlight() {
  rafId = null;
  for (const [el, ev] of pending) {
    const r = el.getBoundingClientRect();
    el.style.setProperty('--mx', `${Math.round(ev.clientX - r.left)}px`);
    el.style.setProperty('--my', `${Math.round(ev.clientY - r.top)}px`);
  }
  pending.clear();
}
function trackSpotlight(e) {
  if (paused) return;
  pending.set(e.currentTarget, e);
  if (rafId === null) rafId = requestAnimationFrame(flushSpotlight);
}
for (const el of document.querySelectorAll('.glass')) el.addEventListener('pointermove', trackSpotlight);

/* --- window chrome -------------------------------------------------------- */

let winFlags = { maximized: false, fullscreen: false };
function applyWinState(s) {
  winFlags = { maximized: !!s.maximized, fullscreen: !!s.fullscreen };
  els.btnMax.textContent = winFlags.maximized ? '❏' : '▢';
  els.btnMax.title = t(winFlags.maximized ? 'win.restore' : 'win.max');
  els.btnFull.textContent = winFlags.fullscreen ? '⤡' : '⤢';
  els.btnFull.title = t(winFlags.fullscreen ? 'win.unfull' : 'win.full');
  els.btnFull.classList.toggle('on', winFlags.fullscreen);
  els.btnMax.classList.toggle('on', winFlags.maximized);
}
window.launcher.onWinState(applyWinState);

/* --- cost control while hidden -------------------------------------------- */

let paused = false;
function setPaused(v) {
  const next = !!v;
  if (next === paused) return;
  paused = next;
  els.root.classList.toggle('paused', paused);
  if (paused) {
    if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
    pending.clear();
  } else {
    refreshStatus(); // a hidden window skips the poll, so catch up on return
  }
}
window.launcher.onVisibility(({ visible }) => setPaused(!visible));
document.addEventListener('visibilitychange', () => setPaused(document.hidden));

/* --- console -------------------------------------------------------------- */

function stamp(ts) {
  const d = new Date(ts);
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function pushLog(level, k, p) {
  state.logs.push({ level, k, p, ts: Date.now() });
  if (state.logs.length > 400) state.logs.splice(0, state.logs.length - 400);
  appendLogLine(state.logs[state.logs.length - 1]);
  els.consoleBody.scrollTop = els.consoleBody.scrollHeight;
}

function pushRaw(level, raw) {
  state.logs.push({ level, raw, ts: Date.now() });
  if (state.logs.length > 400) state.logs.splice(0, state.logs.length - 400);
  appendLogLine(state.logs[state.logs.length - 1]);
  els.consoleBody.scrollTop = els.consoleBody.scrollHeight;
}

function appendLogLine(entry) {
  const row = document.createElement('div');
  row.className = 'line';
  row.dataset.lvl = entry.level;
  const time = document.createElement('time');
  time.textContent = stamp(entry.ts);
  const msg = document.createElement('span');
  msg.className = 'msg';
  // Market installer output arrives as raw text (no i18n key fits it).
  msg.textContent = entry.k ? t(entry.k, entry.p) : (entry.raw || '');
  row.append(time, msg);
  els.consoleBody.appendChild(row);
}

function repaintLogs() {
  els.consoleBody.replaceChildren();
  state.logs.forEach(appendLogLine);
  els.consoleBody.scrollTop = els.consoleBody.scrollHeight;
}

window.launcher.onLog(e => pushLog(e.level, e.k, e.p));

/* --- painting ------------------------------------------------------------- */

function setState(el, s) { if (el) el.dataset.state = s; }

function renderBar() {
  const { phase, params } = cur().bar;
  const cli = state.tab === 'cli';
  const map = {
    idle: ['idle', 'idle.key', 'idle.cn', 'idle.target'],
    probing: ['probing', 'scanning.key', 'scanning.cn', 'scanning.target'],
    armed: ['armed', 'armed.key', 'armed.cn', null],
    launching: ['probing', 'launching.key', cli ? 'launching.cli.cn' : 'launching.cn', null],
    launched: ['ok', 'launched.key', cli ? 'launched.cli.cn' : 'launched.cn', null],
    stale: ['blocked', 'stale.key', 'stale.cn', null],
    noproxy: ['blocked', 'noproxy.key', 'noproxy.cn', null],
    failed: ['blocked', 'failed.key', 'failed.cn', null],
  };
  const [ds, kKey, kCn, kTarget] = map[phase] || map.idle;
  setState(els.launchBar, ds);
  els.lbKey.textContent = t(kKey);
  els.lbCn.textContent = t(kCn) + (phase === 'launched' && !cli && params.pid ? ` PID ${params.pid}` : '');
  els.lbTarget.textContent = kTarget ? t(kTarget) : (params.target || '');
}

function renderProxy() {
  const b = state.best;
  if (state.probing) {
    setState(els.ch01, 'scan');
    els.ch01Value.textContent = t('ch01.probing');
    els.ch01Meta.textContent = t('ch01.probeMeta');
    return;
  }
  if (!b) {
    setState(els.ch01, 'fail');
    els.ch01Value.textContent = t('ch01.none');
    els.ch01Meta.textContent = t('ch01.noneMeta');
    return;
  }
  setState(els.ch01, 'ok');
  els.ch01Value.textContent = url(b);
  els.ch01Meta.textContent = t('ch01.okMeta', { kind: b.kind, origin: b.origin });
}

function renderTarget() {
  const tg = cur().target;
  const kind = state.tab;
  const cli = kind === 'cli';
  // Gemini is a native app, so how its proxy gets in differs per platform;
  // the suffix picks the matching explanation.
  const geminiMeta = { win32: 'Win', darwin: 'Mac' }[state.platform] || 'Linux';
  // The card's buttons follow the tab: each target picks its own binary.
  els.btnChoose.hidden = cli;
  els.btnChooseCli.hidden = !cli;
  if (!tg) { setState(els.ch02, 'idle'); els.ch02Value.textContent = t('ch02.searching'); return; }
  if (!tg.found) {
    setState(els.ch02, 'fail');
    const noneKey = { cli: 'ch02.cliNone', gemini: 'ch02.geminiNone' }[kind] || 'ch02.none';
    const metaKey = { cli: 'ch02.cliNoneMeta', gemini: 'ch02.geminiNoneMeta' }[kind] || 'ch02.noneMeta';
    els.ch02Value.textContent = t(noneKey);
    els.ch02Meta.textContent = t(metaKey);
    return;
  }
  setState(els.ch02, 'ok');
  els.ch02Value.textContent = tg.path;
  if (kind === 'gemini') {
    els.ch02Meta.textContent = t(`ch02.geminiOkMeta${geminiMeta}`, {
      source: tg.source, v: tg.version ? ` · v${tg.version}` : '',
    });
  } else if (cli) {
    els.ch02Meta.textContent = t('ch02.cliOkMeta', { source: tg.source });
  } else {
    els.ch02Meta.textContent = t(tg.languageServer ? 'ch02.okMetaLs' : 'ch02.okMetaNoLs', { source: tg.source });
  }
}

function renderRunning() {
  const p = cur();
  els.btnKill.hidden = true;
  if (p.bar.phase === 'launching') {
    setState(els.ch03, 'scan');
    els.ch03Value.textContent = t('ch03.starting');
    els.ch03Meta.textContent = '';
    return;
  }
  // The CLI tab shows sessions as information: they live in the user's own
  // terminals, so there is nothing stale to quit and nothing blocking launch.
  if (state.tab === 'cli') {
    const list = p.sessions || [];
    setState(els.ch03, 'ok');
    els.ch03Value.textContent = list.length
      ? t('ch03.cliSessions', { n: list.length, pids: list.map(r => r.pid).join(', ') })
      : t('ch03.cliClean');
    els.ch03Meta.textContent = t('ch03.cliCleanMeta');
    return;
  }
  const list = p.running;
  if (!list.length) {
    setState(els.ch03, 'ok');
    els.ch03Value.textContent = t('ch03.clean');
    els.ch03Meta.textContent = t('ch03.cleanMeta');
    return;
  }
  // Started through this launcher, so it already carries the proxy env.
  if (list.some(r => r.pid === p.launchedPid)) {
    setState(els.ch03, 'ok');
    els.ch03Value.textContent = t('ch03.launched', { pid: p.launchedPid });
    els.ch03Meta.textContent = t(state.tab === 'gemini' ? 'ch03.launchedMetaGemini' : 'ch03.launchedMeta');
    return;
  }
  setState(els.ch03, 'fail');
  els.btnKill.hidden = false;
  els.ch03Value.textContent = t('ch03.stale', { n: list.length, pids: list.map(r => r.pid).join(', ') });
  els.ch03Meta.textContent = t('ch03.staleMeta');
}

/* CH04 is informational: an unset directory is a valid state (the platform
   user dir), not a failure, so the lamp stays green either way. */
function renderWorkDir() {
  if (state.workDir) {
    setState(els.ch04, 'ok');
    els.ch04Value.textContent = state.workDir;
    els.ch04Meta.textContent = t('ch04.setMeta', { default: state.defaultWorkDir || '' });
    els.btnClearWorkDir.hidden = false;
  } else {
    setState(els.ch04, 'ok');
    els.ch04Value.textContent = t('ch04.default', { default: state.defaultWorkDir || '' });
    els.ch04Meta.textContent = t('ch04.defaultMeta');
    els.btnClearWorkDir.hidden = true;
  }
  els.askDirToggle.setAttribute('aria-checked', String(state.askWorkDir));
}

function renderCompanion() {
  const c = state.companion;
  const enabled = c.soundAlerts || c.groupBadges;
  // The companion attaches over CDP, which only the Electron client offers.
  if (els.ch05) els.ch05.hidden = state.tab !== 'desktop';
  if (els.soundToggle) els.soundToggle.setAttribute('aria-checked', String(c.soundAlerts));
  if (els.badgesToggle) els.badgesToggle.setAttribute('aria-checked', String(c.groupBadges));
  if (els.soundVolume) els.soundVolume.value = String(Math.round((c.soundVolume ?? 0.75) * 100));

  if (!enabled) {
    setState(els.ch05, 'idle');
    els.ch05Value.textContent = t('ch05.disabled');
    els.ch05Meta.textContent = t('ch05.metaDisabled');
    return;
  }

  const st = c.status || {};
  if (st.attached) {
    setState(els.ch05, 'ok');
    els.ch05Value.textContent = '';
    const lead = document.createElement('span');
    lead.textContent = t('ch05.attached', { n: st.pages || 1 });
    const hud = document.createElement('span');
    hud.className = 'ch05-hud';
    const counts = st.counts || { running: 0, question: 0, completed: 0 };
    const mkPill = (cls, text) => {
      const sp = document.createElement('span');
      sp.className = `ch05-pill ${cls}`;
      sp.textContent = text;
      return sp;
    };
    if (counts.running > 0) hud.appendChild(mkPill('run', t('ch05.hudRun', { n: counts.running })));
    if (counts.question > 0) hud.appendChild(mkPill('ask', t('ch05.hudAsk', { n: counts.question })));
    if (counts.completed > 0) hud.appendChild(mkPill('done', t('ch05.hudDone', { n: counts.completed })));
    if (!hud.childNodes.length) {
      const idle = document.createElement('span');
      idle.style.color = 'var(--ink-faint)';
      idle.textContent = `· ${t('ch05.hudIdle')}`;
      hud.appendChild(idle);
    }
    els.ch05Value.append(lead, hud);
  } else {
    setState(els.ch05, 'scan');
    els.ch05Value.textContent = t('ch05.waiting');
  }
  els.ch05Meta.textContent = t('ch05.metaActive');
}

/* --- plugin market ---------------------------------------------------------- */

const archiveUrl = p => `https://github.com/${p.repo}/archive/refs/heads/${p.branch || 'main'}.zip`;
const accelUrl = p => {
  const m = state.market.boot ? state.market.boot.mirror : '';
  return m ? `${m.replace(/\/+$/, '')}/${archiveUrl(p)}` : archiveUrl(p);
};

async function marketInit() {
  try { state.market.boot = await window.launcher.marketBoot(); }
  catch (e) { console.error('market boot failed:', e); }
  renderMarketBar(); renderMarketFilter(); renderMarketGrid();
}

async function marketRefresh() {
  try { state.market.boot = await window.launcher.marketBoot(); }
  catch (e) { console.error('market refresh failed:', e); }
  renderMarketBar(); renderMarketFilter(); renderMarketGrid();
}

function renderMarketBar() {
  const b = state.market.boot;
  if (!b) return;
  const sel = els.marketMirror;
  const cur = b.mirror || '';
  const known = b.mirrors || [];
  sel.replaceChildren(...known.map(m => {
    const o = document.createElement('option');
    o.value = m.url;
    o.textContent = m.id === 'direct' ? t('market.direct') : m.label;
    return o;
  }));
  const customOpt = document.createElement('option');
  customOpt.value = '__custom__';
  customOpt.textContent = t('market.custom');
  sel.appendChild(customOpt);
  const isCustom = !!cur && !known.some(m => m.url === cur);
  sel.value = isCustom ? '__custom__' : (cur || '');
  els.marketMirrorCustom.hidden = !isCustom;
  if (isCustom) els.marketMirrorCustom.value = cur;
  els.marketRoot.textContent = b.pluginsRoot;
  els.marketRoot.title = b.pluginsRoot;
  els.btnMarketRootReset.hidden = !b.pluginsRoot || b.pluginsRoot === b.defaultRoot;
  els.mirrorTestResult.textContent = '';
}

function mktChip(text, kind) {
  const s = document.createElement('span');
  s.className = 'mchip' + (kind ? ` ${kind}` : '');
  s.textContent = text;
  return s;
}

function mktBtn(labelKey, onClick, extra = '') {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn btn-sm2 ' + extra;
  b.textContent = t(labelKey);
  b.addEventListener('click', onClick);
  return b;
}

function nodeOk(p, b) {
  if (!p.requiresNode) return true;
  return !!b.nodeVersion && b.nodeVersion >= Number(p.requiresNode);
}

const fmtStars = n => n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(n);

// The catalog always sorts by GitHub stars (unknown sink to the bottom) —
// the chips above the grid only narrow what is shown.
function marketEntries() {
  const b = state.market.boot;
  const list = (b.catalog || []).filter(p =>
    state.market.filter === 'all' || p.category === state.market.filter);
  return list.sort((x, y) => (y.stars ?? -1) - (x.stars ?? -1)
    || String(x.name).localeCompare(String(y.name)));
}

function renderMarketFilter() {
  const b = state.market.boot;
  if (!b || !els.marketFilter) return;
  const cats = [...new Set((b.catalog || []).map(p => p.category).filter(Boolean))];
  const chips = ['all', ...cats];
  const parts = chips.map(c => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mchip clickable';
    btn.setAttribute('aria-pressed', String(state.market.filter === c));
    btn.textContent = c === 'all' ? t('market.filterAll') : t(`market.cat.${c}`);
    btn.addEventListener('click', () => {
      if (state.market.filter === c) return;
      state.market.filter = c;
      renderMarketFilter();
      renderMarketGrid();
    });
    return btn;
  });
  // Installed count rides at the end of the chip row (was the CH05 card).
  const n = Object.keys(b.installed || {}).length;
  const count = document.createElement('span');
  count.className = 'mchip count';
  count.textContent = t('market.installedCount', { n });
  parts.push(count);
  els.marketFilter.replaceChildren(...parts);
}

function renderMarketGrid() {
  const b = state.market.boot;
  state.market.cards.clear();
  if (!b || !els.marketGrid) return;
  const lang = window.I18N.lang === 'en' ? 'en' : 'zh';
  els.marketGrid.replaceChildren(...marketEntries().map(p => {
    const card = document.createElement('div');
    card.className = 'mcard';
    card.dataset.id = p.id;

    const head = document.createElement('div');
    head.className = 'mcard-head';
    const title = document.createElement('div');
    title.className = 'mcard-title';
    const name = document.createElement('b');
    name.textContent = p.name;
    title.appendChild(name);
    const badges = document.createElement('div');
    badges.className = 'mcard-badges';
    if (p.stars != null) badges.appendChild(mktChip(`★ ${fmtStars(p.stars)}`, 'star'));
    badges.appendChild(mktChip(t(`market.cat.${p.category}`) || p.category, 'cat'));
    const inst = p.installDir ? b.installed[p.installDir] : null;
    if (inst) badges.appendChild(mktChip(inst.version ? `v${inst.version}` : t('market.installed'), 'ok'));
    if (p.requiresNode && !nodeOk(p, b)) badges.appendChild(mktChip(t('market.needsNode', { v: p.requiresNode }), 'warn'));
    if (p.needsCdp) badges.appendChild(mktChip('CDP', 'warn'));
    if (p.warn) badges.appendChild(mktChip(t('market.warnPatch'), 'danger'));
    if (p.downgraded) badges.appendChild(mktChip(t('market.downgraded'), 'warn'));
    head.append(title, badges);

    const desc = document.createElement('p');
    desc.className = 'mcard-desc';
    desc.textContent = (p.desc && (p.desc[lang] || p.desc.zh)) || '';

    const url = document.createElement('span');
    url.className = 'mcard-url mono';
    url.textContent = `github.com/${p.repo}`;

    const acts = document.createElement('div');
    acts.className = 'mcard-acts';
    const type = p.install && p.install.type;
    const busy = state.market.busy[p.id];
    if (type === 'link') {
      if (p.repo) acts.appendChild(mktBtn('market.copyAccel', ev => copyText(accelUrl(p), ev.currentTarget, 'Mirror URL'), 'ghost'));
      acts.appendChild(mktBtn('market.visit', () => window.launcher.openExternal(p.homepage || `https://github.com/${p.repo}`)));
      for (const l of (p.links || [])) {
        const lb = mktBtn('market.visit', () => window.launcher.openExternal(l.url), 'ghost');
        lb.textContent = (l.label && (l.label[lang] || l.label.zh)) || t('market.visit');
        acts.appendChild(lb);
      }
    } else {
      if (busy) {
        acts.appendChild(mktBtn('market.cancel', () => window.launcher.marketCancel(p.id), 'danger'));
      } else if (inst) {
        acts.appendChild(mktBtn('market.update', () => marketInstall(p.id, { update: true }), 'ghost'));
        acts.appendChild(mktBtn('market.uninstall', () => marketUninstall(p.id), 'danger'));
      } else {
        const ib = mktBtn('market.install', () => marketInstall(p.id, {}));
        if (!nodeOk(p, b)) { ib.disabled = true; ib.title = t('market.needsNode', { v: p.requiresNode }); }
        acts.appendChild(ib);
      }
    }

    const prog = document.createElement('div');
    prog.className = 'mcard-progress';
    prog.hidden = !busy;
    const phase = document.createElement('span');
    phase.className = 'mk-phase mono';
    const bar = document.createElement('div');
    bar.className = 'mbar';
    const fill = document.createElement('i');
    bar.appendChild(fill);
    prog.append(phase, bar);

    card.append(head, desc, url, acts, prog);
    state.market.cards.set(p.id, { root: card, phase, fill, prog });
    return card;
  }));
  for (const [id, ref] of state.market.cards) updateMarketCard(id, ref);
}

function updateMarketCard(id, ref) {
  const r = ref || state.market.cards.get(id);
  if (!r) return;
  const busy = state.market.busy[id];
  r.root.classList.toggle('busy', !!busy);
  r.prog.hidden = !busy;
  if (busy) {
    r.phase.textContent = t(`mkt.ph.${busy.phase || 'resolve'}`, busy.p || {}) + (busy.raw ? `\n${busy.raw}` : '');
    r.phase.classList.toggle('indeterminate', busy.pct == null);
    r.fill.style.width = busy.pct == null ? '100%' : `${Math.round(busy.pct * 100)}%`;
  }
}

async function marketInstall(id, { update = false } = {}) {
  if (state.market.busy[id]) return;
  state.market.busy[id] = { phase: 'resolve', pct: 0 };
  updateMarketCard(id);
  renderMarketGrid(); // swap act buttons for the cancel button
  const r = update ? await window.launcher.marketUpdate(id) : await window.launcher.marketInstall(id);
  delete state.market.busy[id];
  if (!r.ok && !r.cancelled && r.errKey) pushLog('err', r.errKey);
  marketRefresh();
}

async function marketUninstall(id) {
  const r = await window.launcher.marketUninstall(id);
  if (!r.ok && !r.cancelled && r.errKey) pushLog('err', r.errKey);
  marketRefresh();
}

window.launcher.onMarketEvent(ev => {
  if (ev && ev.starsUpdated) {
    // Background star refresh landed: merge live counts and re-sort in place.
    if (state.market.boot) {
      for (const p of state.market.boot.catalog) {
        if (ev.byRepo && ev.byRepo[p.repo] != null) p.stars = ev.byRepo[p.repo];
      }
      renderMarketGrid();
    }
    return;
  }
  if (!ev || ev.id == null) return; // catalog-level events only reach the console
  const busy = state.market.busy[ev.id];
  if (ev.raw) {
    if (busy) {
      const lines = (busy.raw ? busy.raw.split('\n') : []).concat(ev.raw.split('\n'));
      busy.raw = lines.slice(-4).join('\n');
    }
    if (!els.marketModal.hidden) pushRaw(ev.level || 'sys', ev.raw);
    return;
  }
  if (!busy) return;
  if (ev.phase) busy.phase = ev.phase;
  if (ev.pct !== undefined) busy.pct = ev.pct;
  if (ev.p) busy.p = ev.p;
  updateMarketCard(ev.id);
});

/* --- app self-update --------------------------------------------------------- */

const fmtBytes = n => n >= 1048576 ? `${(n / 1048576).toFixed(1)}MB` : `${Math.round((n || 0) / 1024)}KB`;
const fmtSpeed = n => n >= 1048576 ? `${(n / 1048576).toFixed(1)}MB/s` : `${Math.round((n || 0) / 1024)}KB/s`;

function renderUpd() {
  const u = state.upd;
  const has = u.info && u.info.ok && u.info.hasUpdate;
  els.updChip.hidden = !has;
  if (has) els.updChip.textContent = t('upd.badge', { v: u.info.latestVersion });
  els.updatePanel.hidden = !has;
  if (!has) return;
  const { info } = u;
  els.updCurVer.textContent = `v${info.currentVersion}`;
  els.updNewVer.textContent = `v${info.latestVersion}`;
  els.updNotes.textContent = info.releaseNotes || t('upd.noNotes');
  const downloading = u.phase === 'downloading';
  els.updProgress.hidden = !(downloading || u.phase === 'ready');
  els.btnDownloadUpd.hidden = downloading || !!u.filePath;
  els.btnCancelUpd.hidden = !downloading;
  els.btnInstallUpd.hidden = !u.filePath;
  els.updErr.hidden = !u.error;
  if (u.error) els.updErr.textContent = u.error;
}

async function doCheckUpdate(manual) {
  if (state.upd.phase === 'checking' || state.upd.phase === 'downloading') return;
  state.upd.phase = 'checking';
  els.btnCheckUpdate.disabled = true;
  els.btnCheckUpdate.textContent = t('upd.checking');
  try {
    const res = await window.launcher.checkUpdate({ manual });
    state.upd.phase = 'idle';
    if (res.ok && res.hasUpdate) {
      state.upd.info = res;
      renderUpd();
      if (!els.aboutModal.hidden) return;
      pushLog('warn', 'log.updFound', { v: res.latestVersion });
    } else if (res.ok) {
      pushLog('ok', 'log.updLatest');
    } else if (manual) {
      pushLog('err', 'log.updCheckFail', { reason: res.error || 'unreachable' });
    }
  } catch (e) {
    state.upd.phase = 'idle';
    if (manual) pushLog('err', 'log.updCheckFail', { reason: e.message });
  } finally {
    els.btnCheckUpdate.disabled = false;
    els.btnCheckUpdate.textContent = t('upd.check');
    renderUpd();
  }
}

async function doDownloadUpdate() {
  const info = state.upd.info;
  if (!info || !info.asset || state.upd.phase === 'downloading') return;
  state.upd.phase = 'downloading';
  state.upd.error = null;
  renderUpd();
  const r = await window.launcher.downloadUpdate({
    downloadUrl: info.asset.downloadUrl,
    fileName: info.asset.name,
    manifestUrl: info.asset.manifestUrl,
  });
  if (r.ok) {
    state.upd.filePath = r.filePath;
    state.upd.phase = 'ready';
    pushLog('ok', 'log.updReady', { file: info.asset.name });
  } else if (r.cancelled) {
    state.upd.phase = 'idle';
    pushLog('sys', 'log.updCancel');
  } else {
    state.upd.phase = 'idle';
    state.upd.error = t('log.updDlFail', { reason: r.error || 'failed' });
    pushLog('err', 'log.updDlFail', { reason: r.error || 'failed' });
  }
  renderUpd();
}

window.launcher.onUpdateProgress(p => {
  if (state.upd.phase !== 'downloading') return;
  els.updFill.style.width = p.percent == null ? '100%' : `${Math.round(p.percent * 100)}%`;
  els.updFill.classList.toggle('indeterminate', p.percent == null);
  els.updPhase.textContent = p.percent == null
    ? t('upd.phase.dlIndet', { transferred: fmtBytes(p.transferred) })
    : t('upd.phase.dl', { pct: `${Math.round(p.percent * 100)}%`, speed: fmtSpeed(p.speed), transferred: fmtBytes(p.transferred), total: fmtBytes(p.total) });
});

window.launcher.onUpdateFound(res => {
  if (!res || !res.hasUpdate) return;
  state.upd.info = res;
  renderUpd();
});

els.updChip.addEventListener('click', () => { els.aboutModal.hidden = false; renderUpd(); });
els.btnCheckUpdate.addEventListener('click', () => doCheckUpdate(true));
els.btnDownloadUpd.addEventListener('click', doDownloadUpdate);
els.btnCancelUpd.addEventListener('click', async () => {
  await window.launcher.cancelUpdate();
  state.upd.phase = 'idle';
  renderUpd();
});
els.btnInstallUpd.addEventListener('click', async () => {
  if (!state.upd.filePath) return;
  els.btnInstallUpd.disabled = true;
  const r = await window.launcher.installUpdate(state.upd.filePath);
  els.btnInstallUpd.disabled = false;
  if (r.ok) pushLog('ok', 'log.updInstalling');
  else pushLog('err', 'log.updInstallFail', { reason: r.error || 'failed' });
});
els.btnOpenReleases.addEventListener('click', () => window.launcher.openReleases());

els.btnMarket.addEventListener('click', () => {
  els.marketModal.hidden = false;
  if (!state.market.boot) marketInit();
});
els.btnMarketClose.addEventListener('click', () => { els.marketModal.hidden = true; });
els.marketModal.addEventListener('click', e => { if (e.target === els.marketModal) els.marketModal.hidden = true; });
els.btnMarketLogs.addEventListener('click', () => window.launcher.marketOpenLogs());

els.marketMirror.addEventListener('change', async () => {
  const v = els.marketMirror.value;
  const isCustom = v === '__custom__';
  els.marketMirrorCustom.hidden = !isCustom;
  if (isCustom) { els.marketMirrorCustom.focus(); return; }
  els.mirrorTestResult.textContent = '';
  await window.launcher.marketSetSettings({ mirror: v });
  marketRefresh();
});
els.marketMirrorCustom.addEventListener('change', async () => {
  const v = els.marketMirrorCustom.value.trim();
  if (!v) return;
  const r = await window.launcher.marketSetSettings({ mirror: v });
  if (!r.ok) pushLog('err', r.errKey);
  marketRefresh();
});
els.marketMirrorCustom.addEventListener('keydown', e => { if (e.key === 'Enter') els.marketMirrorCustom.dispatchEvent(new Event('change')); });

els.btnTestMirror.addEventListener('click', async () => {
  const b = state.market.boot;
  let url = els.marketMirror.value;
  if (url === '__custom__') url = els.marketMirrorCustom.value.trim();
  els.mirrorTestResult.textContent = t('market.testing');
  const r = await window.launcher.marketTestMirror(url);
  els.mirrorTestResult.textContent = r.ok
    ? t('market.mirrorOk', { ms: r.ms })
    : t('market.mirrorFail', { reason: r.reason || `HTTP ${r.status}` });
});

els.btnMarketRoot.addEventListener('click', async () => {
  const b = await window.launcher.marketChooseRoot();
  if (b) { state.market.boot = b; renderMarketBar(); renderMarketGrid(); }
});
els.btnMarketRootReset.addEventListener('click', async () => {
  await window.launcher.marketSetSettings({ pluginsRoot: '' });
  marketRefresh();
});
els.btnRefreshCatalog.addEventListener('click', async () => {
  els.btnRefreshCatalog.disabled = true;
  try { await window.launcher.marketRefreshCatalog(); } finally { els.btnRefreshCatalog.disabled = false; }
  marketRefresh();
});

const epLabel = () => state.best ? `${url(state.best)} · ${state.best.kind}` : '';
const readyBar = () => state.best
  ? { phase: 'armed', params: { target: `:${state.best.port} ${state.best.kind}` } }
  : { phase: 'noproxy', params: {} };
// Both desktop clients report the pid they were started with; only the CLI
// launch ends in a terminal rather than a process this launcher owns.
function launchedBar(kind) {
  return kind !== 'cli'
    ? { phase: 'launched', params: { pid: state.profiles[kind].launchedPid, target: epLabel() } }
    : { phase: 'launched', params: { target: `${epLabel()} · ${t('launched.cli.dir')}` } };
}

// The launch bar follows what is actually up: a target that is running reads
// as launched, and once it is gone the bar goes back to ready.
function settleProfile(kind) {
  const p = state.profiles[kind];
  if (p.bar.phase === 'launching') return;
  // For the CLI only the session this launcher opened counts: agy sessions
  // the user starts in their own terminals say nothing about the launch bar.
  const up = kind === 'cli' ? p.own.length > 0 : !!p.launchedPid;
  if (up) { p.bar = launchedBar(kind); return; }
  const blocked = kind === 'cli' ? false : p.running.length > 0;
  if (p.bar.phase === 'launched' || (p.bar.phase === 'stale' && !blocked)) p.bar = readyBar();
}

// What is running changes without the user touching this window — they close
// Antigravity or Gemini, end an agy session — so CH03 is repainted from a
// fresh reading of the process table rather than from what the launcher last
// started. Main reports one block per desktop target plus the CLI sessions.
function applyStatus(s, render = true) {
  for (const kind of Object.keys(state.profiles)) {
    const p = state.profiles[kind];
    const own = s[kind];
    if (!own) continue;
    p.running = own.running || [];
    p.launchedPid = own.launchedPid || null;
  }
  const c = state.profiles.cli;
  c.sessions = s.sessions || [];
  c.own = c.own.filter(pid => c.sessions.some(r => r.pid === pid));
  for (const kind of Object.keys(state.profiles)) settleProfile(kind);
  if (render) { renderRunning(); renderBar(); }
}

async function refreshStatus() {
  if (statusBusy || state.probing) return;
  statusBusy = true;
  try { applyStatus(await window.launcher.status()); }
  catch (e) { console.error('Status failed:', e); }
  finally { statusBusy = false; }
}

function syncTargetSeg() {
  els.targetSeg.querySelectorAll('[data-target]').forEach(b =>
    b.setAttribute('aria-pressed', String(b.dataset.target === state.tab)));
  if (els.ch05) els.ch05.hidden = state.tab !== 'desktop';
  // The guard is for Gemini's own OAuth, which only the macOS client was
  // measured on; elsewhere the switch would promise something untested.
  if (els.guardToggle) els.guardToggle.hidden = state.tab !== 'gemini' || state.platform !== 'darwin';
}

function renderTunnel() {
  const b = state.best;
  tunnel.classList.toggle('scanning', state.probing || state.diagnosing);
  tunnel.classList.toggle('live', !!b && !state.probing);
  setState(els.nodeLocal, state.probing ? 'scan' : 'live');

  // Eye toggle button icon
  if (els.btnToggleIp) {
    els.btnToggleIp.innerHTML = state.ipMasked ? EYE_ICONS.hide : EYE_ICONS.show;
    els.btnToggleIp.classList.toggle('on', !state.ipMasked);
  }

  // Direct IP display
  if (state.ipInfo && state.ipInfo.direct) {
    const d = state.ipInfo.direct;
    const ipStr = state.ipMasked ? maskIp(d.ip) : d.ip;
    els.localIpReadout.textContent = `${ipStr} · ${d.city || d.country || ''}`;
  } else {
    els.localIpReadout.textContent = '127.0.0.1';
  }

  if (!b) {
    setState(els.nodeProxy, state.probing ? 'scan' : 'dead');
    els.proxyKindReadout.textContent = state.probing ? t('node.proxyIdle') : '—';
    if (!state.probing) els.proxyReadout.textContent = ':—';
    setState(els.laneLogin, 'idle');
    setState(els.laneGithub, 'idle');
    setState(els.laneCloudflare, 'idle');
    setState(els.laneModel, 'idle');
    return;
  }

  setState(els.nodeProxy, 'live');
  els.proxyReadout.textContent = `:${b.port}`;

  // Proxy IP display
  if (state.ipInfo && state.ipInfo.proxy) {
    const p = state.ipInfo.proxy;
    const ipStr = state.ipMasked ? maskIp(p.ip) : p.ip;
    els.proxyKindReadout.textContent = `${b.kind.toUpperCase()} · ${ipStr} (${p.country || ''})`;
  } else {
    els.proxyKindReadout.textContent = b.kind.toUpperCase();
  }

  // Pings & Lanes
  setState(els.laneLogin, 'open');
  setState(els.laneGithub, 'open');
  setState(els.laneCloudflare, 'open');
  setState(els.laneModel, b.modelOk ? 'open' : 'blocked');

  if (state.pings && state.pings.length) {
    const g = state.pings.find(x => x.id === 'google');
    const gh = state.pings.find(x => x.id === 'github');
    const cf = state.pings.find(x => x.id === 'cloudflare');
    if (g && els.rttGoogle) els.rttGoogle.textContent = g.ok ? `${g.rtt}ms` : 'FAIL';
    if (gh && els.rttGithub) els.rttGithub.textContent = gh.ok ? `${gh.rtt}ms` : 'FAIL';
    if (cf && els.rttCloudflare) els.rttCloudflare.textContent = cf.ok ? `${cf.rtt}ms` : 'FAIL';
  }
}

// One line under the args form showing exactly what the next desktop launch
// would receive — the same array the main process builds and passes to spawn.
function renderLaunchArgs() {
  els.argsPreview.textContent = state.launchArgs.length ? state.launchArgs.join(' ') : '—';
}

function renderEnv() {
  const b = state.best;
  const http = b && `http://${b.host}:${b.port}`;
  const socks = b && `socks5://${b.host}:${b.port}`;
  const noProxy = state.noProxy || 'localhost,127.0.0.1,::1';
  const rows = [
    ['HTTPS_PROXY', http], ['HTTP_PROXY', http], ['ALL_PROXY', socks],
    ['https_proxy', http], ['http_proxy', http], ['all_proxy', socks],
    ['NO_PROXY', noProxy], ['no_proxy', noProxy],
  ];
  els.envGrid.replaceChildren(...rows.map(([k, v]) => {
    const cell = document.createElement('div');
    cell.className = 'env-cell' + (v ? '' : ' off');
    const key = document.createElement('b');
    key.textContent = k;
    const val = document.createElement('span');
    val.textContent = v || '—';
    cell.append(key, val);
    return cell;
  }));
}

/* --- adaptive buttons (system-aware tools) -------------------------------- */

function renderAdaptiveButtons() {
  const isWin = state.platform === 'win32';

  // 复制与快捷操作工具条 (自适应)
  els.copyBar.replaceChildren();

  const createActionBtn = (labelKey, tipKey, onClick, extraClass = '') => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-copy ' + extraClass;
    btn.textContent = t(labelKey);
    btn.title = t(tipKey);
    btn.onclick = onClick;
    return btn;
  };

  const createCopyBtn = (labelKey, tipKey, commandGetter, typeDesc) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-copy';
    btn.textContent = t(labelKey);
    btn.title = t(tipKey);
    btn.onclick = async () => {
      const cmds = await window.launcher.getProxyCommands();
      const text = commandGetter(cmds);
      await copyText(text, btn, typeDesc);
    };
    return btn;
  };

  if (isWin) {
    // 快捷打开已注入代理的终端
    els.copyBar.appendChild(createActionBtn('openPwsh', 'tip.openPwsh', () => window.launcher.openTerminal('powershell'), 'btn-action'));
    els.copyBar.appendChild(createActionBtn('openCmd', 'tip.openCmd', () => window.launcher.openTerminal('cmd'), 'btn-action'));

    // 复制命令
    els.copyBar.appendChild(createCopyBtn('copyPwsh', 'tip.copyPwsh', c => c.powershell, 'PowerShell'));
    els.copyBar.appendChild(createCopyBtn('copyCmd', 'tip.copyCmd', c => c.cmd, 'CMD'));
    els.copyBar.appendChild(createCopyBtn('copyGit', 'tip.copyGit', c => c.git, 'Git'));
    els.copyBar.appendChild(createCopyBtn('copyGitUnset', 'tip.copyGitUnset', c => c.gitUnset, 'Git Unset'));
    els.copyBar.appendChild(createCopyBtn('copySysProxy', 'tip.copySysProxy', c => c.sysProxy, 'System Proxy'));
    els.copyBar.appendChild(createCopyBtn('copySysProxyUnset', 'tip.copySysProxyUnset', c => c.sysProxyUnset, 'Unset System Proxy'));
    els.copyBar.appendChild(createCopyBtn('copyLaunchTerm', 'tip.copyLaunchTerm', c => c.launchTerminalCmd, 'Launch Terminal Command'));
  } else {
    // 快捷打开已注入代理的终端
    els.copyBar.appendChild(createActionBtn('openTerminalApp', 'tip.openTerminalApp', () => window.launcher.openTerminal('terminal'), 'btn-action'));

    // 复制命令
    els.copyBar.appendChild(createCopyBtn('copyShell', 'tip.copyShell', c => c.shell, 'Shell export'));
    els.copyBar.appendChild(createCopyBtn('copyGit', 'tip.copyGit', c => c.git, 'Git'));
    els.copyBar.appendChild(createCopyBtn('copyGitUnset', 'tip.copyGitUnset', c => c.gitUnset, 'Git Unset'));
    els.copyBar.appendChild(createCopyBtn('copySysProxy', 'tip.copySysProxy', c => c.sysProxy, 'System Proxy'));
    els.copyBar.appendChild(createCopyBtn('copySysProxyUnset', 'tip.copySysProxyUnset', c => c.sysProxyUnset, 'Unset System Proxy'));
    els.copyBar.appendChild(createCopyBtn('copyLaunchTerm', 'tip.copyLaunchTerm', c => c.launchTerminalCmd, 'Launch Terminal Command'));
  }
}

function repaint() {
  renderTunnel(); renderProxy(); renderTarget(); renderRunning(); renderWorkDir(); renderCompanion(); syncTargetSeg(); renderBar(); renderEnv(); renderLaunchArgs();
  renderAdaptiveButtons();
  renderMarketBar(); renderMarketFilter(); renderMarketGrid();
  applyWinState(winFlags);
  repaintLogs();
}

/* --- copy helpers --------------------------------------------------------- */

async function copyText(text, btn, typeName) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    pushLog('ok', 'log.copied', { type: typeName });
    const originalText = btn.textContent;
    btn.textContent = t('copied');
    btn.classList.add('on');
    setTimeout(() => {
      btn.textContent = originalText;
      btn.classList.remove('on');
    }, 1500);
  } catch (err) {
    console.error('Clipboard copy failed:', err);
  }
}

/* --- probe & launch & diagnostics ----------------------------------------- */

async function doDiagnose() {
  if (state.diagnosing) return;
  state.diagnosing = true;
  els.btnDiagnose.classList.add('on');
  renderTunnel();
  try {
    const res = await window.launcher.diagnoseNetwork();
    state.ipInfo = res.ipInfo || state.ipInfo;
    state.pings = res.pings || state.pings;
  } catch (e) {
    console.error('Diagnosis failed:', e);
  } finally {
    state.diagnosing = false;
    els.btnDiagnose.classList.remove('on');
    renderTunnel();
  }
}

async function doProbe() {
  state.best = null; state.probing = true;
  for (const p of Object.values(state.profiles)) {
    p.target = null; p.running = []; p.sessions = [];
  }
  els.proxyForm.hidden = true;
  repaint();
  pushLog('sys', 'log.startProbe');

  const res = await window.launcher.probe();
  state.probing = false;
  state.best = res.proxyBest;
  state.noProxy = res.noProxy;
  // One endpoint arms both launch targets: the proxy scan is shared.
  for (const p of Object.values(state.profiles)) if (p.bar.phase !== 'launching') p.bar = readyBar();
  applyStatus(res, false);
  // One endpoint arms all three launch targets: the proxy scan is shared.
  state.profiles.desktop.target = res.target;
  state.profiles.gemini.target = res.geminiTarget || null;
  state.profiles.cli.target = res.cliTarget || null;
  repaint();

  // Trigger diagnostics after probing
  doDiagnose();
}

window.launcher.onCandidate(c => {
  pushLog(c.loginOk ? 'ok' : c.kind === 'dead' ? 'err' : 'warn',
    c.loginOk ? 'log.candidateOk' : 'log.candidateFail',
    {
      ep: c.endpoint, origin: c.origin, kind: c.kind,
      model: c.modelOk ? 'log.candPass.yes' : 'log.candPass.no',
      detail: c.detail,
    });
  if (c.loginOk && !state.best) {
    state.best = c;
    renderTunnel(); renderProxy(); renderEnv();
  }
});

function doLaunch() {
  const kind = state.tab;
  const p = cur();
  if (kind !== 'desktop' && p.target && !p.target.found) {
    const key = kind === 'cli' ? 'err.blockedCli' : 'err.blockedGemini';
    p.bar = { phase: 'failed', params: { target: t(key) } };
    pushLog('err', key);
    renderBar();
    return;
  }
  if (!state.best) {
    p.bar = { phase: 'noproxy', params: { target: t('err.blockedProxy') } };
    pushLog('err', 'err.blockedProxy');
    renderBar();
    return;
  }
  launchNow();
}

async function launchNow() {
  // The tab may be switched while the launch is in flight, so bind the
  // profile now rather than reading cur() after the await.
  const kind = state.tab;
  const p = state.profiles[kind];
  // Ask-at-launch: the picker runs before the bar leaves its current phase,
  // so a cancelled choice leaves everything exactly as it was. The choice is
  // persisted by main and becomes the remembered default either way.
  if (kind === 'cli' && state.askWorkDir) {
    const dir = await window.launcher.chooseWorkDir();
    if (!dir) { pushLog('sys', 'log.workDirCancel'); return; }
    state.workDir = dir;
    renderWorkDir();
  }
  p.bar = { phase: 'launching', params: { target: `:${state.best.port} ${state.best.kind}` } };
  renderBar(); renderRunning();
  const r = await window.launcher.launch({ targetKind: kind });
  if (r.ok) {
    if (r.cli) { p.sessions = r.sessions || p.sessions; p.own = r.own || []; }
    else {
      p.launchedPid = r.launchedPid || r.pid || null;
      p.running = r.running || p.running;
    }
    p.bar = launchedBar(kind);
  } else if (r.needsQuit) {
    p.running = r.running || [];
    p.launchedPid = r.launchedPid || null;
    // Already up through this launcher: nothing to quit, so just show it.
    p.bar = p.launchedPid ? launchedBar(kind) : { phase: 'stale', params: { target: t(r.errKey) } };
  } else {
    // The early-exit text names the client, since the fix is to quit that app.
    p.bar = { phase: 'failed', params: { target: t(r.errKey || 'err.noProxy', { app: kind === 'gemini' ? 'Gemini' : 'Antigravity' }) } };
  }
  renderRunning(); renderBar();
}

// The main process walks the launch in stages; the bar narrates each one.
window.launcher.onLaunchStage(stage => {
  if (!state.best) return;
  cur().bar = { phase: 'launching', params: { target: stage === 'preflight' ? t('bar.preflight') : t('bar.spawning') } };
  renderBar(); renderRunning();
});
window.launcher.onCompanionStatus(status => {
  if (!status) return;
  state.companion.status = status;
  renderCompanion();
});
window.launcher.onCompanionSound(ev => {
  if (!ev || ev.playedLocally || !state.companion.soundAlerts || !soundEngine) return;
  void soundEngine.play(ev.kind, { volume: state.companion.soundVolume });
});

els.launchBar.addEventListener('click', doLaunch);
els.preflightToggle.addEventListener('click', async e => {
  e.stopPropagation();
  const next = els.preflightToggle.getAttribute('aria-checked') !== 'true';
  els.preflightToggle.setAttribute('aria-checked', String(next));
  await window.launcher.setPreflight(next);
});
els.guardToggle.addEventListener('click', async e => {
  e.stopPropagation();
  const next = els.guardToggle.getAttribute('aria-checked') !== 'true';
  els.guardToggle.setAttribute('aria-checked', String(next));
  // A missing proxy client is reported by the main process in the console.
  await window.launcher.setGeminiTunGuard(next);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if (!els.aboutModal.hidden) { els.aboutModal.hidden = true; return; }
    if (!els.marketModal.hidden) { els.marketModal.hidden = true; return; }
  }
  if (e.key === 'Enter' && els.aboutModal.hidden && els.marketModal.hidden && document.activeElement === document.body) doLaunch();
});

els.btnAbout.addEventListener('click', () => { els.aboutModal.hidden = false; });
els.btnAboutClose.addEventListener('click', () => { els.aboutModal.hidden = true; });
els.aboutModal.addEventListener('click', e => { if (e.target === els.aboutModal) els.aboutModal.hidden = true; });
els.aboutModal.querySelectorAll('[data-external]').forEach(btn =>
  btn.addEventListener('click', () => window.launcher.openExternal(btn.dataset.external)));

$('btnRetarget').addEventListener('click', doProbe);
  // The card's "choose" button serves both desktop targets: the dialog and
  // the profile it fills in follow the tab that was active when it was clicked.
  const kind = state.tab;
  $('btnChoose').addEventListener('click', async () => {
    const gemini = kind === 'gemini';
    const p = gemini ? await window.launcher.chooseGemini() : await window.launcher.chooseTarget();
    if (!p) return;
    state.profiles[kind].target = gemini
      ? { found: true, kind: 'gemini', path: p, source: 'manual', version: null }
      : { found: true, path: p, source: 'manual', languageServer: null };
    state.tab = kind; syncTargetSeg(); renderTarget();
  });
$('btnChooseCli').addEventListener('click', async () => {
  const p = await window.launcher.chooseCli();
  if (p) {
    state.profiles.cli.target = { found: true, path: p, source: 'manual', kind: 'cli' };
    state.tab = 'cli'; syncTargetSeg(); renderTarget();
  }
});
els.btnChooseWorkDir.addEventListener('click', async () => {
  const dir = await window.launcher.chooseWorkDir();
  if (dir) { state.workDir = dir; renderWorkDir(); }
});
els.btnClearWorkDir.addEventListener('click', async () => {
  state.workDir = await window.launcher.clearWorkDir();
  renderWorkDir();
});
els.askDirToggle.addEventListener('click', async () => {
  state.askWorkDir = await window.launcher.setAskWorkDir(
    els.askDirToggle.getAttribute('aria-checked') !== 'true');
  renderWorkDir();
});

async function updateCompanionSetting(patch) {
  Object.assign(state.companion, patch);
  renderCompanion();
  const res = await window.launcher.setCompanionConfig(patch);
  if (res?.config) Object.assign(state.companion, res.config);
  if (res?.status) state.companion.status = res.status;
  if (res?.launchArgs) {
    state.launchArgs = res.launchArgs;
    renderLaunchArgs();
  }
  renderCompanion();
}

function flashPreviewButton(btn, cls, ms) {
  if (!btn) return;
  btn.classList.add(cls);
  setTimeout(() => btn.classList.remove(cls), ms);
}

els.soundToggle?.addEventListener('click', () => {
  void updateCompanionSetting({ soundAlerts: !state.companion.soundAlerts });
});
els.badgesToggle?.addEventListener('click', () => {
  void updateCompanionSetting({ groupBadges: !state.companion.groupBadges });
});
els.soundVolume?.addEventListener('change', () => {
  const vol = Math.max(0, Math.min(1, Number(els.soundVolume.value) / 100));
  void updateCompanionSetting({ soundVolume: vol });
});
els.btnTestComplete?.addEventListener('click', () => {
  if (!soundEngine) return;
  const vol = Math.max(0.1, Number(els.soundVolume?.value ?? 75) / 100);
  flashPreviewButton(els.btnTestComplete, 'playing', 950);
  void soundEngine.play('complete', { volume: vol, force: true });
});
els.btnTestQuestion?.addEventListener('click', () => {
  if (!soundEngine) return;
  const vol = Math.max(0.1, Number(els.soundVolume?.value ?? 75) / 100);
  flashPreviewButton(els.btnTestQuestion, 'playing-ask', 760);
  void soundEngine.play('question', { volume: vol, force: true });
});
els.targetSeg.addEventListener('click', e => {
  // Channels header tab: switching profiles must never launch anything.
  const b = e.target.closest('[data-target]');
  if (!b || b.dataset.target === state.tab) return;
  state.tab = b.dataset.target;
  syncTargetSeg();
  renderTarget(); renderRunning(); renderBar();
  // The other tab may have been left a while ago; read its state afresh.
  refreshStatus();
});
els.btnKill.addEventListener('click', refreshStatus);

els.btnToggleIp.addEventListener('click', () => {
  state.ipMasked = !state.ipMasked;
  localStorage.setItem('agy.ipMasked', String(state.ipMasked));
  renderTunnel();
});

els.btnDiagnose.addEventListener('click', doDiagnose);

els.btnProxyManual.addEventListener('click', () => {
  els.proxyForm.hidden = !els.proxyForm.hidden;
  if (!els.proxyForm.hidden) els.proxyInput.focus();
});
els.proxyApply.addEventListener('click', async () => {
  const v = els.proxyInput.value.trim();
  if (!v) return;
  await window.launcher.setProxy(v);
  els.proxyForm.hidden = true;
  doProbe();
});
els.proxyClear.addEventListener('click', async () => {
  await window.launcher.setProxy(null);
  els.proxyInput.value = '';
  els.proxyForm.hidden = true;
  doProbe();
});
els.proxyInput.addEventListener('keydown', e => { if (e.key === 'Enter') els.proxyApply.click(); });

/* --- launch args (desktop target only) ------------------------------------- */

els.cdpToggle.addEventListener('click', async e => {
  e.stopPropagation();
  const next = els.cdpToggle.getAttribute('aria-checked') !== 'true';
  els.cdpToggle.setAttribute('aria-checked', String(next));
  state.launchArgs = await window.launcher.setLaunchArgs({ cdpDebug: next });
  renderLaunchArgs();
});
els.argsApply.addEventListener('click', async () => {
  state.launchArgs = await window.launcher.setLaunchArgs({ extraArgs: els.argsInput.value });
  renderLaunchArgs();
});
els.argsClear.addEventListener('click', async () => {
  els.argsInput.value = '';
  state.launchArgs = await window.launcher.setLaunchArgs({ extraArgs: '' });
  renderLaunchArgs();
});
els.argsInput.addEventListener('keydown', e => { if (e.key === 'Enter') els.argsApply.click(); });
els.argsCopy.addEventListener('click', () => copyText(els.argsPreview.textContent, els.argsCopy, 'Launch Args'));

document.querySelectorAll('.winctl button').forEach(b =>
  b.addEventListener('click', () => window.launcher.win(b.dataset.act)));

/* --- boot ----------------------------------------------------------------- */

(async function boot() {
  applyTheme(localStorage.getItem(THEME_KEY) || 'auto');
  applyLang(window.I18N.lang);
  const info = await window.launcher.boot();
  state.platform = info.platform || 'win32';
  appName = info.name || appName;
  document.body.className = `platform-${info.platform} lang-${window.I18N.lang}`;
  els.plateCn.textContent = appName.zh;
  document.title = `${appName.en} · ${appName.zh}`;
  applyWinState(info.state || winFlags);
  els.osChip.textContent = OS_LABEL[info.platform] || info.platform.toUpperCase();
  els.revChip.textContent = `REV ${info.appVersion}`;
  els.aboutVersion.textContent = `v${info.appVersion}`;
  if (info.config.proxyUrl) els.proxyInput.value = info.config.proxyUrl;
  els.preflightToggle.setAttribute('aria-checked', String(info.config.preflight !== false));
  if (els.guardToggle) els.guardToggle.setAttribute('aria-checked', String(!!info.config.geminiTunGuard));
  els.cdpToggle.setAttribute('aria-checked', String(!!info.config.cdpDebug));
  els.argsInput.value = info.config.extraArgs || '';
  state.launchArgs = info.launchArgs || [];
  renderLaunchArgs();
  state.workDir = info.config.workDir || null;
  state.askWorkDir = !!info.config.askWorkDir;
  state.defaultWorkDir = info.defaultWorkDir || null;
  renderWorkDir();
  state.companion.soundAlerts = info.config.soundAlerts !== false;
  state.companion.soundVolume = Number.isFinite(Number(info.config.soundVolume)) ? Number(info.config.soundVolume) : 0.75;
  state.companion.groupBadges = info.config.groupBadges !== false;
  if (info.companion) state.companion.status = info.companion;
  renderCompanion();
  state.profiles.gemini.target = info.geminiTarget || null;
  state.profiles.cli.target = info.cliTarget || null;
  // Always opens on the desktop client; the tab is a per-session choice.
  syncTargetSeg();
  renderAdaptiveButtons();
  marketInit();
  pushLog('sys', 'log.ready');
  pushLog('sys', 'log.viewport', { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, scrollW: document.documentElement.scrollWidth });
  if (info.platform === 'win32') pushLog('sys', 'log.whyGo');
  setInterval(() => { if (!paused) refreshStatus(); }, 4000);
  doProbe();
})();
