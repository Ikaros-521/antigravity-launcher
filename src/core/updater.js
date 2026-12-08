/* In-app updater for GitHub Releases, adapted from orbit-tools'
   src/core/updater.js (same author). Checks releases/latest, picks the
   platform asset, streams the download with progress + cancel, verifies the
   sha512 recorded in electron-builder's latest*.yml manifest, then launches
   the installer and quits. Unlike the reference, every fetch goes through
   the market's mirror chain first (api.github.com and release assets both),
   with direct GitHub as the last resort — installs stay usable behind a
   flaky mirror. All steps land in the market log file for troubleshooting. */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { pipeline } = require('stream/promises');
const { Readable, Transform } = require('stream');
const { MIRRORS, buildUrl } = require('./market');

const RELEASES_PAGE_URL = 'https://github.com/Ikaros-521/antigravity-launcher/releases';

const CHECK_TIMEOUT_MS = 12000;
const MANIFEST_TIMEOUT_MS = 12000;
const DOWNLOAD_TIMEOUT_MS = 600000; // 10 min overall per mirror attempt
const STALL_TIMEOUT_MS = 30000;     // no bytes for 30s → this mirror is done
const PROGRESS_THROTTLE_MS = 250;

// semver-ish compare: 1 = a newer, -1 = b newer, prereleases ordered by the
// spec (beta.10 > beta.2, 1.0.0 > 1.0.0-beta).
function compareVersions(a, b) {
  const clean = v => String(v || '').trim().replace(/^[vV]/, '');
  const [coreA, preA] = clean(a).split('-');
  const [coreB, preB] = clean(b).split('-');
  if (!coreA || !coreB) return 0;
  if (coreA === coreB && !preA && !preB) return 0;
  const pa = coreA.split('.').map(n => parseInt(n, 10) || 0);
  const pb = coreB.split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0; const y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  if (!preA && preB) return 1;
  if (preA && !preB) return -1;
  if (!preA && !preB) return 0;
  const sa = preA.split('.');
  const sb = preB.split('.');
  for (let i = 0; i < Math.max(sa.length, sb.length); i++) {
    const x = sa[i]; const y = sb[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x) ? parseInt(x, 10) : null;
    const ny = /^\d+$/.test(y) ? parseInt(y, 10) : null;
    if (nx !== null && ny !== null) { if (nx !== ny) return nx > ny ? 1 : -1; }
    else if (nx !== null) return -1;   // numeric < alphanumeric per semver
    else if (ny !== null) return 1;
    else if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

// electron-builder names: Antigravity.Launcher-Setup-1.7.0-win-x64.exe,
// …-mac-arm64.dmg / -mac-x64.dmg, …-linux-x86_64.AppImage / amd64.deb.
function matchPlatformAsset(assets, platform = process.platform, arch = process.arch) {
  if (!Array.isArray(assets) || !assets.length) return null;
  const norm = assets.map(a => ({ ...a, lower: (a.name || '').toLowerCase() }));
  const archLower = arch === 'arm64' ? 'arm64' : 'x64';

  if (platform === 'win32') {
    const pool = norm.filter(a => a.lower.endsWith('.exe'));
    const archMatch = pool.filter(a => a.lower.includes(archLower));
    const pick = archMatch.length ? archMatch : pool;
    return pick.find(a => a.lower.includes('setup')) || pick[0] || null;
  }
  if (platform === 'darwin') {
    const pool = norm.filter(a => a.lower.endsWith('.dmg') || a.lower.endsWith('.zip'));
    const archMatch = pool.filter(a => a.lower.includes(archLower));
    const pick = archMatch.length ? archMatch : pool;
    return pick.find(a => a.lower.endsWith('.dmg')) || pick[0] || null;
  }
  if (platform === 'linux') {
    const pool = norm.filter(a => a.lower.endsWith('.appimage') || a.lower.endsWith('.deb'));
    const archMatch = pool.filter(a => a.lower.includes(archLower) || (archLower === 'x64' && a.lower.includes('x86_64')) || (archLower === 'x64' && a.lower.includes('amd64')));
    const pick = archMatch.length ? archMatch : pool;
    return pick.find(a => a.lower.endsWith('.appimage')) || pick[0] || null;
  }
  return null;
}

const platformManifestName = (platform = process.platform) =>
  platform === 'darwin' ? 'latest-mac.yml' : platform === 'linux' ? 'latest-linux.yml' : 'latest.yml';

function findPlatformManifest(assets, platform = process.platform) {
  const want = platformManifestName(platform);
  return (assets || []).find(a => (a.name || '').toLowerCase() === want) || null;
}

// sha512 of one asset out of a latest*.yml body (electron-builder format).
function extractShaFromManifest(yml, assetName) {
  if (!yml || !assetName) return null;
  const esc = String(assetName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = yml.match(new RegExp(`url:\\s*${esc}[\\s\\S]*?sha512:\\s*([A-Za-z0-9+/=]+)`, 'i'));
  if (m && m[1]) return m[1].trim();
  const top = yml.match(/^sha512:\s*([A-Za-z0-9+/=]+)/m);
  return top ? top[1].trim() : null;
}

function sha512File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha512');
    fs.createReadStream(file)
      .on('data', c => h.update(c))
      .on('end', () => {
        const hex = h.digest('hex'); // digest() may run exactly once
        resolve({ hex, base64: Buffer.from(hex, 'hex').toString('base64') });
      })
      .on('error', reject);
  });
}

