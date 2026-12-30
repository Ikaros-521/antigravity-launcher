const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const tun = require('../src/core/tun');

test('yamlScalar reads top-level scalars the way Rev writes them', () => {
  const text = [
    'mixed-port: 7897',
    'external-controller: \'\'',
    'external-controller-unix: /var/folders/nz/T/verge-mihomo.sock # comment',
    'secret: "a b"',
    'tun:',
    '  enable: false',
  ].join('\n');
  assert.equal(tun.yamlScalar(text, 'mixed-port'), '7897');
  assert.equal(tun.yamlScalar(text, 'external-controller'), null, 'empty value is "not set"');
  assert.equal(tun.yamlScalar(text, 'external-controller-unix'), '/var/folders/nz/T/verge-mihomo.sock');
  assert.equal(tun.yamlScalar(text, 'secret'), 'a b');
  assert.equal(tun.yamlScalar(text, 'enable'), null, 'indented keys are not top level');
  assert.equal(tun.yamlScalar(text, 'missing'), null);
  assert.equal(tun.yamlScalar(null, 'secret'), null);
});

test('candidates: service socket first, then the configured ones, TCP last', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agytun-'));
  const dir = path.join(home, 'Library', 'Application Support', 'io.github.clash-verge-rev.clash-verge-rev');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.yaml'), 'external-controller: 127.0.0.1:9097\nsecret: x\n');
  fs.writeFileSync(path.join(dir, 'clash-verge.yaml'), "external-controller: ''\nexternal-controller-unix: /tmp/verge-mihomo.sock\n");
  const sockets = new Set(['/var/run/clash-verge-service/users/501/verge-mihomo.sock', '/tmp/verge-mihomo.sock']);
  const list = tun.candidates({ platform: 'darwin', env: {}, home, uid: 501, exists: p => sockets.has(p) });
  assert.deepEqual(list, [
    { socketPath: '/var/run/clash-verge-service/users/501/verge-mihomo.sock', source: 'Clash Verge Rev' },
    { socketPath: '/tmp/verge-mihomo.sock', source: 'Clash Verge Rev' },
    { host: '127.0.0.1', port: 9097, source: 'Clash Verge Rev' },
  ]);
  // A stale socket path in the config that does not exist is skipped.
  sockets.delete('/tmp/verge-mihomo.sock');
  assert.equal(tun.candidates({ platform: 'darwin', env: {}, home, uid: 501, exists: p => sockets.has(p) }).length, 2);
  fs.rmSync(home, { recursive: true, force: true });
});

test('candidates: env override wins; nothing found falls back to the mihomo default port', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agytun-'));
  const env = { CLASH_CONTROLLER: 'http://127.0.0.1:9999' };
  assert.deepEqual(tun.candidates({ platform: 'linux', env, home, exists: () => false })[0],
    { host: '127.0.0.1', port: 9999, source: 'env' });
  assert.deepEqual(tun.candidates({ platform: 'win32', env: {}, home, exists: () => false }),
    [{ host: '127.0.0.1', port: 9097, source: 'mihomo' }]);
  fs.rmSync(home, { recursive: true, force: true });
});

test('request, findController and setTun against a controller on a unix socket', async t => {
  const sock = path.join(os.tmpdir(), `agytun-${process.pid}.sock`);
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: body ? JSON.parse(body) : null });
      if (req.url === '/version') { res.end(JSON.stringify({ meta: true, version: 'v1.19.35' })); return; }
      if (req.url === '/configs' && req.method === 'GET') {
        res.end(JSON.stringify({ 'mixed-port': 7897, tun: { enable: false, stack: 'Mips', 'auto-route': true, 'dns-hijack': ['any:53'] } }));
        return;
      }
      if (req.url === '/configs' && req.method === 'PATCH') { res.statusCode = 204; res.end(); return; }
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise(r => server.listen(sock, r));
  t.after(() => { server.close(); try { fs.unlinkSync(sock); } catch { /* gone */ } });

  const found = await tun.findController({
    platform: 'linux', env: { CLASH_CONTROLLER: sock, CLASH_SECRET: 's3cr3t' }, home: os.tmpdir(), exists: p => p === sock,
  });
  assert.equal(found.version, 'v1.19.35');
  assert.equal(found.secret, 's3cr3t');
  assert.equal(found.socketPath, sock);
  assert.equal(found.source, 'env');
  assert.equal(seen[0].auth, 'Bearer s3cr3t');

  // setTun sends the core's own tun block back with only "enable" flipped.
  const before = await tun.setTun(found, true);
  assert.equal(before.enable, false);
  assert.deepEqual(seen[seen.length - 1].body, { tun: { enable: true, stack: 'Mips', 'auto-route': true, 'dns-hijack': ['any:53'] } });
  await tun.setTun(found, false);
  assert.equal(seen[seen.length - 1].body.tun.enable, false);

  // A controller that is not there yields null rather than an error.
  assert.equal(await tun.findController({ platform: 'linux', env: { CLASH_CONTROLLER: '/nonexistent/x.sock' }, home: os.tmpdir(), exists: () => true }), null);
});
