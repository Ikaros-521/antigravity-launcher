const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const cdp = require('../src/core/companion-cdp');
const { MiniWebSocket, encodeFrame } = require('../src/core/ws-mini');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

// Guards every await on a socket so a regression fails instead of hanging.
const within = (promise, ms = 4000) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('timed out')), ms);
  promise.then(value => { clearTimeout(timer); resolve(value); }, err => { clearTimeout(timer); reject(err); });
});
const nextEvent = (target, event) => within(new Promise(resolve => target.addEventListener(event, resolve, { once: true })));
const nextEmit = (emitter, event) => within(new Promise(resolve => emitter.once(event, resolve)));
const waitFor = async (predicate, ms = 4000) => {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};

// Server → client headers, the way Chromium writes them: unmasked, shortest
// length marker that fits.
function serverHeader(byte0, len) {
  if (len < 126) return Buffer.from([byte0, len]);
  const size = len < 65536 ? 4 : 10;
  const b = Buffer.alloc(size);
  b[0] = byte0;
  b[1] = len < 65536 ? 126 : 127;
  if (size === 4) b.writeUInt16BE(len, 2);
  else b.writeBigUInt64BE(BigInt(len), 2);
  return b;
}

// A hand-rolled server, so the client is exercised against a separate
// implementation of the framing rather than against itself.
class FakeWsServer extends EventEmitter {
  constructor({ rejectWith = '', wrongAccept = false } = {}) {
    super();
    this.rejectWith = rejectWith;
    this.wrongAccept = wrongAccept;
    this.handshake = null;
    this.frames = [];
    this.buffer = Buffer.alloc(0);
    this.socket = null;
  }

  start() {
    return new Promise(resolve => {
      this.server = net.createServer(socket => {
        this.socket = socket;
        socket.on('data', chunk => this.receive(chunk));
      });
      this.server.listen(0, '127.0.0.1', () => {
        this.port = this.server.address().port;
        resolve(this);
      });
    });
  }

  stop() {
    this.socket?.destroy();
    this.server.close();
  }

  url(pathname = '/') {
    return `ws://127.0.0.1:${this.port}${pathname}`;
  }

  receive(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      if (!this.handshake) {
        const end = this.buffer.indexOf('\r\n\r\n');
        if (end === -1) return;
        const [requestLine, ...lines] = this.buffer.subarray(0, end).toString().split('\r\n');
        this.buffer = this.buffer.subarray(end + 4);
        const headers = {};
        for (const line of lines) {
          const colon = line.indexOf(':');
          headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim();
        }
        this.handshake = { requestLine, headers };
        if (this.rejectWith) {
          this.socket.end(`HTTP/1.1 ${this.rejectWith}\r\nConnection: close\r\n\r\n`);
          return;
        }
        const accept = crypto.createHash('sha1').update(headers['sec-websocket-key'] + WS_GUID).digest('base64');
        this.socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
          + `Sec-WebSocket-Accept: ${this.wrongAccept ? 'nope' : accept}\r\n\r\n`);
        this.emit('handshake', this.handshake);
        continue;
      }
      const frame = this.readFrame();
      if (!frame) return;
      this.frames.push(frame);
      this.emit('frame', frame);
    }
  }

  readFrame() {
    const buf = this.buffer;
    if (buf.length < 2) return null;
    const fin = (buf[0] & 0x80) !== 0;
    const opcode = buf[0] & 0x0f;
    const masked = (buf[1] & 0x80) !== 0;
    const lenMarker = buf[1] & 0x7f;
    let len = lenMarker;
    let off = 2;
    if (lenMarker === 126) {
      if (buf.length < 4) return null;
      len = buf.readUInt16BE(2);
      off = 4;
    } else if (lenMarker === 127) {
      if (buf.length < 10) return null;
      len = Number(buf.readBigUInt64BE(2));
      off = 10;
    }
    if (masked) off += 4;
    if (buf.length < off + len) return null;
    const mask = masked ? buf.subarray(off - 4, off) : null;
    const payload = Buffer.from(buf.subarray(off, off + len));
    if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
    this.buffer = buf.subarray(off + len);
    return { fin, opcode, masked, lenMarker, payload };
  }

  sendText(text) {
    const payload = Buffer.from(text, 'utf8');
    this.socket.write(Buffer.concat([serverHeader(0x81, payload.length), payload]));
  }

  // firstOpcode 0x1 starts a message, 0x0 continues it.
  sendFragment(firstOpcode, chunk, fin) {
    this.socket.write(Buffer.concat([serverHeader((fin ? 0x80 : 0) | firstOpcode, chunk.length), chunk]));
  }

  sendPing(text) {
    const payload = Buffer.from(text, 'utf8');
    this.socket.write(Buffer.concat([serverHeader(0x89, payload.length), payload]));
  }

  sendClose(code) {
    this.socket.write(Buffer.concat([serverHeader(0x88, 2), Buffer.from([code >> 8, code & 0xff])]));
  }
}

