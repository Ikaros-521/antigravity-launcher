/* File logger for the plugin market. Everything an install does — every URL,
   mirror attempt, byte count, extracted entry and installer output line —
   lands in <userData>/logs/market-YYYY-MM-DD.log so a failed install can be
   reconstructed after the fact. Sessions keep the last N transcripts in
   memory for the UI; the file is the durable record. */

const fs = require('fs');
const path = require('path');

const KEEP_FILES = 14;
const KEEP_SESSIONS = 20;

class MLog {
  constructor(dir) {
    this.dir = path.join(dir, 'logs');
    this.sessions = []; // [{ id, at, lines: [string] }] newest last
    try { fs.mkdirSync(this.dir, { recursive: true }); this.rotate(); }
    catch { /* read-only userData: file logging degrades to memory only */ }
  }

  file() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return path.join(this.dir, `market-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.log`);
  }

  // Line format is deliberately grep-friendly: one event per line, structured
  // extras as JSON so values with newlines or pipes stay unambiguous.
  write(level, tag, msg, extra) {
    const ts = new Date().toISOString();
    const tail = extra === undefined ? '' : ` | ${JSON.stringify(extra)}`;
    const line = `${ts} [${level.toUpperCase()}] [${tag}] ${String(msg).replace(/\r?\n/g, '\\n')}${tail}`;
    for (const s of this.sessions) if (s.open) s.lines.push(line);
    try { fs.appendFileSync(this.file(), line + '\n'); } catch { /* degraded */ }
  }

  rotate() {
    try {
      const files = fs.readdirSync(this.dir)
        .filter(f => /^market-\d{4}-\d{2}-\d{2}\.log$/.test(f))
        .sort();
      while (files.length > KEEP_FILES - 1) fs.rmSync(path.join(this.dir, files.shift()), { force: true });
    } catch { /* best effort */ }
  }

  // A session groups all lines of one install/uninstall run, both for the
  // in-memory transcript and so interleaved runs stay separable in the file.
  session(id) {
    const s = { id, at: Date.now(), open: true, lines: [] };
    this.sessions.push(s);
    while (this.sessions.length > KEEP_SESSIONS) this.sessions.shift();
    return {
      id,
      close: () => { s.open = false; },
      ok: (msg, extra) => this.write('ok', id, msg, extra),
      warn: (msg, extra) => this.write('warn', id, msg, extra),
      err: (msg, extra) => this.write('err', id, msg, extra),
      info: (msg, extra) => this.write('info', id, msg, extra),
      raw: text => {
        // Installer stdout/stderr is already line-oriented text; keep verbatim.
        for (const l of String(text).split(/\r?\n/)) if (l) this.write('raw', id, l);
      },
      transcript: () => s.lines.join('\n'),
    };
  }
}

module.exports = MLog;
