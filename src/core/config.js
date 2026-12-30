const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

const DEFAULT_CONFIG = {
  proxyUrl: null,
  targetPath: null,
  geminiPath: null,
  rememberTarget: true,
  lastProbe: null,
  workDir: null,
  askWorkDir: false,
  preflight: true,
  cliPath: null,
  launchedDesktop: null,
  launchedGemini: null,
  // Lends Gemini TUN for its sign-in / token refreshes through the proxy
  // client's controller (macOS, Clash Verge Rev). Off until the user opts in.
  geminiTunGuard: false,
  cdpDebug: false,
  extraArgs: '',
  soundAlerts: true,
  soundVolume: 0.75,
  groupBadges: true,
  autoCheckUpdate: true,
  market: { mirror: 'https://gh-proxy.com/', pluginsRoot: '', installed: {} },
};

class Config {
  constructor(dir) {
    this.file = path.join(dir, 'config.json');
    // A shallow spread would share the nested market object across instances.
    this.data = structuredClone(DEFAULT_CONFIG);
    this.load();
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.data = { ...this.data, ...raw };
    } catch {
      /* first run */
    }
    return this;
  }

  save(data = this.data) {
    const json = JSON.stringify(data, null, 2);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.${randomUUID()}.tmp`;
    const fd = fs.openSync(temp, 'wx', 0o600);
    try {
      try {
        fs.writeFileSync(fd, json);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(temp, this.file);
    } catch (err) {
      try { fs.unlinkSync(temp); } catch { /* ignore cleanup error */ }
      throw err;
    }
  }

  set(patch) {
    const next = { ...this.data, ...patch };
    this.save(next);
    this.data = next;
    return this.data;
  }
}

module.exports = Config;