async function connected(t, pathname = '/') {
  const server = await new FakeWsServer().start();
  const ws = new MiniWebSocket(server.url(pathname));
  t.after(() => server.stop());
  await nextEvent(ws, 'open');
  return { server, ws };
}

test('encodeFrame masks client frames with the length markers from RFC 6455', () => {
  const hello = encodeFrame(0x1, Buffer.from('Hello'));
  assert.equal(hello[0], 0x81);
  assert.equal(hello[1], 0x85);
  assert.equal(hello.length, 2 + 4 + 5);
  const mask = hello.subarray(2, 6);
  assert.deepEqual(Buffer.from(hello.subarray(6).map((b, i) => b ^ mask[i & 3])).toString(), 'Hello');

  assert.equal(encodeFrame(0x1, Buffer.alloc(125))[1], 0xfd);
  const medium = encodeFrame(0x1, Buffer.alloc(126));
  assert.equal(medium[1], 0xfe);
  assert.equal(medium.readUInt16BE(2), 126);
  const mediumMax = encodeFrame(0x1, Buffer.alloc(65535));
  assert.equal(mediumMax[1], 0xfe);
  assert.equal(mediumMax.readUInt16BE(2), 65535);

  const huge = encodeFrame(0x1, Buffer.alloc(65536));
  assert.equal(huge[1], 0xff);
  // Same length bytes as the RFC's 65536-byte single-frame example.
  assert.deepEqual([...huge.subarray(2, 10)], [0, 0, 0, 0, 0, 1, 0, 0]);
});

test('handshakes, exchanges text both ways, and reports a server close once', async t => {
  const { server, ws } = await connected(t, '/devtools/page/1');

  assert.equal(server.handshake.requestLine, 'GET /devtools/page/1 HTTP/1.1');
  assert.equal(server.handshake.headers.host, `127.0.0.1:${server.port}`);
  assert.equal(server.handshake.headers.upgrade.toLowerCase(), 'websocket');
  assert.equal(server.handshake.headers.connection.toLowerCase(), 'upgrade');
  assert.equal(server.handshake.headers['sec-websocket-version'], '13');
  assert.match(server.handshake.headers['sec-websocket-key'], /^[A-Za-z0-9+/]{22}==$/);

  const text = 'ping 汉字 ✓';
  const message = nextEvent(ws, 'message');
  ws.send(text);
  const frame = await nextEmit(server, 'frame');
  assert.deepEqual([frame.fin, frame.opcode, frame.masked, frame.lenMarker], [true, 0x1, true, Buffer.byteLength(text)]);
  assert.equal(frame.payload.toString('utf8'), text);

  server.sendText('pong 汉字 ✓');
  assert.equal((await message).data, 'pong 汉字 ✓');

  const closed = nextEvent(ws, 'close');
  server.sendClose(1001);
  await closed;
  assert.equal(ws.readyState, 3);
});

test('payloads around the 64 KiB boundary travel as single frames in each direction', async t => {
  const { server, ws } = await connected(t);

  for (const n of [125, 126, 127, 65535]) {
    ws.send('y'.repeat(n));
    const frame = await nextEmit(server, 'frame');
    assert.deepEqual([frame.lenMarker, frame.payload.length], [n < 126 ? n : 126, n]);
  }

  // The injected companion bundle is about this size, so this is the real
  // shape of the attach call.
  const big = 'x'.repeat(70000) + '尾巴';
  ws.send(big);
  const frame = await nextEmit(server, 'frame');
  assert.deepEqual([frame.lenMarker, frame.payload.toString('utf8')], [127, big]);
  const message = nextEvent(ws, 'message');
  server.sendText(big);
  assert.equal((await message).data, big);
});

test('a fragmented server message is reassembled as bytes, even split inside a character', async t => {
  const { server, ws } = await connected(t);
  const message = nextEvent(ws, 'message');
  const bytes = Buffer.from('a€b', 'utf8'); // € is E2 82 AC
  server.sendFragment(0x1, bytes.subarray(0, 2), false);
  server.sendFragment(0x0, bytes.subarray(2, 3), false);
  server.sendFragment(0x0, bytes.subarray(3), true);
  assert.equal((await message).data, 'a€b');
});

