// Minimal RFC 6455 WebSocket client for the main process. Electron before 35
// embeds Node 20, which only exposes a global WebSocket behind
// --experimental-websocket, so the companion's CDP transport falls back to this
// where that global is missing. It covers exactly the surface CdpClient drives:
// new WebSocket(url), addEventListener, send(text), close().
const crypto = require('crypto');
const net = require('net');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE_BYTES = 256 * 1024 * 1024;
const OP = { CONT: 0x0, TEXT: 0x1, BINARY: 0x2, CLOSE: 0x8, PING: 0x9, PONG: 0xa };
const KNOWN_OPCODES = new Set(Object.values(OP));

// Client frames are always masked, and each message goes out as one final frame.
function encodeFrame(opcode, payload) {
  const len = payload.length;
  const lenBytes = len < 126 ? 0 : len < 65536 ? 2 : 8;
  const header = Buffer.allocUnsafe(2 + lenBytes + 4);
  header[0] = 0x80 | opcode;
  header[1] = 0x80 | (lenBytes === 0 ? len : lenBytes === 2 ? 126 : 127);
  let off = 2;
  if (lenBytes === 2) header.writeUInt16BE(len, off);
  else if (lenBytes === 8) header.writeBigUInt64BE(BigInt(len), off);
  off += lenBytes;
  const mask = crypto.randomBytes(4);
  mask.copy(header, off);
  const body = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) body[i] = payload[i] ^ mask[i & 3];
  return Buffer.concat([header, body]);
}

class MiniWebSocket {
  constructor(url) {
    let parsed;
    try { parsed = new URL(url); } catch { throw new SyntaxError(`Invalid WebSocket URL: ${url}`); }
    if (parsed.protocol !== 'ws:') throw new SyntaxError('MiniWebSocket only supports ws:// URLs');

    this.url = String(url);
    this._listeners = new Map();
    this._readyState = 0;
    this._incoming = Buffer.alloc(0);
    this._fragments = [];
    this._messageBytes = 0;
    this._fragmented = false;
    this._closeSent = false;
    this._closed = false;
    this._key = crypto.randomBytes(16).toString('base64');

    this._socket = net.connect({ host: parsed.hostname.replace(/^\[|\]$/g, ''), port: Number(parsed.port) || 80 });
    this._socket.on('connect', () => this._handshake(parsed));
    this._socket.on('data', chunk => this._receive(chunk));
    this._socket.on('error', err => this._fail(err));
    this._socket.on('close', () => this._finish());
  }

  get readyState() { return this._readyState; }

  addEventListener(type, fn, options) {
    if (typeof fn !== 'function') return;
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push({ fn, once: Boolean(options && options.once) });
  }

  removeEventListener(type, fn) {
    const list = this._listeners.get(type);
    if (list) this._listeners.set(type, list.filter(l => l.fn !== fn));
  }

  send(data) {
    if (this._readyState !== 1) throw new Error('WebSocket is not open');
    this._socket.write(encodeFrame(OP.TEXT, Buffer.from(String(data), 'utf8')));
  }

  close() {
    if (this._closed) return;
    if (this._readyState !== 1) {
      // Never established, so there is no close handshake to run: drop the socket.
      this._closed = true;
      this._readyState = 3;
      this._socket.destroy();
      this._emit('close', { type: 'close' });
      return;
    }
    this._closeSent = true;
    this._readyState = 2;
    this._socket.write(encodeFrame(OP.CLOSE, Buffer.from([0x03, 0xe8])));
    this._socket.end();
    // The peer answers with its own close frame; never wait on it for long.
    setTimeout(() => this._socket.destroy(), 1000).unref();
  }

