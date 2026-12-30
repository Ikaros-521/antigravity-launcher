const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const EXE = process.platform === 'win32' ? 'Antigravity.exe' : 'Antigravity';
// The Gemini desktop app is a native shell (Swift + WKWebView on macOS, a
// Win32 shell around WebView2 on Windows), not an Electron build, so there is
// no language server to confirm it by: its bundle id is the proof instead.
const GEMINI_EXE = process.platform === 'win32' ? 'Gemini.exe' : 'Gemini';
const GEMINI_BUNDLE_ID = 'com.google.GeminiMacOS';

function exists(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

// Depth-limited walk: a full recursive scan of LOCALAPPDATA\Programs can hit
// node_modules trees with hundreds of thousands of entries.
function findFile(root, name, maxDepth) {
  if (!root || !fs.existsSync(root)) return null;
  const stack = [[root, 0]];
  while (stack.length) {
    const [dir, depth] = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isFile() && e.name.toLowerCase() === name.toLowerCase()) return full;
      if (e.isDirectory() && depth + 1 < maxDepth && !/node_modules|\.git$/.test(e.name)) {
        stack.push([full, depth + 1]);
      }
    }
  }
  return null;
}

// The language server ships next to the binary; its presence is what proves this
// is a real Antigravity install rather than an unrelated same-named exe.
// macOS keeps it at Contents/Resources/bin/language_server (no "app" segment).
function languageServerFor(exePath) {
  if (process.platform === 'darwin') {
    const contents = path.dirname(path.dirname(exePath)); // .../Foo.app/Contents
    const hits = [
      path.join(contents, 'Resources', 'bin', 'language_server'),
      path.join(contents, 'Resources', 'app', 'bin', 'language_server'),
    ];
    return hits.find(exists) || null;
  }
  const root = path.join(path.dirname(exePath), 'resources');
  const ls = path.join(root, 'bin', process.platform === 'win32' ? 'language_server.exe' : 'language_server');
  return exists(ls) ? ls : null;
}

// This launcher is itself an app called "Antigravity Launcher", which also
// matches /antigrav/ when scanning the install dirs. Picking it as the target
// makes the launcher re-exec itself; the copy then dies on the single-instance
// lock before a window ever appears, so nothing opens and nothing is logged.
const WRAPPER_NAME = /launcher|proxy/i;

// .../Foo.app/Contents/MacOS/Foo -> walk up three levels to reach "Foo.app".
function macAppDir(exePath) {
  return path.dirname(path.dirname(path.dirname(exePath)));
}
function macAppName(exePath) {
  return path.basename(macAppDir(exePath));
}

function isTargetCandidate(exePath) {
  if (!exePath) return false;
  if (process.platform !== 'darwin') return true;
  return !WRAPPER_NAME.test(macAppName(exePath));
}

function readMacPlistString(appDir, key) {
  try {
    const plist = fs.readFileSync(path.join(appDir, 'Contents', 'Info.plist'), 'utf8');
    const m = plist.match(new RegExp(`${key}[\\s\\S]{0,80}?<string>([^<]+)<\\/string>`));
    if (m) return m[1].trim();
  } catch { /* fall through to the caller's default */ }
  return null;
}

function readMacBundleExec(appDir, fallback = EXE) {
  // An unreadable plist still leaves the conventional executable name.
  return readMacPlistString(appDir, 'CFBundleExecutable') || fallback;
}

function macAppDirs(env = process.env) {
  return ['/Applications', path.join(env.HOME || '', 'Applications')];
}

function macCandidates(dirs = macAppDirs()) {
  const out = [];
  for (const d of dirs) {
    if (!fs.existsSync(d)) continue;
    let names;
    try { names = fs.readdirSync(d); } catch { continue; }
    for (const name of names) {
      if (!/antigrav/i.test(name)) continue;
      if (WRAPPER_NAME.test(name)) continue; // never target our own bundle
      const app = path.join(d, name);
      const exec = path.join(app, 'Contents', 'MacOS', readMacBundleExec(app));
      if (!exists(exec)) continue;
      // Second confirmation, same rule as the Windows scan: the real client
      // ships the language server, a same-named wrapper does not.
      if (!languageServerFor(exec) && name !== 'Antigravity.app') continue;
      out.push(exec);
    }
  }
  return out;
}