test('pings are answered with pongs and the RFC 6455 example frames decode', async t => {
  // Known answer from RFC 6455 §1.3, guarding the test server's own accept math.
  assert.equal(
    crypto.createHash('sha1').update('dGhlIHNhbXBsZSBub25jZQ==' + WS_GUID).digest('base64'),
    's3pPLMBiTxaQ9kYGzzhZRbK+xOo=');

  // Guards this file's own framing helper before it is trusted anywhere else.
  assert.deepEqual([...serverHeader(0x81, 5)], [0x81, 0x05]);
  assert.deepEqual([...serverHeader(0x81, 256)], [0x81, 126, 1, 0]);
  assert.deepEqual([...serverHeader(0x81, 65536)], [0x81, 127, 0, 0, 0, 0, 0, 1, 0, 0]);

  const { server, ws } = await connected(t);

  server.sendPing('hb');
  const pong = await nextEmit(server, 'frame');
  assert.deepEqual([pong.opcode, pong.payload.toString('utf8')], [0xa, 'hb']);

  // RFC 6455 §5.7: "Hello" in one unmasked frame, then 256- and 65536-byte payloads.
  const first = nextEvent(ws, 'message');
  server.socket.write(Buffer.from([0x81, 0x05, 0x48, 0x65, 0x6c, 0x6c, 0x6f]));
  assert.equal((await first).data, 'Hello');

  const medium = nextEvent(ws, 'message');
  server.socket.write(Buffer.concat([Buffer.from([0x81, 0x7e, 0x01, 0x00]), Buffer.alloc(256, 0x2a)]));
  assert.equal((await medium).data, '*'.repeat(256));

  const huge = nextEvent(ws, 'message');
  server.socket.write(Buffer.concat([Buffer.from([0x81, 0x7f, 0, 0, 0, 0, 0, 1, 0, 0]), Buffer.alloc(65536, 0x2a)]));
  assert.equal((await huge).data.length, 65536);
});

test('a non-101 response or a wrong accept key fails the handshake', async t => {
  for (const [options, expected] of [
    [{ rejectWith: '403 Forbidden' }, /handshake rejected \(HTTP 403\)/],
    [{ wrongAccept: true }, /handshake rejected \(HTTP 101\)/],
  ]) {
    const server = await new FakeWsServer(options).start();
    t.after(() => server.stop());
    const ws = new MiniWebSocket(server.url());
    let opened = false;
    ws.addEventListener('open', () => { opened = true; });
    // Listened for up front: close follows error immediately.
    const error = nextEvent(ws, 'error');
    const closed = nextEvent(ws, 'close');
    assert.match((await error).message, expected);
    await closed;
    assert.deepEqual([opened, ws.readyState], [false, 3]);
  }
});

