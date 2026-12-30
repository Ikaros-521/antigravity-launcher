const test = require('node:test');
const assert = require('node:assert/strict');
const launch = require('../src/core/launch');

const ep = { host: '127.0.0.1', port: 10808, scheme: 'http' };
const PROXY_BLOCK = {
  HTTP_PROXY: 'http://127.0.0.1:10808', HTTPS_PROXY: 'http://127.0.0.1:10808',
  http_proxy: 'http://127.0.0.1:10808', https_proxy: 'http://127.0.0.1:10808',
  ALL_PROXY: 'socks5://127.0.0.1:10808', all_proxy: 'socks5://127.0.0.1:10808',
};
const WEBVIEW2 = 'WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS';
const WEBVIEW2_PROXY = '--proxy-server=http://127.0.0.1:10808 --proxy-bypass-list=localhost;127.0.0.1;[::1]';

test('buildLaunchArgs hands the Gemini shell no Chromium switches at all', () => {
  // Not the proxy flags, not CDP, not the user's extra flags: a native app
  // would ignore them, and the launch-args preview must not pretend otherwise.
  const args = launch.buildLaunchArgs(ep, { targetKind: 'gemini', cdpDebug: true, extraArgs: '--lang=zh-CN --x="a b"' });
  assert.deepEqual(args, []);
});

test('buildLaunchArgs keeps proxy, CDP and extra flags in order for the Electron client', () => {
  assert.deepEqual(launch.buildLaunchArgs(ep, { cdpDebug: true, extraArgs: '--lang=zh-CN' }), [
    '--proxy-server=http://127.0.0.1:10808',
    '--proxy-bypass-list=localhost;127.0.0.1;[::1]',
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    '--lang=zh-CN',
  ]);
  // Naming the default target changes nothing.
  assert.deepEqual(launch.buildLaunchArgs(ep, { targetKind: 'desktop', cdpDebug: true, extraArgs: '--lang=zh-CN' }),
    launch.buildLaunchArgs(ep, { cdpDebug: true, extraArgs: '--lang=zh-CN' }));
});

test('buildEnv carries the same proxy block for Gemini as for the Electron client', () => {
  const gemini = launch.buildEnv(ep, { targetKind: 'gemini', platform: 'darwin', env: {} });
  const desktop = launch.buildEnv(ep, { targetKind: 'desktop', platform: 'darwin', env: {} });
  for (const env of [gemini, desktop]) {
    const { NO_PROXY, no_proxy, ...rest } = env;
    assert.deepEqual(rest, PROXY_BLOCK);
    assert.equal(NO_PROXY, no_proxy);
    assert.match(NO_PROXY, /^localhost,127\.0\.0\.1,/);
  }
  assert.deepEqual(gemini, desktop);
  assert.equal(WEBVIEW2 in gemini, false);
});

test('buildEnv steers Gemini\'s WebView2 through the environment on Windows', () => {
  const env = launch.buildEnv(ep, { targetKind: 'gemini', platform: 'win32', env: {} });
  assert.equal(env[WEBVIEW2], WEBVIEW2_PROXY);
  const { [WEBVIEW2]: _, ...rest } = env;
  assert.deepEqual(rest.HTTPS_PROXY, PROXY_BLOCK.HTTPS_PROXY);
});

test('buildEnv appends the WebView2 proxy switches after any the user already set', () => {
  const env = launch.buildEnv(ep, {
    targetKind: 'gemini', platform: 'win32', env: { [WEBVIEW2]: '--disable-features=X' },
  });
  // The proxy flags are managed here and a later duplicate wins, so they go last.
  assert.equal(env[WEBVIEW2], `--disable-features=X ${WEBVIEW2_PROXY}`);
});

test('buildEnv leaves WEBVIEW2 alone for the Electron client and outside Windows', () => {
  for (const opts of [{ targetKind: 'desktop', platform: 'win32' }, { targetKind: 'gemini', platform: 'darwin' }]) {
    assert.equal(WEBVIEW2 in launch.buildEnv(ep, { ...opts, env: { [WEBVIEW2]: '--disable-features=X' } }), false);
  }
});

test('pickRunning follows an unlocated target by its conventional process name', () => {
  const list = [
    { name: 'Gemini', pid: 11 }, { name: 'GeminiAppLauncher', pid: 12 }, { name: 'gemini', pid: 13 },
    { name: 'Antigravity', pid: 14 }, { name: 'Antigravity Launcher', pid: 15 },
  ];
  // Only an exact name match counts, so the status-bar helper and this
  // launcher are never reported as stale instances of either client.
  assert.deepEqual(launch.pickRunning(list, null, 'Gemini').map(p => p.pid), [11, 13]);
  assert.deepEqual(launch.pickRunning(list, '/Applications/Gemini.app/Contents/MacOS/Gemini').map(p => p.pid), [11, 13]);
  assert.deepEqual(launch.pickRunning(list).map(p => p.pid), [14]);
});
