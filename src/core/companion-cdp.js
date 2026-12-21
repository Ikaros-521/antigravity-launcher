const fs = require('fs');
const os = require('os');
const path = require('path');
const { MiniWebSocket } = require('./ws-mini');

const EVENT_BINDING = '__agLauncherCompanionEvent';
const SOUND_ENGINE_PATH = path.join(__dirname, '..', 'renderer', 'sound-engine.js');
const RUNTIME_PATH = path.join(__dirname, 'companion-runtime.js');

let cachedBundleSources = null;

function resolvePortFile(platform = process.platform, env = process.env, homeDir = os.homedir()) {
  const appData = platform === 'darwin'
    ? path.join(homeDir, 'Library', 'Application Support')
    : platform === 'win32'
      ? env.APPDATA || path.join(homeDir, 'AppData', 'Roaming')
      : env.XDG_CONFIG_HOME || path.join(homeDir, '.config');
  return path.join(appData, 'Antigravity', 'DevToolsActivePort');
}

function readCdpPort(portFile = resolvePortFile()) {
  try {
    if (!fs.existsSync(portFile)) return null;
    const raw = fs.readFileSync(portFile, 'utf8');
    const firstLine = String(raw || '').split(/\r?\n/)[0]?.trim();
    const port = Number.parseInt(firstLine, 10);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return port;
  } catch {
    return null;
  }
}