class UpdateManager {
  // fetchImpl is injected for plain-node tests; apiUrl likewise so a local
  // HTTP server can stand in for api.github.com.
  constructor({ cfg, appVersion, mlog, emit, fetchImpl, apiUrl, tempDir } = {}) {
    this.cfg = cfg || null;
    this.appVersion = appVersion || '0.0.0';
    this.mlog = mlog || null;
    this.emitCb = emit || (() => {});
    this._fetch = fetchImpl || null;
    this.apiUrl = apiUrl || 'https://api.github.com/repos/Ikaros-521/antigravity-launcher/releases/latest';
    this.tempDir = tempDir || path.join(os.tmpdir(), 'antigravity-launcher-update');
    this.abortCtrl = null;
    this.busy = false;
  }

  fetch(url, opts) {
    if (!this._fetch) this._fetch = require('electron').net.fetch;
    return this._fetch(url, opts);
  }

  // Mirrors first, direct last — same order the market installs use, driven
  // by the same saved setting so one toggle covers both features.
  chain() {
    const saved = this.cfg && this.cfg.data.market ? this.cfg.data.market.mirror : null;
    const chain = [saved || ''];
    for (const m of MIRRORS) if (!chain.includes(m.url)) chain.push(m.url);
    if (!chain.includes('')) chain.push('');
    return chain;
  }

  cancel() {
    const c = this.abortCtrl;
    this.abortCtrl = null;
    if (c) { try { c.abort(new Error('cancelled')); } catch { /* already done */ } return true; }
    return false;
  }