function winCandidates() {
  const la = process.env.LOCALAPPDATA || '';
  const pf = process.env['ProgramFiles'] || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  return [
    path.join(la, 'Programs', 'antigravity', EXE),
    path.join(la, 'Programs', 'Antigravity', EXE),
    path.join(pf, 'Antigravity', EXE),
    path.join(pf86, 'Antigravity', EXE),
  ];
}

function linuxCandidates() {
  const out = [
    '/opt/Antigravity/antigravity', '/opt/Antigravity/Antigravity',
    '/usr/local/bin/antigravity', '/usr/bin/antigravity',
    path.join(process.env.HOME || '', '.local', 'bin', 'antigravity'),
  ];
  // .desktop Exec= lines are the most reliable pointer on Linux — packagers put
  // the real path there and nothing else does.
  for (const dir of [path.join(process.env.HOME || '', '.local', 'share', 'applications'), '/usr/share/applications']) {
    if (!fs.existsSync(dir)) continue;
    let files;
    try { files = fs.readdirSync(dir); } catch { continue; }
    for (const f of files) {
      if (!/antigrav/i.test(f) || !f.endsWith('.desktop')) continue;
      try {
        const exec = fs.readFileSync(path.join(dir, f), 'utf8').match(/^Exec=(.+)$/m);
        if (exec) out.push(exec[1].trim().replace(/"%?"$/g, '').replace(/ %u$/, '').trim());
      } catch { /* skip unreadable desktop file */ }
    }
  }
  return out;
}

function detect() {
  const candidates = process.platform === 'darwin'
    ? macCandidates()
    : process.platform === 'win32' ? winCandidates() : linuxCandidates();

  for (const c of candidates) {
    if (c && exists(c)) return pack(c, 'auto:known-location');
  }

  if (process.platform === 'win32') {
    const hit = findFile(path.join(process.env.LOCALAPPDATA || '', 'Programs'), EXE, 3);
    if (hit) return pack(hit, 'auto:scan');
  }
  if (process.platform === 'darwin') {
    const hit = spawnSync('mdfind', ['kMDItemFSName == "Antigravity.app"'], { encoding: 'utf8', timeout: 4000 });
    const app = (hit.stdout || '').split('\n').map(s => s.trim()).find(Boolean);
    if (app && !WRAPPER_NAME.test(path.basename(app))) {
      const exec = path.join(app, 'Contents', 'MacOS', readMacBundleExec(app));
      if (exists(exec) && isTargetCandidate(exec)) return pack(exec, 'auto:mdfind');
    }
  }

  return { found: false, path: null, candidates };
}

function pack(exePath, source) {
  return {
    found: true,
    path: fs.realpathSync(exePath),
    source,
    languageServer: languageServerFor(exePath),
    processName: process.platform === 'win32' ? 'Antigravity.exe' : 'Antigravity',
  };
}

// --- the Gemini desktop app --------------------------------------------------

// Unofficial "Gemini" wrappers are plentiful, so only Google's own bundle id
// counts as the real client. A saved path is re-checked as loosely as
// Antigravity's: it must exist and must not be the launcher helper inside the
// bundle.
function isGeminiCandidate(exePath) {
  if (!exePath || !exists(exePath)) return false;
  if (process.platform !== 'darwin') return true;
  return !WRAPPER_NAME.test(macAppName(exePath));
}

function isGeminiBundle(appDir) {
  return readMacPlistString(appDir, 'CFBundleIdentifier') === GEMINI_BUNDLE_ID;
}

function geminiExecIn(appDir) {
  return path.join(appDir, 'Contents', 'MacOS', readMacBundleExec(appDir, GEMINI_EXE));
}

function geminiMacCandidates(dirs = macAppDirs()) {
  const out = [];
  for (const d of dirs) {
    let names;
    try { names = fs.readdirSync(d); } catch { continue; }
    for (const name of names) {
      if (!/^gemini/i.test(name) || WRAPPER_NAME.test(name)) continue;
      const app = path.join(d, name);
      if (!isGeminiBundle(app)) continue;
      const exec = geminiExecIn(app);
      if (exists(exec)) out.push(exec);
    }
  }
  return out;
}

function geminiWinCandidates(env = process.env, exe = GEMINI_EXE) {
  const la = env.LOCALAPPDATA || '';
  const pf = env['ProgramFiles'] || 'C:\\Program Files';
  const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  return [
    path.join(la, 'Google', 'Gemini', exe),
    path.join(la, 'Programs', 'Gemini', exe),
    path.join(pf, 'Google', 'Gemini', exe),
    path.join(pf86, 'Google', 'Gemini', exe),
  ];
}