test('refused connections, unsupported URLs and sends before open are reported, not hung', async t => {
  assert.throws(() => new MiniWebSocket('wss://127.0.0.1:1/x'), /ws:\/\//);
  assert.throws(() => new MiniWebSocket('not a url'), /Invalid WebSocket URL/);

  const probe = net.createServer();
  const port = await new Promise(resolve => {
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

  const ws = new MiniWebSocket(`ws://127.0.0.1:${port}/`);
  assert.throws(() => ws.send('early'), /not open/);
  const error = await nextEvent(ws, 'error');
  assert.equal(error.error.code, 'ECONNREFUSED');

  // close() while still connecting resolves immediately with a close event.
  const pending = new MiniWebSocket(`ws://127.0.0.1:${port}/`);
  const closed = nextEvent(pending, 'close');
  pending.close();
  await closed;
  assert.equal(pending.readyState, 3);
});

test('close() sends a normal-closure frame and a peer close frame is echoed', async t => {
  const peer = await connected(t);
  peer.server.sendClose(1001);
  await nextEvent(peer.ws, 'close');
  const echoed = await nextEmit(peer.server, 'frame');
  assert.deepEqual([echoed.opcode, echoed.masked, echoed.payload.readUInt16BE(0)], [0x8, true, 1001]);

  const own = await connected(t);
  const frame = nextEmit(own.server, 'frame');
  own.ws.close();
  const sent = await frame;
  assert.deepEqual([sent.opcode, sent.masked, sent.payload.readUInt16BE(0)], [0x8, true, 1000]);
  // CLOSING until the peer goes away; then CLOSED, with one close event.
  assert.equal(own.ws.readyState, 2);
  const closed = nextEvent(own.ws, 'close');
  own.server.socket.destroy();
  await closed;
  assert.equal(own.ws.readyState, 3);
});

test('CdpClient speaks CDP over MiniWebSocket', async t => {
  const server = await new FakeWsServer().start();
  t.after(() => server.stop());
  server.on('frame', frame => {
    const msg = JSON.parse(frame.payload.toString());
    server.sendText(JSON.stringify({ id: msg.id, result: { echo: msg.method } }));
  });

  const client = await cdp.CdpClient.connect(server.url('/devtools/page/1'), { WebSocketCtor: MiniWebSocket });
  t.after(() => client.close());
  assert.deepEqual(await client.send('Runtime.enable'), { echo: 'Runtime.enable' });

  const bound = new Promise(resolve => client.on('Runtime.bindingCalled', resolve));
  server.sendText(JSON.stringify({
    method: 'Runtime.bindingCalled',
    params: { name: cdp.EVENT_BINDING, payload: '{"type":"sound","kind":"question"}' },
  }));
  assert.deepEqual(await within(bound), { name: cdp.EVENT_BINDING, payload: '{"type":"sound","kind":"question"}' });

  // A request nobody answers rejects instead of hanging.
  server.removeAllListeners('frame');
  await assert.rejects(client.send('No.reply', {}, 150), /CDP timeout: No\.reply/);
});

test('resolveWebSocketCtor prefers an explicit constructor, then the global, then the fallback', () => {
  const explicit = function Explicit() {};
  const native = function Native() {};
  assert.equal(cdp.resolveWebSocketCtor(explicit, { WebSocket: native }), explicit);
  assert.equal(cdp.resolveWebSocketCtor(undefined, { WebSocket: native }), native);
  // What Electron 33's main process exposes: fetch, but no WebSocket.
  assert.equal(cdp.resolveWebSocketCtor(undefined, { fetch() {} }), MiniWebSocket);
});

test('createCompanionManager attaches and relays events over the default transport', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ws-mini-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const portFile = path.join(dir, 'DevToolsActivePort');
  const cfg = { soundAlerts: true, soundVolume: 0.75, groupBadges: true };

  // Both ways the default can resolve: the platform WebSocket where it exists
  // (Node 22+, Electron 35+), and the fallback where it does not.
  for (const WebSocketCtor of [undefined, MiniWebSocket]) {
    const server = await new FakeWsServer().start();
    t.after(() => server.stop());
    fs.writeFileSync(portFile, `${server.port}\n/devtools/browser/mock\n`);
    server.on('frame', frame => {
      const msg = JSON.parse(frame.payload.toString());
      server.sendText(JSON.stringify({
        id: msg.id,
        result: msg.method === 'Runtime.evaluate' ? { result: { value: 'ok' } } : {},
      }));
    });

    const sounds = [];
    const mgr = cdp.createCompanionManager({
      portFile,
      getConfig: () => cfg,
      onSound: e => sounds.push(e),
      WebSocketCtor,
      fetchFn: async () => ({
        ok: true,
        async json() {
          return [{
            id: 'page-1',
            type: 'page',
            url: 'vscode-file://vscode-app/workbench.html',
            title: 'Antigravity',
            webSocketDebuggerUrl: server.url('/devtools/page/1'),
          }];
        },
      }),
    });
    t.after(() => mgr.stop());

    const snap = await mgr.syncOnce();
    assert.equal(snap.attached, true);
    assert.ok(server.frames.some(f => f.payload.toString().includes('"Runtime.addBinding"')));

    // The whole inject bundle must arrive intact and in one frame, whichever
    // length marker it needs.
    const [inject] = server.frames.map(f => ({ frame: f, msg: JSON.parse(f.payload.toString()) }))
      .filter(x => x.msg.method === 'Runtime.evaluate');
    assert.equal(inject.msg.params.expression, cdp.buildInjectExpression(cfg));
    const bytes = Buffer.byteLength(JSON.stringify(inject.msg.params));
    assert.equal(inject.frame.lenMarker, bytes < 126 ? bytes : bytes < 65536 ? 126 : 127);

    server.sendText(JSON.stringify({
      method: 'Runtime.bindingCalled',
      params: {
        name: cdp.EVENT_BINDING,
        payload: JSON.stringify({ type: 'sound', kind: 'complete', title: 'Ship it', playedLocally: false }),
      },
    }));
    await waitFor(() => sounds.length === 1);
    assert.deepEqual(sounds.map(e => [e.kind, e.title, e.playedLocally]), [['complete', 'Ship it', false]]);
  }
});
