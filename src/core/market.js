/* Plugin marketplace core: catalog, mirror-accelerated download, extract,
   place into Antigravity's plugins directory, script installers, uninstall via
   the trash, and a mirror latency probe. Every step writes to the mlog file so
   failures can be reconstructed from <userData>/logs/market-*.log.

   Plugins are plain directories with a plugin.json manifest that Antigravity
   discovers under ~/.gemini/config/plugins (its official manual-install route;
   `agy plugin install` does the same clone-into-directory dance). Archives are
   fetched as GitHub zip snapshots through a mirror-prefix chain, so a flaky
   mirror falls through to the next one — each attempt fully logged. */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { pipeline } = require('stream/promises');
const { Readable, Transform } = require('stream');
const extract = require('extract-zip');
const detect = require('./detect');

// Ordered by measured latency from CN networks (2026-12): gh-proxy.com answered
// in ~1.4s while ghfast.top / mirror.ghproxy.com no longer resolve.
const MIRRORS = [
  { id: 'gh-proxy', label: 'gh-proxy.com', url: 'https://gh-proxy.com/' },
  { id: 'ghproxy-net', label: 'ghproxy.net', url: 'https://ghproxy.net/' },
  { id: 'ghfast', label: 'ghfast.top', url: 'https://ghfast.top/' },
  { id: 'direct', label: 'GitHub', url: '' },
];
const DEFAULT_MIRROR = MIRRORS[0].url;
const REMOTE_CATALOG_URL = 'https://raw.githubusercontent.com/Ikaros-521/antigravity-launcher/main/plugins.json';
const PROBE_ARCHIVE_URL = 'https://github.com/INK-Q/agy-fast/archive/refs/heads/main.zip';

const DOWNLOAD_TIMEOUT_MS = 300000; // 5 min per mirror attempt
const SCRIPT_TIMEOUT_MS = 600000;   // 10 min for an entry's own installer
const ENABLE_TIMEOUT_MS = 45000;
const MIRROR_TEST_TIMEOUT_MS = 8000;
const CATALOG_TIMEOUT_MS = 30000;
const STARS_CACHE_FILE = 'market-stars.json';
const STARS_TTL_MS = 24 * 3600 * 1000;
const STARS_TIMEOUT_MS = 6000;      // per mirror attempt, per repo

const defaultPluginsRoot = () => path.join(os.homedir(), '.gemini', 'config', 'plugins');
const resolvePluginsRoot = cfg => {
  const m = cfg.data.market || {};
  return m.pluginsRoot && typeof m.pluginsRoot === 'string' ? m.pluginsRoot : defaultPluginsRoot();
};

// Mirrors are URL prefixes: <mirror>https://github.com/... ('' = direct).
function buildUrl(mirror, ghUrl) {
  const m = String(mirror || '').trim().replace(/\/+$/, '');
  return m ? `${m}/${ghUrl}` : ghUrl;
}

// Custom mirrors must be a full http(s) origin-based prefix; anything else
// would silently turn installs into direct (unproxied) downloads.
function validateMirror(mirror) {
  const m = String(mirror || '').trim();
  if (m === '') return { ok: true, url: '' }; // direct
  if (!/^https?:\/\/[^\s]+$/.test(m)) return { ok: false };
  return { ok: true, url: m.replace(/\/+$/, '') + '/' };
}

// Installed = a directory under the plugins root that carries plugin.json.
// Timestamped .bak dirs from interrupted updates are ignored.
function scanInstalled(root) {
  const out = {};
  if (!fs.existsSync(root)) return out;
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.includes('.bak-')) continue;
    const pj = path.join(root, e.name, 'plugin.json');
    if (!fs.existsSync(pj)) continue;
    try {
      const j = JSON.parse(fs.readFileSync(pj, 'utf8'));
      out[e.name] = { name: j.name || e.name, version: j.version || '', desc: j.description || '' };
    } catch {
      out[e.name] = { name: e.name, version: '', desc: '' };
    }
  }
  return out;
}