  _handshake({ pathname, search, host }) {
    this._socket.write(
      `GET ${pathname}${search} HTTP/1.1\r\n` +
      `Host: ${host}\r\n` +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Key: ${this._key}\r\n` +
      'Sec-WebSocket-Version: 13\r\n' +
      '\r\n');
  }

  _receive(chunk) {
    this._incoming = this._incoming.length ? Buffer.concat([this._incoming, chunk]) : chunk;
    while (!this._closed) {
      if (this._readyState === 0 && !this._readHandshake()) return;
      const frame = this._readFrame();
      if (!frame) return;
      this._handleFrame(frame);
    }
  }

  // Returns false when the response is incomplete or the connection is done.
  _readHandshake() {
    const end = this._incoming.indexOf('\r\n\r\n');
    if (end === -1) {
      if (this._incoming.length > 16384) this._fail(new Error('WebSocket handshake response too large'));
      return false;
    }
    const lines = this._incoming.subarray(0, end).toString('latin1').split('\r\n');
    this._incoming = this._incoming.subarray(end + 4);
    const status = Number((/^HTTP\/\d(?:\.\d)? (\d{3})/.exec(lines[0]) || [])[1]);
    const headers = new Map();
    for (const line of lines.slice(1)) {
      const colon = line.indexOf(':');
      if (colon > 0) headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
    }
    const accept = crypto.createHash('sha1').update(this._key + WS_GUID).digest('base64');
    const upgraded = (headers.get('connection') || '').toLowerCase().split(',').some(v => v.trim() === 'upgrade');
    if (status !== 101 || (headers.get('upgrade') || '').toLowerCase() !== 'websocket' || !upgraded
      || headers.get('sec-websocket-accept') !== accept) {
      this._fail(new Error(`WebSocket handshake rejected (HTTP ${status || '?'})`));
      return false;
    }
    this._readyState = 1;
    this._emit('open', { type: 'open' });
    return true;
  }

  // Returns null when the buffer does not yet hold a whole frame.
  _readFrame() {
    const buf = this._incoming;
    if (buf.length < 2) return null;
    const first = buf[0];
    const fin = (first & 0x80) !== 0;
    const opcode = first & 0x0f;
    const masked = (buf[1] & 0x80) !== 0;
    let len = buf[1] & 0x7f;
    let off = 2;
    if (len === 126) {
      if (buf.length < 4) return null;
      len = buf.readUInt16BE(2);
      off = 4;
    } else if (len === 127) {
      if (buf.length < 10) return null;
      const big = buf.readBigUInt64BE(2);
      if (big > BigInt(MAX_MESSAGE_BYTES)) return this._fail(new Error('WebSocket frame too large'));
      len = Number(big);
      off = 10;
    }
    const control = (opcode & 0x8) !== 0;
    if ((first & 0x70) !== 0 || masked || !KNOWN_OPCODES.has(opcode) || (control && (!fin || len > 125))) {
      return this._fail(new Error(`WebSocket protocol violation (opcode ${opcode})`));
    }
    if (buf.length < off + len) return null;
    const payload = buf.subarray(off, off + len);
    this._incoming = buf.subarray(off + len);
    return { fin, opcode, payload };
  }

  _handleFrame({ fin, opcode, payload }) {
    if (opcode === OP.PING) return this._socket.write(encodeFrame(OP.PONG, payload));
    if (opcode === OP.PONG) return;
    if (opcode === OP.CLOSE) {
      // Echo the peer's status code so both sides record the same closure.
      if (!this._closeSent) {
        this._closeSent = true;
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
        this._socket.write(encodeFrame(OP.CLOSE, Buffer.from([code >> 8, code & 0xff])));
      }
      this._readyState = 3;
      this._closed = true;
      this._socket.end();
      this._emit('close', { type: 'close' });
      return;
    }
    if (opcode === OP.CONT) {
      if (!this._fragmented) return this._fail(new Error('WebSocket continuation without a message'));
      this._fragments.push(payload);
      this._fragmented = !fin;
    } else {
      if (this._fragmented) return this._fail(new Error('WebSocket fragmented message interleaved'));
      this._fragmented = !fin;
      this._fragments = [payload];
    }
    this._messageBytes += payload.length;
    if (this._messageBytes > MAX_MESSAGE_BYTES) return this._fail(new Error('WebSocket message too large'));
    // Pieces are joined as bytes so a multi-byte character split across
    // fragments survives; CDP only ever sends text.
    if (!this._fragmented) {
      const data = Buffer.concat(this._fragments).toString('utf8');
      this._fragments = [];
      this._messageBytes = 0;
      this._emit('message', { type: 'message', data });
    }
  }

  _emit(type, event) {
    const list = this._listeners.get(type);
    if (!list || list.length === 0) return;
    const firing = list.slice();
    this._listeners.set(type, list.filter(l => !l.once));
    for (const { fn } of firing) {
      try { fn(event); } catch { /* a listener must not take the transport down */ }
    }
  }

  _fail(err) {
    if (this._closed) return;
    this._closed = true;
    this._readyState = 3;
    this._socket.destroy();
    this._emit('error', { type: 'error', error: err, message: err && err.message });
    this._emit('close', { type: 'close' });
  }

  _finish() {
    if (this._closed) return;
    this._closed = true;
    this._readyState = 3;
    this._emit('close', { type: 'close' });
  }
}

module.exports = { MiniWebSocket, encodeFrame };