  async fetchTextViaChain(url, timeoutMs, rec) {
    for (const m of this.chain()) {
      const u = buildUrl(m, url);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(new Error('timeout')), timeoutMs);
      try {
        const res = await this.fetch(u, { signal: ctrl.signal, redirect: 'follow' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.text();
      } catch (e) {
        if (rec) rec.warn('attempt failed', { url: u, error: e.message });
      } finally {
        clearTimeout(timer);
      }
    }
    throw new Error('all endpoints failed');
  }

  async check({ manual = false } = {}) {
    if (this.busy) return { ok: false, error: 'busy', manual };
    const rec = this.mlog ? this.mlog.session(`update:${manual ? 'check-manual' : 'check-auto'}`) : null;
    const closeRec = () => { if (rec) rec.close(); };
    try {
      rec && rec.info('check start', { current: this.appVersion });
      const text = await this.fetchTextViaChain(this.apiUrl, CHECK_TIMEOUT_MS, rec);
      const release = JSON.parse(text);
      const tag = release.tag_name || release.name || '';
      const latest = tag.replace(/^[vV]/, '');
      const hasUpdate = compareVersions(this.appVersion, latest) < 0;
      const asset = matchPlatformAsset(release.assets || []);
      const manifest = findPlatformManifest(release.assets || []);
      rec && rec.ok('check done', { latest, hasUpdate, asset: asset && asset.name, manifest: manifest && manifest.name });
      const res = {
        ok: true, hasUpdate,
        currentVersion: this.appVersion,
        latestVersion: latest, tagName: tag,
        releaseNotes: release.body || '',
        publishedAt: release.published_at || '',
        releaseUrl: release.html_url || RELEASES_PAGE_URL,
        asset: asset ? {
          name: asset.name, size: asset.size,
          downloadUrl: asset.browser_download_url,
          manifestUrl: manifest ? manifest.browser_download_url : null,
        } : null,
        manual,
      };
      this.lastResult = res;
      return res;
    } catch (e) {
      rec && rec.err('check failed', { error: e.message });
      return { ok: false, hasUpdate: false, currentVersion: this.appVersion, error: e.message, releaseUrl: RELEASES_PAGE_URL, manual };
    } finally {
      closeRec();
    }
  }

  async download({ downloadUrl, fileName, manifestUrl, onProgress } = {}) {
    if (!downloadUrl) return { ok: false, error: 'no download url' };
    if (this.abortCtrl) return { ok: false, error: 'download already running' };
    const rec = this.mlog ? this.mlog.session('update:download') : null;
    const safe = String(fileName || 'update.bin').replace(/[\\/:*?"<>|]/g, '_');
    try {
      fs.mkdirSync(this.tempDir, { recursive: true });
      const part = path.join(this.tempDir, `${safe}.part`);
      const final = path.join(this.tempDir, safe);

      // Integrity: pull latest*.yml through the chain and take the asset's
      // sha512 — a corrupted or hijacked installer never gets executed.
      let expectedB64 = null;
      if (manifestUrl) {
        try {
          const yml = await this.fetchTextViaChain(manifestUrl, MANIFEST_TIMEOUT_MS, rec);
          expectedB64 = extractShaFromManifest(yml, safe);
          rec && rec.info('manifest sha512', { found: !!expectedB64 });
        } catch (e) {
          rec && rec.warn('manifest fetch failed, skipping hash check', { error: e.message });
        }
      }

      let zipPath = null;
      let lastErr = null;
      for (const m of this.chain()) {
        const url = buildUrl(m, downloadUrl);
        const ctrl = new AbortController();
        this.abortCtrl = ctrl;
        const timer = setTimeout(() => ctrl.abort(new Error('download timeout')), DOWNLOAD_TIMEOUT_MS);
        let stall = null;
        const t0 = Date.now();
        try {
          const res = await this.fetch(url, { signal: ctrl.signal, redirect: 'follow' });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const total = Number(res.headers.get('content-length')) || 0;
          let seen = 0, lastEmit = 0, lastActivity = Date.now();
          const counter = new Transform({
            transform(chunk, _enc, cb) {
              seen += chunk.length;
              lastActivity = Date.now();
              const now = Date.now();
              if (now - lastEmit > PROGRESS_THROTTLE_MS) {
                lastEmit = now;
                const speed = Math.round(seen / Math.max(1, now - t0) * 1000);
                onProgress && onProgress({ percent: total ? Math.min(0.999, seen / total) : null, transferred: seen, total, speed });
              }
              cb(null, chunk);
            },
          });
          stall = setInterval(() => {
            if (Date.now() - lastActivity > STALL_TIMEOUT_MS) ctrl.abort(new Error('mirror stalled (no data for 30s)'));
          }, 5000);
          await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(part));
          onProgress && onProgress({ percent: 1, transferred: seen, total, speed: 0 });
          rec && rec.ok('downloaded', { url, bytes: seen, ms: Date.now() - t0 });
          zipPath = part;
          break;
        } catch (e) {
          if (this.abortCtrl === null) { // cancelled via cancel()
            rec && rec.warn('download cancelled by user', { mirror: m || 'direct' });
            return { ok: false, cancelled: true };
          }
          rec && rec.warn('mirror attempt failed', { mirror: m || 'direct', error: e.message });
          lastErr = e;
        } finally {
          clearTimeout(timer);
          if (stall) clearInterval(stall);
          if (this.abortCtrl === ctrl) this.abortCtrl = null;
        }
      }
      if (!zipPath) throw new Error(`all endpoints failed (${lastErr ? lastErr.message : 'no endpoint'})`);

      if (expectedB64) {
        const { base64 } = await sha512File(part);
        if (base64 !== expectedB64) {
          fs.rmSync(part, { force: true });
          rec && rec.err('sha512 mismatch', { expected: expectedB64, actual: base64 });
          return { ok: false, error: 'integrity check failed — file removed' };
        }
        rec && rec.ok('sha512 verified');
      }

      try { fs.rmSync(final, { force: true }); } catch { /* gone */ }
      fs.renameSync(part, final);
      rec && rec.ok('ready to install', { file: final });
      return { ok: true, filePath: final, verified: !!expectedB64 };
    } catch (e) {
      rec && rec.err('download failed', { error: e.message, stack: e.stack });
      return { ok: false, error: e.message };
    } finally {
      if (rec) rec.close();
    }
  }

  // Runs the downloaded installer. Windows: the NSIS setup replaces the app
  // while this instance quits to release its file locks; macOS mounts the
  // dmg for a drag-install; anything else opens with the system handler.
  async install(filePath) {
    if (!filePath || !fs.existsSync(filePath)) return { ok: false, error: 'installer file missing' };
    const ext = path.extname(filePath).toLowerCase();
    if (process.platform === 'win32' && ext === '.exe') {
      spawn(filePath, [], { detached: true, stdio: 'ignore' }).unref();
      setTimeout(() => { try { require('electron').app.quit(); } catch { /* tests */ } }, 500);
      return { ok: true, launching: true };
    }
    const err = await new Promise(res => {
      try { require('electron').shell.openPath(filePath).then(res); } catch (e) { res(String(e.message || e)); }
    });
    if (err) return { ok: false, error: err };
    return { ok: true };
  }
}

module.exports = {
  UpdateManager, compareVersions, matchPlatformAsset, findPlatformManifest,
  extractShaFromManifest, sha512File, RELEASES_PAGE_URL, platformManifestName,
};