class CancelledError extends Error {
  constructor() { super('cancelled'); this.cancelled = true; }
}

class Market {
  // Deps are injected so plain-Node tests can stub fetch/trash/detectCli.
  constructor({ cfg, userData, mlog, emit, fetchImpl, trash, detectCli }) {
    this.cfg = cfg;
    this.userData = userData;
    this.mlog = mlog;
    this.emitCb = emit || (() => {});
    this.fetchImpl = fetchImpl || null;
    this.trash = trash || (async p => { await fs.promises.rm(p, { recursive: true, force: true }); });
    this.detectCli = detectCli || (() => detect.detectCli());
    this.tmpBase = path.join(userData, 'market-tmp');
    this.pending = new Map(); // id -> { rec, controller, cancelled }
    this._nodeP = null;
  }

  fetch(url, opts) {
    if (!this.fetchImpl) this.fetchImpl = require('electron').net.fetch;
    return this.fetchImpl(url, opts);
  }

  marketCfg() {
    if (!this.cfg.data.market || typeof this.cfg.data.market !== 'object') {
      this.cfg.set({ market: { mirror: DEFAULT_MIRROR, pluginsRoot: '', installed: {} } });
    }
    return this.cfg.data.market;
  }

  // Built-in catalog first; a fetched remote catalog overrides by id and may
  // add entries. Remote script-type entries are downgraded to link so a
  // compromised catalog file can never make us run commands.
  catalog() {
    const builtin = require('../data/plugins.json').plugins;
    const map = new Map(builtin.map(p => [p.id, p]));
    let remote = null;
    try { remote = JSON.parse(fs.readFileSync(path.join(this.userData, 'market-catalog.json'), 'utf8')); } catch { /* none */ }
    if (remote && Array.isArray(remote.plugins)) {
      for (const p of remote.plugins) {
        if (!p || !p.id) continue;
        if (p.install && p.install.type === 'script') {
          p = { ...p, install: { type: 'link' }, downgraded: true };
        }
        map.set(p.id, p);
      }
    }
    return [...map.values()];
  }

