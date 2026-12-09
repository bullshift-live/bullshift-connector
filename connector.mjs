import { constants, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:tls';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket, { createWebSocketStream } from 'ws';

const MAX_FRAME = 8192;
const MAX_TEXT = 1024;
const MAX_EXPIRY = 60_000;
const REQUEST_TIMEOUT = 10_000;

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function relayUrl() {
  const url = new URL(required('RELAY_URL'));
  const loopback = ['127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'wss:' && !(url.protocol === 'ws:' && loopback)) ||
      url.href !== `${url.origin}/connector`) {
    throw new Error('RELAY_URL must be a wss:// or loopback ws:// URL ending in /connector');
  }
  return url;
}

function parseRequest(bytes) {
  let request;
  try {
    request = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return;
  }

  const now = Date.now();
  if (request?.v !== 1 || request.op !== 'echo' ||
      typeof request.id !== 'string' || request.id.length === 0 || request.id.length > 128 ||
      !Number.isSafeInteger(request.expiresAt) ||
      request.expiresAt <= now || request.expiresAt > now + MAX_EXPIRY ||
      typeof request.args?.text !== 'string' || Buffer.byteLength(request.args.text) > MAX_TEXT ||
      Object.keys(request).length !== 5 || Object.keys(request.args).length !== 1) return;

  return request;
}

function serveRequest(socket, peer) {
  socket.on('error', () => socket.destroy());
  const certificate = socket.getPeerX509Certificate();
  if (!socket.authorized || socket.isSessionReused() || !certificate?.raw.equals(peer.raw)) {
    socket.destroy();
    return;
  }

  const chunks = [];
  let size = 0;
  socket.on('data', function read(chunk) {
    const newline = chunk.indexOf(0x0a);
    size += chunk.length;
    if (size > MAX_FRAME || (newline !== -1 && newline !== chunk.length - 1)) {
      socket.destroy();
      return;
    }
    if (newline === -1) {
      chunks.push(chunk);
      return;
    }

    socket.removeListener('data', read);
    chunks.push(chunk.subarray(0, newline));
    const request = parseRequest(Buffer.concat(chunks, size - 1));
    if (!request) {
      socket.destroy();
      return;
    }

    const { id, args: { text } } = request;
    socket.end(`${JSON.stringify({ v: 1, id, result: { text } })}\n`);
  });
}

function connect(url, token, server, signal) {
  return new Promise((resolve) => {
    const websocket = new WebSocket(url, {
      headers: { Authorization: `Bearer ${token}` },
      rejectUnauthorized: true,
      handshakeTimeout: REQUEST_TIMEOUT,
      maxPayload: 64 * 1024,
      perMessageDeflate: false,
    });
    let timer;
    const stop = () => websocket.terminate();
    signal.addEventListener('abort', stop, { once: true });
    websocket.on('error', () => {
      if (!signal.aborted) console.error('Connector relay connection failed');
    });
    websocket.once('close', () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      resolve();
    });
    websocket.once('open', () => {
      const transport = createWebSocketStream(websocket);
      transport.on('error', stop);
      websocket.prependListener('message', (_data, binary) => {
        if (!binary) transport.destroy();
      });
      websocket.prependOnceListener('message', (_data, binary) => {
        if (!binary) return;
        timer = setTimeout(stop, REQUEST_TIMEOUT);
        // Node's TLS server authenticates and wraps the supplied Duplex without a listener socket.
        server.emit('connection', transport);
      });
      console.log('Connector waiting for Desktop');
    });
  });
}

async function main() {
  const url = relayUrl();
  const token = required('RELAY_TOKEN');
  if (token.length > 512 || token.trim() !== token || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) {
    throw new Error('RELAY_TOKEN must be a valid bearer token');
  }
  const ca = readFileSync(required('PEER_CERT_FILE'));
  const peer = new X509Certificate(ca);
  const server = createServer({
    key: readFileSync(required('KEY_FILE')),
    cert: readFileSync(required('CERT_FILE')),
    ca,
    minVersion: 'TLSv1.3',
    maxVersion: 'TLSv1.3',
    requestCert: true,
    rejectUnauthorized: true,
    secureOptions: constants.SSL_OP_NO_TICKET,
  }, (socket) => serveRequest(socket, peer));
  server.on('tlsClientError', (_error, socket) => socket.destroy());

  const shutdown = new AbortController();
  process.once('SIGINT', () => shutdown.abort());
  process.once('SIGTERM', () => shutdown.abort());
  while (!shutdown.signal.aborted) {
    await connect(url, token, server, shutdown.signal);
    try {
      await delay(250, undefined, { signal: shutdown.signal });
    } catch (error) {
      if (error.name !== 'AbortError') throw error;
    }
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