// Google ships no Linux build, so there a manual choice is the only way in.
function detectGemini() {
  const candidates = process.platform === 'darwin'
    ? geminiMacCandidates()
    : process.platform === 'win32' ? geminiWinCandidates() : [];
  for (const c of candidates) {
    if (c && exists(c)) return packGemini(c, 'auto:known-location');
  }
  if (process.platform === 'win32') {
    const hit = findFile(path.join(process.env.LOCALAPPDATA || '', 'Google'), GEMINI_EXE, 3);
    if (hit) return packGemini(hit, 'auto:scan');
  }
  if (process.platform === 'darwin') {
    const hit = spawnSync('mdfind', [`kMDItemCFBundleIdentifier == "${GEMINI_BUNDLE_ID}"`],
      { encoding: 'utf8', timeout: 4000 });
    const app = (hit.stdout || '').split('\n').map(s => s.trim()).find(Boolean);
    if (app && !WRAPPER_NAME.test(path.basename(app)) && isGeminiBundle(app)) {
      const exec = geminiExecIn(app);
      if (exists(exec) && isGeminiCandidate(exec)) return packGemini(exec, 'auto:mdfind');
    }
  }
  return { found: false, path: null, candidates, kind: 'gemini' };
}

function packGemini(exePath, source) {
  const real = fs.realpathSync(exePath);
  return {
    found: true,
    kind: 'gemini',
    path: real,
    source,
    processName: GEMINI_EXE,
    // Readable only on macOS (from the bundle's Info.plist); shown in CH02.
    version: process.platform === 'darwin'
      ? readMacPlistString(macAppDir(real), 'CFBundleShortVersionString')
      : null,
  };
}

// --- the terminal CLI (agy) --------------------------------------------------

const CLI_EXE = process.platform === 'win32' ? 'agy.exe' : 'agy';

function cliCandidates({ platform = process.platform, env = process.env } = {}) {
  const la = env.LOCALAPPDATA || '';
  const home = env.HOME || env.USERPROFILE || '';
  const out = [
    path.join(la, 'agy', 'bin', CLI_EXE),
    path.join(home, '.agy', 'bin', CLI_EXE),
    path.join(home, '.local', 'bin', CLI_EXE),
  ];
  // Gemini.app ships its own agy next to its helpers; on a machine that never
  // ran `agy install` that copy is the only CLI there is.
  if (platform === 'darwin') {
    for (const d of macAppDirs(env)) out.push(path.join(d, 'Gemini.app', 'Contents', 'Helpers', CLI_EXE));
  }
  if (platform !== 'win32') out.push(path.join('/usr/local/bin', CLI_EXE));
  return out;
}

// The CLI also supports `agy install`, which may have put itself on PATH
// somewhere outside the usual folders; trust the shell before giving up.
function cliOnPath() {
  const lookup = process.platform === 'win32'
    ? spawnSync('where', [CLI_EXE], { encoding: 'utf8', timeout: 4000, windowsHide: true })
    : spawnSync('sh', ['-c', `command -v ${CLI_EXE}`], { encoding: 'utf8', timeout: 4000 });
  const hit = (lookup.stdout || '').split('\n').map(s => s.trim()).find(Boolean);
  return hit && exists(hit) ? hit : null;
}

function detectCli() {
  for (const c of cliCandidates()) {
    if (c && exists(c)) return packCli(c, 'auto:known-location');
  }
  const onPath = cliOnPath();
  if (onPath) return packCli(onPath, 'auto:path');
  return { found: false, path: null, kind: 'cli' };
}

function packCli(exePath, source) {
  return {
    found: true,
    path: fs.realpathSync(exePath),
    source,
    kind: 'cli',
    processName: CLI_EXE,
  };
}

module.exports = {
  detect, exists, pack, isTargetCandidate, macCandidates,
  detectGemini, packGemini, isGeminiCandidate, geminiMacCandidates, geminiWinCandidates, isGeminiBundle,
  readMacPlistString, macAppName, macAppDir, macAppDirs, GEMINI_EXE, GEMINI_BUNDLE_ID,
  detectCli, packCli, cliCandidates, CLI_EXE,
};