  catalogRemoteAt() {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(this.userData, 'market-catalog.json'), 'utf8'));
      return j.fetchedAt || null;
    } catch { return null; }
  }

  // Star counts: builtin values ship with the app, the cache refreshes them
  // daily via the GitHub API so the default sort stays honest between releases.
  starsCache() {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(this.userData, STARS_CACHE_FILE), 'utf8'));
      return j && j.byRepo && typeof j.fetchedAt === 'string' ? j : null;
    } catch { return null; }
  }

  withStars(entries, cache) {
    const fresh = cache && Date.now() - Date.parse(cache.fetchedAt) < STARS_TTL_MS;
    return entries.map(p => ({ ...p, stars: (fresh && cache.byRepo[p.repo]) ?? p.stars ?? null }));
  }

  // Best-effort live refresh; never throws, never blocks boot. Emits a
  // starsUpdated event the renderer uses to re-sort the grid in place.
  async refreshStars() {
    const repos = [...new Set(this.catalog().map(p => p.repo).filter(Boolean))];
    const byRepo = {};
    await Promise.allSettled(repos.map(async repo => {
      for (const m of this.mirrorChain()) {
        const url = buildUrl(m, `https://api.github.com/repos/${repo}`);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new Error('timeout')), STARS_TIMEOUT_MS);
        try {
          const res = await this.fetch(url, {
            signal: controller.signal,
            headers: { 'user-agent': 'antigravity-launcher', accept: 'application/vnd.github+json' },
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const j = await res.json();
          if (typeof j.stargazers_count !== 'number') throw new Error('no stargazers_count');
          byRepo[repo] = j.stargazers_count;
          return;
        } catch { /* try the next mirror */ } finally { clearTimeout(timer); }
      }
    }));
    if (!Object.keys(byRepo).length) return null;
    try {
      fs.writeFileSync(path.join(this.userData, STARS_CACHE_FILE),
        JSON.stringify({ fetchedAt: new Date().toISOString(), byRepo }, null, 2));
    } catch { /* degraded */ }
    this.emitCb(null, { starsUpdated: true, byRepo });
    return byRepo;
  }

  // Node version (major) for script-type entries that declare requiresNode.
  nodeVersion() {
    if (!this._nodeP) {
      this._nodeP = new Promise(res => {
        const c = spawn('node --version', { shell: true, windowsHide: true });
        let out = '';
        c.stdout.on('data', d => { out += d; });
        c.stderr.on('data', () => {});
        c.on('error', () => res(null));
        c.on('close', () => { const m = /v(\d+)/.exec(out); res(m ? Number(m[1]) : null); });
      });
    }
    return this._nodeP;
  }

  async boot() {
    const m = this.marketCfg();
    const root = resolvePluginsRoot(this.cfg);
    const cache = this.starsCache();
    if (!(cache && Date.now() - Date.parse(cache.fetchedAt) < STARS_TTL_MS)) {
      this.refreshStars().catch(() => {}); // background; re-sorts via event
    }
    return {
      mirror: m.mirror,
      mirrors: MIRRORS,
      pluginsRoot: root,
      rootExists: fs.existsSync(root),
      defaultRoot: defaultPluginsRoot(),
      catalog: this.withStars(this.catalog(), cache),
      installed: scanInstalled(root),
      catalogRemoteAt: this.catalogRemoteAt(),
      nodeVersion: await this.nodeVersion(),
      cli: this.detectCli(),
    };
  }

  setSettings(patch = {}) {
    const m = this.marketCfg();
    const next = { ...m };
    if (patch.mirror !== undefined) {
      const v = validateMirror(patch.mirror);
      if (!v.ok) return { ok: false, errKey: 'err.mktMirror' };
      next.mirror = v.url;
    }
    if (patch.pluginsRoot !== undefined) next.pluginsRoot = String(patch.pluginsRoot || '').trim();
    this.cfg.set({ market: next });
    return { ok: true, market: this.cfg.data.market };
  }

  ev(id, level, k, p, extra = {}) { this.emitCb(id, { level, k, p, ...extra }); }
  evRaw(id, level, raw, extra = {}) { this.emitCb(id, { level, raw, ...extra }); }

  isCancelled(id) { const p = this.pending.get(id); if (p && p.cancelled) throw new CancelledError(); }

  cancel(id) {
    const p = this.pending.get(id);
    if (!p) return false;
    p.cancelled = true;
    if (p.controller) { try { p.controller.abort(); } catch { /* already gone */ } }
    return true;
  }

  cancelAll() { for (const id of [...this.pending.keys()]) this.cancel(id); }

  // Mirror order for a fetch: the user's choice first, then the remaining
  // presets, direct last so an unreachable mirror never blocks the install.
  mirrorChain() {
    const m = this.marketCfg().mirror;
    const chain = [m];
    for (const p of MIRRORS) if (p.url !== m) chain.push(p.url);
    if (!chain.includes('')) chain.push('');
    return chain;
  }

  // Streaming download with progress; returns the temp zip path.
  async download(id, url, rec, sessionTmp, onPct) {
    const p = this.pending.get(id);
    const controller = new AbortController();
    p.controller = controller;
    const timer = setTimeout(() => controller.abort(new Error('download timeout')), DOWNLOAD_TIMEOUT_MS);
    const t0 = Date.now();
    fs.mkdirSync(sessionTmp, { recursive: true });
    const zipPath = path.join(sessionTmp, 'src.zip');
    let stall = null;
    try {
      const res = await this.fetch(url, { signal: controller.signal, redirect: 'follow' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const total = Number(res.headers.get('content-length')) || 0;
      let seen = 0;
      let lastEmit = 0;
      let lastActivity = Date.now();
      const counter = new Transform({
        transform(chunk, _enc, cb) {
          seen += chunk.length;
          lastActivity = Date.now();
          const now = Date.now();
          if (now - lastEmit > 250) {
            lastEmit = now;
            onPct(total ? Math.min(0.999, seen / total) : null, seen);
          }
          cb(null, chunk);
        },
      });
      // A dead mirror can black-hole a connection instead of refusing it;
      // the overall timeout alone would then burn 5 minutes per attempt.
      // Thirty seconds without a single byte means this mirror is done.
      stall = setInterval(() => {
        if (Date.now() - lastActivity > 30000) controller.abort(new Error('mirror stalled (no data for 30s)'));
      }, 5000);
      const body = res.body;
      if (!body) throw new Error('empty response body');
      await pipeline(Readable.fromWeb(body), counter, fs.createWriteStream(zipPath));
      onPct(1, seen);
      rec.ok('downloaded', { url, status: res.status, bytes: seen, ms: Date.now() - t0 });
      return zipPath;
    } catch (e) {
      if (p.cancelled) throw new CancelledError();
      throw e;
    } finally {
      clearTimeout(timer);
      if (stall) clearInterval(stall);
      if (p.controller === controller) p.controller = null;
    }
  }

  _sessionTmp(id) {
    const safe = String(id).replace(/[^a-zA-Z0-9._-]/g, '_');
    return path.join(this.tmpBase, `${safe}-${Date.now()}`);
  }

  // extract-zip sanitises traversal entries itself; this walk is the second
  // lock on the door — nothing extracted may resolve outside the target dir.
  guardExtract(dir) {
    const real = fs.realpathSync(dir);
    let entries = 0;
    const walk = d => {
      for (const n of fs.readdirSync(d)) {
        const p = path.join(d, n);
        if (!fs.realpathSync(p).startsWith(real)) throw new Error(`unsafe path in archive: ${n}`);
        entries++;
        if (fs.lstatSync(p).isDirectory()) walk(p);
      }
    };
    walk(dir);
    return entries;
  }

  // Locate the directory carrying plugin.json inside an extracted repo.
  findPluginDir(repoRoot, subdir) {
    const has = p => fs.existsSync(path.join(p, 'plugin.json'));
    if (subdir) {
      const p = path.join(repoRoot, subdir);
      if (!has(p)) throw new Error(`plugin.json not found at declared subdir "${subdir}"`);
      return p;
    }
    if (has(repoRoot)) return repoRoot;
    const hits = [];
    const walk = (d, depth) => {
      if (depth > 2) return;
      for (const n of fs.readdirSync(d, { withFileTypes: true })) {
        if (!n.isDirectory() || n.name === '.git' || n.name === 'node_modules') continue;
        const p = path.join(d, n.name);
        if (has(p)) hits.push(p);
        walk(p, depth + 1);
      }
    };
    walk(repoRoot, 1);
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) throw new Error(`multiple plugin.json candidates: ${hits.map(h => path.relative(repoRoot, h)).join(', ')}`);
    throw new Error('no plugin.json found in archive');
  }

  // renameSync can fail across volumes (tmp on another drive); fall back to a
  // copy+remove which is enough for these small plugin trees.
  moveDir(from, to) {
    try {
      fs.renameSync(from, to);
    } catch {
      fs.cpSync(from, to, { recursive: true });
      fs.rmSync(from, { recursive: true, force: true });
    }
  }

  runScript(id, command, cwd, rec, onRaw) {
    return new Promise((resolve, reject) => {
      const child = spawn(String(command), { shell: true, cwd, windowsHide: true });
      let timedOut = false;
      let captured = 0;
      const timer = setTimeout(() => { timedOut = true; child.kill(); }, SCRIPT_TIMEOUT_MS);
      const swallow = d => {
        captured += d.length;
        if (captured <= 262144) { // cap transcript at 256 KiB per install
          if (rec) rec.raw(d);
          if (onRaw) onRaw(d.toString());
        }
      };
      child.stdout.on('data', swallow);
      child.stderr.on('data', swallow);
      child.on('error', e => { clearTimeout(timer); reject(e); });
      child.on('close', code => {
        clearTimeout(timer);
        if (timedOut) reject(new Error('installer timed out'));
        else if (code === 0) resolve();
        else reject(new Error(`installer exited with code ${code}`));
      });
    });
  }

  async runQuiet(command, timeoutMs) {
    return new Promise((resolve, reject) => {
      const child = spawn(String(command), { shell: true, windowsHide: true });
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
      let out = '';
      child.stdout.on('data', d => { out += d; });
      child.stderr.on('data', d => { out += d; });
      child.on('error', e => { clearTimeout(timer); reject(e); });
      child.on('close', code => {
        clearTimeout(timer);
        if (timedOut) reject(new Error('timed out'));
        else resolve({ code, out: out.slice(0, 4096) });
      });
    });
  }

  async install(id, { update = false } = {}) {
    const entry = this.catalog().find(p => p.id === id);
    if (!entry) return { ok: false, errKey: 'err.mktUnknown' };
    const inst = entry.install || { type: 'link' };
    if (inst.type === 'link') return { ok: false, errKey: 'err.mktLinkOnly' };
    if (this.pending.has(id)) return { ok: false, errKey: 'err.mktBusy' };

    const rec = this.mlog.session(`${id}:${update ? 'update' : 'install'}`);
    this.pending.set(id, { rec, controller: null, cancelled: false });
    const sessionTmp = this._sessionTmp(id);
    try {
      const root = resolvePluginsRoot(this.cfg);
      fs.mkdirSync(root, { recursive: true });
      const branch = entry.branch || 'main';
      const ghUrl = `https://github.com/${entry.repo}/archive/refs/heads/${branch}.zip`;
      rec.info('install start', { id, repo: entry.repo, branch, type: inst.type, update, pluginsRoot: root });
      this.ev(id, 'sys', 'mkt.ph.resolve', { name: entry.name }, { phase: 'resolve' });
      this.ev(id, 'sys', update ? 'log.mktUpdateStart' : 'log.mktInstallStart', { name: entry.name });

      // --- download through the mirror chain -----------------------------
      let zipPath = null;
      let usedMirror = '';
      let lastErr = null;
      for (const m of this.mirrorChain()) {
        this.isCancelled(id);
        const url = buildUrl(m, ghUrl);
        rec.info('download attempt', { mirror: m || 'direct', url });
        try {
          zipPath = await this.download(id, url, rec, sessionTmp, (pct, bytes) => {
            this.ev(id, 'sys', 'mkt.ph.download', { pct: pct === null ? `${(bytes / 1024).toFixed(0)}KB` : `${Math.round(pct * 100)}%` }, { phase: 'download', pct });
          });
          usedMirror = m;
          break;
        } catch (e) {
          if (e.cancelled) throw e;
          rec.warn('mirror attempt failed', { mirror: m || 'direct', error: e.message });
          lastErr = e;
        }
      }
      if (!zipPath) throw new Error(`all mirrors failed (${lastErr ? lastErr.message : 'no mirror'})`);

      // --- extract + guards ----------------------------------------------
      this.ev(id, 'sys', 'mkt.ph.extract', undefined, { phase: 'extract' });
      const xdir = path.join(sessionTmp, 'x');
      fs.mkdirSync(xdir, { recursive: true });
      await extract(zipPath, { dir: xdir });
      const entries = this.guardExtract(xdir);
      rec.ok('extracted', { entries, dir: xdir });
      const tops = fs.readdirSync(xdir).filter(n => !n.startsWith('.'));
      if (tops.length !== 1) throw new Error(`unexpected archive layout (${tops.length} top-level entries)`);
      const repoRoot = path.join(xdir, tops[0]);

      const target = path.join(root, entry.installDir);
      if (inst.type === 'script') {
        // The entry's own installer does the placement (daemons, shortcuts…).
        const cmd = process.platform === 'win32'
          ? (inst.command && (inst.command.win || inst.command.unix))
          : (inst.command && (inst.command.unix || inst.command.win));
        if (!cmd) throw new Error('script-type entry has no install command');
        this.ev(id, 'sys', 'mkt.ph.script', { name: entry.name }, { phase: 'script' });
        rec.info('run installer', { command: cmd, cwd: repoRoot });
        await this.runScript(id, cmd, repoRoot, rec,
          text => this.evRaw(id, 'sys', text.replace(/\r?\n$/, '')));
        rec.ok('installer finished');
        if (!fs.existsSync(path.join(target, 'plugin.json'))) {
          rec.warn('plugin.json not found at installDir after installer ran', { target });
          throw new Error(`installer finished but ${entry.installDir}/plugin.json is missing — check the log`);
        }
      } else {
        // archive: locate plugin.json dir, swap it in with a rollback backup.
        const pluginDir = this.findPluginDir(repoRoot, inst.subdir);
        this.ev(id, 'sys', 'mkt.ph.place', { name: entry.name }, { phase: 'place' });
        let bak = null;
        if (fs.existsSync(target)) {
          bak = `${target}.bak-${Date.now()}`;
          fs.renameSync(target, bak);
          rec.info('existing install backed up', { bak });
        }
        try {
          this.moveDir(pluginDir, target);
        } catch (e) {
          if (bak && fs.existsSync(bak)) fs.renameSync(bak, target);
          throw e;
        }
        if (bak && fs.existsSync(bak)) {
          fs.rmSync(bak, { recursive: true, force: true });
          rec.info('backup removed after successful swap');
        }
        rec.ok('placed', { target });
      }

      // --- enable via agy when available ----------------------------------
      this.ev(id, 'sys', 'mkt.ph.enable', undefined, { phase: 'enable' });
      const cli = this.detectCli();
      let enableKey = 'log.mktEnableSkip';
      if (cli && cli.found) {
        try {
          const r = await this.runQuiet(`"${cli.path}" plugin enable ${entry.installDir}`, ENABLE_TIMEOUT_MS);
          rec.info('agy plugin enable', { code: r.code, out: r.out });
          enableKey = r.code === 0 ? 'log.mktEnableOk' : 'log.mktEnableFail';
        } catch (e) {
          rec.warn('agy plugin enable failed', { error: e.message });
          enableKey = 'log.mktEnableFail';
        }
      } else {
        rec.info('agy CLI not found, skipping enable');
      }
      this.ev(id, enableKey === 'log.mktEnableOk' ? 'ok' : 'warn', enableKey, { name: entry.installDir });

      // --- registry + finish ----------------------------------------------
      let version = '';
      try { version = (JSON.parse(fs.readFileSync(path.join(target, 'plugin.json'), 'utf8')).version) || ''; } catch { /* optional */ }
      const m = this.marketCfg();
      const installed = { ...(m.installed || {}) };
      installed[id] = { at: new Date().toISOString(), mirror: usedMirror || 'direct', dir: entry.installDir, version };
      this.cfg.set({ market: { ...m, installed } });
      rec.ok('install finished', { id, version, mirror: usedMirror || 'direct' });
      this.ev(id, 'ok', 'log.mktInstallOk', { name: entry.name, v: version || '?' }, { phase: 'done', version });
      return { ok: true, version, mirror: usedMirror || 'direct' };
    } catch (e) {
      if (e.cancelled) {
        rec.warn('install cancelled by user');
        this.ev(id, 'warn', 'log.mktCancel', { name: entry.name }, { phase: 'cancel' });
        return { ok: false, cancelled: true };
      }
      rec.err('install failed', { error: e.message, stack: e.stack });
      this.ev(id, 'err', 'log.mktInstallFail', { name: entry.name, reason: e.message }, { phase: 'fail' });
      return { ok: false, errKey: 'err.mktFail', reason: e.message };
    } finally {
      this.pending.delete(id);
      rec.close();
      try { fs.rmSync(sessionTmp, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  }

  async uninstall(id) {
    const entry = this.catalog().find(p => p.id === id);
    if (!entry || !entry.installDir) return { ok: false, errKey: 'err.mktUnknown' };
    const root = resolvePluginsRoot(this.cfg);
    const target = path.join(root, entry.installDir);
    const m = this.marketCfg();
    if (!fs.existsSync(target)) {
      if (m.installed && m.installed[id]) {
        delete m.installed[id];
        this.cfg.set({ market: { ...m } });
      }
      return { ok: true, alreadyGone: true };
    }
    const rec = this.mlog.session(`${id}:uninstall`);
    try {
      rec.info('uninstall start', { target });
      if (entry.install && entry.install.type === 'script') {
        // Its installer may have registered daemons/shortcuts beyond this
        // directory; the file keeps an explicit pointer to the repo docs.
        rec.info('script-type plugin: directory removal only — see the project docs for daemons/shortcuts');
      }
      await this.trash(target);
      rec.ok('moved to trash', { target });
      const installed = { ...(m.installed || {}) };
      delete installed[id];
      this.cfg.set({ market: { ...m, installed } });
      this.ev(id, 'ok', 'log.mktUninstallOk', { name: entry.name }, { phase: 'uninstall' });
      return { ok: true };
    } catch (e) {
      rec.err('uninstall failed', { error: e.message, stack: e.stack });
      this.ev(id, 'err', 'log.mktUninstallFail', { name: entry.name, reason: e.message }, { phase: 'fail' });
      return { ok: false, errKey: 'err.mktFail', reason: e.message };
    } finally {
      rec.close();
    }
  }

  async testMirror(mirror) {
    const v = validateMirror(mirror);
    if (!v.ok) return { ok: false, reason: 'invalid mirror URL' };
    const url = buildUrl(v.url, PROBE_ARCHIVE_URL);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('timeout')), MIRROR_TEST_TIMEOUT_MS);
    const t0 = Date.now();
    try {
      const res = await this.fetch(url, { signal: controller.signal, redirect: 'follow' });
      try { if (res.body) await res.body.cancel(); } catch { /* already consumed */ }
      if (!res.ok) return { ok: false, status: res.status };
      return { ok: true, ms: Date.now() - t0 };
    } catch (e) {
      return { ok: false, reason: e.message };
    } finally {
      clearTimeout(timer);
    }
  }

  async refreshCatalog() {
    const rec = this.mlog.session('catalog:refresh');
    let lastErr = null;
    for (const m of this.mirrorChain()) {
      const url = buildUrl(m, REMOTE_CATALOG_URL);
      rec.info('catalog attempt', { mirror: m || 'direct', url });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error('timeout')), CATALOG_TIMEOUT_MS);
      try {
        const res = await this.fetch(url, { signal: controller.signal, redirect: 'follow' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        const j = JSON.parse(text);
        if (!j || !Array.isArray(j.plugins)) throw new Error('catalog schema mismatch');
        for (const p of j.plugins) {
          if (p && p.install && p.install.type === 'script') {
            p.install = { type: 'link' };
            p.downgraded = true;
          }
        }
        fs.writeFileSync(path.join(this.userData, 'market-catalog.json'),
          JSON.stringify({ fetchedAt: new Date().toISOString(), plugins: j.plugins }, null, 2));
        const n = j.plugins.length;
        rec.ok('catalog refreshed', { count: n, mirror: m || 'direct' });
        this.ev(null, 'ok', 'log.mktRefresh', { n });
        return { ok: true, count: n };
      } catch (e) {
        lastErr = e;
        rec.warn('catalog attempt failed', { mirror: m || 'direct', error: e.message });
      } finally {
        clearTimeout(timer);
      }
    }
    rec.err('catalog refresh failed', { error: lastErr && lastErr.message });
    this.ev(null, 'err', 'log.mktRefreshFail', { reason: lastErr ? lastErr.message : 'unreachable' });
    return { ok: false, reason: lastErr ? lastErr.message : 'unreachable' };
  }
}

module.exports = {
  Market, MIRRORS, DEFAULT_MIRROR, REMOTE_CATALOG_URL,
  buildUrl, validateMirror, defaultPluginsRoot, resolvePluginsRoot, scanInstalled,
};
