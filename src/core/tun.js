// Switches TUN on and off in a running mihomo / Clash core through its
// external controller. Gemini's OAuth (sign-in and every token refresh) goes
// out over an embedded curl that connects directly and honours no proxy, so
// the only thing that carries it is TUN — for a few seconds per refresh.
//
// Only Clash Verge Rev is discovered automatically: it keeps the controller
// on a unix socket owned by its privileged service and never changes the
// core's settings file when TUN is toggled, so a pulse here leaves the app's
// own "TUN mode" switch untouched. Anything else can be pointed at through
// CLASH_CONTROLLER (http://host:port or a socket path) and CLASH_SECRET.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const VERGE_DIR = 'io.github.clash-verge-rev.clash-verge-rev';

function vergeDir({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', VERGE_DIR);
  if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), VERGE_DIR);
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), VERGE_DIR);
}

// The controller settings sit at the top level of two flat YAML files, so a
// scalar lookup is enough — no YAML parser in the main process.
function yamlScalar(text, key) {
  if (!text) return null;
  const m = text.match(new RegExp(`^${key}:[ \\t]*(.*)$`, 'm'));
  if (!m) return null;
  const v = m[1].trim().replace(/\s+#.*$/, '').replace(/^['"]|['"]$/g, '').trim();
  return v || null;
}

const readText = file => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };

// Where a controller might listen, best first. The service socket beats the
// paths in the config files because Rev writes its user-temp path there while
// the core (running as root through the service) actually listens elsewhere.
function candidates({ platform = process.platform, env = process.env, home = os.homedir(), uid = process.getuid?.(), exists = fs.existsSync } = {}) {
  const out = [];
  const sock = (p, source) => { if (p && exists(p)) out.push({ socketPath: p, source }); };
  const tcp = (addr, source) => {
    if (!addr) return;
    const m = addr.match(/^(?:([^:]*):)?(\d+)$/);
    if (m) out.push({ host: m[1] || '127.0.0.1', port: Number(m[2]), source });
  };
  const fromEnv = env.CLASH_CONTROLLER;
  if (fromEnv) {
    if (fromEnv.startsWith('/') || /^[A-Za-z]:[\\/]/.test(fromEnv)) sock(fromEnv, 'env');
    else if (/^https?:\/\//.test(fromEnv)) { const u = new URL(fromEnv); out.push({ host: u.hostname, port: Number(u.port) || 80, source: 'env' }); }
  }
  const dir = vergeDir({ platform, env, home });
  const base = readText(path.join(dir, 'config.yaml'));
  const runtime = readText(path.join(dir, 'clash-verge.yaml'));
  if (platform === 'darwin' && Number.isInteger(uid)) {
    sock(`/var/run/clash-verge-service/users/${uid}/verge-mihomo.sock`, 'Clash Verge Rev');
  }
  for (const text of [runtime, base]) sock(yamlScalar(text, 'external-controller-unix'), 'Clash Verge Rev');
  for (const text of [runtime, base]) tcp(yamlScalar(text, 'external-controller'), 'Clash Verge Rev');
  if (!out.length) out.push({ host: '127.0.0.1', port: 9097, source: 'mihomo' });
  return out;
}

// One controller call. Resolves with the status and the parsed body (null
// when the reply is not JSON, e.g. the 204 of a PATCH); rejects on transport
// errors only.
function request(ctrl, method, p, body, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const opts = {
      method, path: p, timeout: timeoutMs,
      headers: { Authorization: `Bearer ${ctrl.secret || ''}` },
    };
    if (ctrl.socketPath) opts.socketPath = ctrl.socketPath;
    else { opts.host = ctrl.host; opts.port = ctrl.port; }
    if (data) { opts.headers['Content-Type'] = 'application/json'; opts.headers['Content-Length'] = Buffer.byteLength(data); }
    const req = http.request(opts, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', d => { text += d; });
      res.on('end', () => {
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on('timeout', () => req.destroy(new Error('controller timeout')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

// Probes the candidates in order; the first that answers /version wins.
// The secret never leaves this object, which callers must not log whole.
async function findController(opts = {}) {
  const env = opts.env || process.env;
  const base = readText(path.join(vergeDir(opts), 'config.yaml'));
  const secret = env.CLASH_SECRET || yamlScalar(base, 'secret') || '';
  for (const c of candidates(opts)) {
    try {
      const r = await request({ ...c, secret }, 'GET', '/version', undefined, 1500);
      if (r.status === 200 && r.json && typeof r.json === 'object') {
        return { ...c, secret, version: String(r.json.version || '') };
      }
    } catch { /* try the next one */ }
  }
  return null;
}

const tunConfig = async ctrl => (await request(ctrl, 'GET', '/configs')).json?.tun || null;

// PATCH carries the core's whole tun block back with only "enable" flipped,
// so stack / routes / DNS hijack stay exactly as the client configured them
// instead of falling back to core defaults.
async function setTun(ctrl, enable, current = null) {
  const tun = current || await tunConfig(ctrl);
  if (!tun) throw new Error('controller reports no tun section');
  const r = await request(ctrl, 'PATCH', '/configs', { tun: { ...tun, enable: !!enable } });
  if (r.status !== 204) throw new Error(`controller answered ${r.status} to PATCH /configs`);
  return tun;
}

module.exports = { request, findController, candidates, yamlScalar, vergeDir, tunConfig, setTun };