function isEligibleTarget(target) {
  if (!target || target.type !== 'page' || !target.webSocketDebuggerUrl) return false;
  const url = String(target.url || '').trim();
  const title = String(target.title || '').trim();
  if (!url) return false;
  const lowUrl = url.toLowerCase();
  if (
    lowUrl.startsWith('devtools://') ||
    lowUrl.startsWith('data:') ||
    lowUrl.startsWith('about:') ||
    lowUrl.startsWith('chrome:') ||
    lowUrl.startsWith('chrome-extension:') ||
    lowUrl.startsWith('edge:') ||
    lowUrl.startsWith('blob:') ||
    lowUrl.startsWith('plugin:')
  ) {
    return false;
  }
  if (/^(?:untitled|launchpad)$/i.test(title) || /\/launchpad(?:\.html)?(?:[?#]|$)/i.test(lowUrl)) {
    return false;
  }
  if (lowUrl.startsWith('vscode-file://') || lowUrl.startsWith('app://')) return true;
  if (lowUrl.startsWith('file://')) {
    return /workbench|antigravity/i.test(lowUrl) || /\bantigravity\b/i.test(title);
  }
  const m = /^(https?):\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(\/[^?#]*)?(?:[?#]|$)/i.exec(url);
  if (!m) return false;
  const pathname = (m[3] || '/').toLowerCase();
  if (/^\/(?:viewer(?:\/|$)|sandbox(?:\/|$)|stream(?:\/|$)|api(?:\/|$))/.test(pathname)) return false;
  if (/\bantigravity\b/i.test(title)) return true;
  if (m[1].toLowerCase() === 'https' && (!title || /^127\.0\.0\.1(?::\d+)?/.test(title))) return true;
  return false;
}

function loadBundleSources() {
  if (!cachedBundleSources) {
    cachedBundleSources = {
      soundEngine: fs.readFileSync(SOUND_ENGINE_PATH, 'utf8'),
      runtime: fs.readFileSync(RUNTIME_PATH, 'utf8'),
    };
  }
  return cachedBundleSources;
}

function serializeConfig(config = {}) {
  return JSON.stringify({
    soundAlerts: config.soundAlerts !== false,
    soundVolume: Number.isFinite(Number(config.soundVolume)) ? Number(config.soundVolume) : 0.75,
    groupBadges: config.groupBadges !== false,
  });
}

function buildInjectExpression(config = {}) {
  const { soundEngine, runtime } = loadBundleSources();
  return [
    '(() => {',
    '  try {',
    soundEngine,
    runtime,
    `    const inst = window.__agLauncherCompanionRuntime?.mountCompanion({ config: ${serializeConfig(config)} });`,
    '    return inst ? "ok" : "no-runtime";',
    '  } catch (err) {',
    '    return "err:" + String(err?.message || err);',
    '  }',
    '})()',
  ].join('\n');
}

function buildUpdateExpression(config = {}) {
  return `(() => { try { const c = window.__agLauncherCompanion; if (!c || typeof c.updateConfig !== "function") return "missing"; c.updateConfig(${serializeConfig(config)}); return "updated"; } catch (err) { return "err:" + String(err?.message || err); } })()`;
}

function buildTeardownExpression() {
  return '(() => { try { window.__agLauncherCompanion?.destroy?.(); delete window.__agLauncherCompanion; return "destroyed"; } catch { return "err"; } })()';
}

// Electron before 35 embeds Node 20, whose main process has no global
// WebSocket, so the CDP transport falls back to the bundled client there.
function resolveWebSocketCtor(WebSocketCtor, globalObj = globalThis) {
  if (typeof WebSocketCtor === 'function') return WebSocketCtor;
  if (typeof globalObj.WebSocket === 'function') return globalObj.WebSocket;
  return MiniWebSocket;
}

class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
    this.onClose = null;

    ws.addEventListener('message', (evt) => {
      let msg;
      try {
        msg = JSON.parse(typeof evt.data === 'string' ? evt.data : String(evt.data));
      } catch {
        return;
      }
      if (msg.method) {
        const list = this.listeners.get(msg.method);
        if (list) {
          for (const fn of list) {
            try { fn(msg.params); } catch {}
          }
        }
        return;
      }
      const p = msg.id && this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message || 'CDP error'));
      else p.resolve(msg.result);
    });

    const finalize = (reason) => {
      if (this.closed) return;
      this.closed = true;
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error(reason || 'CDP closed'));
      }
      this.pending.clear();
      if (typeof this.onClose === 'function') {
        try { this.onClose(); } catch {}
      }
    };
    ws.addEventListener('close', () => finalize('CDP closed'));
    ws.addEventListener('error', () => finalize('CDP error'));
  }

  static connect(wsUrl, { WebSocketCtor = resolveWebSocketCtor(), timeoutMs = 2500 } = {}) {
    if (typeof WebSocketCtor !== 'function') {
      return Promise.reject(new Error('WebSocket unavailable'));
    }
    return new Promise((resolve, reject) => {
      const ws = new WebSocketCtor(wsUrl);
      const timer = setTimeout(() => {
        try { ws.close(); } catch {}
        reject(new Error('CDP connect timeout'));
      }, timeoutMs);
      timer.unref?.();

      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(new CdpClient(ws));
      }, { once: true });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('CDP connect failed'));
      }, { once: true });
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(fn);
    return () => this.listeners.get(method)?.delete(fn);
  }

  send(method, params = {}, timeoutMs = 4000) {
    if (this.closed) return Promise.reject(new Error('CDP closed'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  close() {
    if (this.closed) return;
    try { this.ws.close(); } catch {}
  }
}

function createCompanionManager({
  getConfig,
  onStatus = null,
  onSound = null,
  onLog = null,
  portFile = resolvePortFile(),
  fetchFn = globalThis.fetch,
  WebSocketCtor = resolveWebSocketCtor(),
} = {}) {
  const attached = new Map();
  let timer = null;
  let syncing = false;
  let stopped = false;
  let lastEmittedSig = '';
  let lastAttachedCount = 0;

  function aggregateSnapshot(enabled, port = null, reason = '') {
    const counts = { running: 0, question: 0, completed: 0 };
    // Avoid double-counting across multiple windows pointing at the same workspace store:
    // take the maximum per-metric snapshot reported by any attached window.
    for (const entry of attached.values()) {
      if (!entry.counts) continue;
      counts.running = Math.max(counts.running, entry.counts.running || 0);
      counts.question = Math.max(counts.question, entry.counts.question || 0);
      counts.completed = Math.max(counts.completed, entry.counts.completed || 0);
    }
    return {
      enabled: Boolean(enabled),
      attached: attached.size > 0,
      pages: attached.size,
      port,
      reason,
      counts,
    };
  }

  function emitStatus(snap) {
    if (typeof onStatus !== 'function') return;
    const sig = JSON.stringify(snap);
    if (sig === lastEmittedSig) return;
    lastEmittedSig = sig;
    try { onStatus(snap); } catch {}
  }

  function isEnabled(cfg) {
    return Boolean(cfg && (cfg.soundAlerts !== false || cfg.groupBadges !== false));
  }

  async function listPages(port) {
    if (typeof fetchFn !== 'function') return [];
    const res = await fetchFn(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(1800),
    });
    if (!res.ok) return [];
    const targets = await res.json();
    return Array.isArray(targets) ? targets.filter(isEligibleTarget) : [];
  }

  async function attachTarget(target, cfg) {
    const client = await CdpClient.connect(target.webSocketDebuggerUrl, { WebSocketCtor });
    const entry = {
      id: target.id,
      url: target.url,
      title: target.title || '',
      client,
      counts: { running: 0, question: 0, completed: 0 },
      cfgSig: serializeConfig(cfg),
      needsReinject: false,
    };

    client.on('Runtime.executionContextsCleared', () => {
      entry.needsReinject = true;
    });

    client.onClose = () => {
      if (attached.get(target.id) === entry) {
        attached.delete(target.id);
        emitStatus(aggregateSnapshot(isEnabled(getConfig?.()), null, attached.size ? '' : 'disconnected'));
      }
    };

    client.on('Runtime.bindingCalled', (params) => {
      if (params?.name !== EVENT_BINDING) return;
      let data;
      try { data = JSON.parse(params.payload); } catch { return; }
      if (!data || typeof data !== 'object') return;
      if (data.type === 'sound' && typeof onSound === 'function') {
        try {
          onSound({
            kind: data.kind,
            cascadeId: data.cascadeId || '',
            title: data.title || '',
            playedLocally: Boolean(data.playedLocally),
          });
        } catch {}
      } else if (data.type === 'status' && data.counts) {
        entry.counts = {
          running: Number(data.counts.running) || 0,
          question: Number(data.counts.question) || 0,
          completed: Number(data.counts.completed) || 0,
        };
        emitStatus(aggregateSnapshot(isEnabled(getConfig?.()), entry.port || null, ''));
      }
    });

    await client.send('Runtime.enable');
    await client.send('Runtime.addBinding', { name: EVENT_BINDING });
    const evalRes = await client.send('Runtime.evaluate', {
      expression: buildInjectExpression(cfg),
      returnByValue: true,
    });
    const val = evalRes?.result?.value;
    if (val !== 'ok') {
      client.close();
      throw new Error(`Inject returned ${val}`);
    }
    attached.set(target.id, entry);
    return entry;
  }

  async function teardownAll() {
    const entries = Array.from(attached.values());
    attached.clear();
    for (const entry of entries) {
      try {
        await entry.client.send('Runtime.evaluate', {
          expression: buildTeardownExpression(),
          returnByValue: true,
        }, 1200);
      } catch {}
      entry.client.close();
    }
    lastAttachedCount = 0;
  }

  async function syncOnce() {
    if (stopped || syncing) return aggregateSnapshot(isEnabled(getConfig?.()));
    syncing = true;
    try {
      const cfg = typeof getConfig === 'function' ? getConfig() : {};
      if (!isEnabled(cfg)) {
        if (attached.size > 0) await teardownAll();
        const snap = aggregateSnapshot(false, null, 'disabled');
        emitStatus(snap);
        return snap;
      }

      const port = readCdpPort(portFile);
      if (!port) {
        for (const entry of attached.values()) entry.client.close();
        attached.clear();
        lastAttachedCount = 0;
        const snap = aggregateSnapshot(true, null, 'no-port');
        emitStatus(snap);
        return snap;
      }

      let pages = [];
      try {
        pages = await listPages(port);
      } catch {
        for (const entry of attached.values()) entry.client.close();
        attached.clear();
        lastAttachedCount = 0;
        const snap = aggregateSnapshot(true, port, 'unreachable');
        emitStatus(snap);
        return snap;
      }

      const liveIds = new Set(pages.map((p) => p.id));
      for (const [id, entry] of attached.entries()) {
        if (!liveIds.has(id) || entry.client.closed) {
          entry.client.close();
          attached.delete(id);
        }
      }

      const cfgSig = serializeConfig(cfg);
      for (const page of pages) {
        const existing = attached.get(page.id);
        if (existing && !existing.client.closed) {
          existing.port = port;
          if (existing.needsReinject) {
            try {
              await existing.client.send('Runtime.addBinding', { name: EVENT_BINDING }, 2000);
              const re = await existing.client.send('Runtime.evaluate', {
                expression: buildInjectExpression(cfg),
                returnByValue: true,
              }, 3000);
              if (re?.result?.value === 'ok') {
                existing.needsReinject = false;
                existing.cfgSig = cfgSig;
              }
            } catch {
              existing.client.close();
              attached.delete(page.id);
            }
          } else if (existing.cfgSig !== cfgSig) {
            try {
              const res = await existing.client.send('Runtime.evaluate', {
                expression: buildUpdateExpression(cfg),
                returnByValue: true,
              }, 2000);
              if (res?.result?.value === 'missing') {
                await existing.client.send('Runtime.evaluate', {
                  expression: buildInjectExpression(cfg),
                  returnByValue: true,
                }, 3000);
              }
              existing.cfgSig = cfgSig;
            } catch {
              existing.client.close();
              attached.delete(page.id);
            }
          }
          continue;
        }
        try {
          const entry = await attachTarget(page, cfg);
          entry.port = port;
        } catch {
          /* retry on next poll */
        }
      }

      if (attached.size > 0 && lastAttachedCount === 0 && typeof onLog === 'function') {
        onLog('ok', 'log.companionAttached', { n: attached.size, port });
      }
      lastAttachedCount = attached.size;

      const snap = aggregateSnapshot(true, port, attached.size ? '' : 'no-page');
      emitStatus(snap);
      return snap;
    } finally {
      syncing = false;
    }
  }

  async function pushConfig() {
    return syncOnce();
  }

  function start(intervalMs = 3500) {
    stopped = false;
    if (timer) return;
    timer = setInterval(() => { void syncOnce(); }, intervalMs);
    timer.unref?.();
    void syncOnce();
  }

  function stop() {
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    // Detach sockets cleanly without destroying the injected script inside Antigravity.
    for (const entry of attached.values()) entry.client.close();
    attached.clear();
  }

  return {
    syncOnce,
    pushConfig,
    start,
    stop,
    getStatus: () => aggregateSnapshot(isEnabled(getConfig?.())),
  };
}

module.exports = {
  EVENT_BINDING,
  resolvePortFile,
  readCdpPort,
  isEligibleTarget,
  buildInjectExpression,
  buildUpdateExpression,
  buildTeardownExpression,
  resolveWebSocketCtor,
  CdpClient,
  createCompanionManager,
};
