import { constants, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createSecureContext, createServer } from 'node:tls';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket, { createWebSocketStream } from 'ws';

const MAX_FRAME = 8192;
const MAX_TEXT = 1024;
const MAX_QUERY = 512;
const MAX_REPLY = 16_384;
const MAX_EXPIRY = 60_000;
const REQUEST_TIMEOUT = 10_000;

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function relayUrl(value) {
  const url = new URL(value);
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
  if (request?.v !== 1 || !['echo', 'gmail.search'].includes(request.op) ||
      typeof request.id !== 'string' || request.id.length === 0 || request.id.length > 128 ||
      !Number.isSafeInteger(request.expiresAt) ||
      request.expiresAt <= now || request.expiresAt > now + MAX_EXPIRY ||
      !Object.hasOwn(request, 'args') || Object.keys(request).length !== 5) return;

  if (request.op === 'echo' && (typeof request.args?.text !== 'string' ||
      Buffer.byteLength(request.args.text) > MAX_TEXT || Object.keys(request.args).length !== 1)) return;

  return request;
}

async function serveGmailSearch(socket, { id, expiresAt, args }, searchGmail, connectionSignal) {
  const envelope = { v: 1, id };
  const fail = code => socket.end(`${JSON.stringify({ ...envelope, error: { code } })}\n`);
  const query = typeof args?.query === 'string' ? args.query.trim() : '';
  if (!query || Buffer.byteLength(query) > MAX_QUERY || Object.keys(args).length !== 1) {
    fail('INVALID_QUERY');
    return;
  }
  if (!searchGmail) {
    fail('GMAIL_AUTH_REQUIRED');
    return;
  }

  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, connectionSignal]);
  const deadline = Math.min(Date.now() + REQUEST_TIMEOUT, expiresAt);
  const timeout = setTimeout(() => {
    controller.abort();
    socket.destroy();
  }, deadline - Date.now());
  socket.once('close', () => controller.abort());
  socket.once('data', () => socket.destroy());
  try {
    const { messages } = await searchGmail(query, signal);
    if (signal.aborted || socket.destroyed || Date.now() >= deadline) return socket.destroy();
    const result = {
      messages: messages.slice(0, 5).map(({ date, subject, attachments }) => {
        if (typeof date !== 'string' || new Date(date).toISOString() !== date ||
            typeof subject !== 'string' || !Array.isArray(attachments)) throw new Error('Invalid Gmail metadata');
        return { date, subject: subject.slice(0, 240), attachments: attachments.slice(0, 3).map(name => {
          if (typeof name !== 'string') throw new Error('Invalid Gmail attachment metadata');
          return name.slice(0, 80);
        }) };
      }),
    };
    const reply = `${JSON.stringify({ ...envelope, result })}\n`;
    if (Buffer.byteLength(reply) >= MAX_REPLY) {
      fail('GMAIL_UNAVAILABLE');
      return;
    }
    socket.end(reply);
  } catch (error) {
    if (signal.aborted || socket.destroyed || Date.now() >= deadline) return socket.destroy();
    const code = error?.code;
    fail(['GMAIL_AUTH_REQUIRED', 'INVALID_QUERY'].includes(code) ? code : 'GMAIL_UNAVAILABLE');
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

function serveRequest(socket, peer, searchGmail, connectionSignal) {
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

    if (request.op === 'gmail.search') {
      void serveGmailSearch(socket, request, searchGmail, connectionSignal);
      return;
    }

    const { id, args: { text } } = request;
    socket.end(`${JSON.stringify({ v: 1, id, result: { text } })}\n`);
  });
}

function connect(url, token, serveTransport, signal, onStatus) {
  return new Promise((resolve) => {
    const websocket = new WebSocket(url, {
      headers: { Authorization: `Bearer ${token}` },
      rejectUnauthorized: true,
      handshakeTimeout: REQUEST_TIMEOUT,
      maxPayload: 64 * 1024,
      perMessageDeflate: false,
    });
    const connection = new AbortController();
    let timer;
    let status = 0;
    const stop = () => {
      connection.abort();
      websocket.terminate();
    };
    signal.addEventListener('abort', stop, { once: true });
    websocket.on('error', () => {}); // The close event also covers failed upgrades.
    websocket.once('unexpected-response', (_request, response) => {
      status = response.statusCode;
      response.destroy();
      stop();
    });
    websocket.once('close', () => {
      connection.abort();
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      resolve(status);
    });
    websocket.once('open', () => {
      status = 101;
      const transport = createWebSocketStream(websocket);
      transport.on('error', stop);
      websocket.prependListener('message', (_data, binary) => {
        if (!binary) transport.destroy();
      });
      websocket.prependOnceListener('message', (_data, binary) => {
        if (!binary) return;
        timer = setTimeout(stop, REQUEST_TIMEOUT);
        serveTransport(transport, connection.signal);
      });
      onStatus('waiting');
    });
  });
}

export async function runConnector({ url: target, token, key, cert, peer: ca, signal, searchGmail, retryUnauthorized = false, onStatus = () => {} }) {
  const url = relayUrl(target);
  if (token.length > 512 || token.trim() !== token || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) {
    throw new Error('RELAY_TOKEN must be a valid bearer token');
  }
  const peer = new X509Certificate(ca);
  const options = {
    key, cert, ca,
    minVersion: 'TLSv1.3',
    maxVersion: 'TLSv1.3',
    secureOptions: constants.SSL_OP_NO_TICKET,
  };
  // The server's default context omits allowPartialTrustChain; select the pinned leaf context for Desktop's SNI.
  const context = createSecureContext({ ...options, allowPartialTrustChain: true });
  const serveTransport = (transport, connectionSignal) => {
    const server = createServer({
      ...options,
      SNICallback: (_hostname, done) => done(null, context),
      requestCert: true,
      rejectUnauthorized: true,
    }, (socket) => serveRequest(socket, peer, searchGmail, connectionSignal));
    server.on('tlsClientError', (_error, socket) => socket.destroy());
    // Node's TLS server authenticates and wraps the supplied Duplex without a listener socket.
    server.emit('connection', transport);
  };

  let retryMs = 500;
  while (!signal.aborted) {
    const status = await connect(url, token, serveTransport, signal, onStatus);
    if (signal.aborted) break;
    onStatus('offline');
    const unauthorized = status === 401 || status === 403;
    if (unauthorized && !retryUnauthorized) {
      throw Object.assign(new Error('Connector authorization expired or was revoked'), { code: 'RELAY_UNAUTHORIZED' });
    }
    if (unauthorized || status === 429) retryMs = 60_000;
    else if (status === 101) retryMs = 250;
    else retryMs = Math.min(retryMs * 2, 30_000);
    try {
      await delay(retryMs, undefined, { signal });
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }
}

async function main() {
  const shutdown = new AbortController();
  process.once('SIGINT', () => shutdown.abort());
  process.once('SIGTERM', () => shutdown.abort());
  await runConnector({
    url: required('RELAY_URL'), token: required('RELAY_TOKEN'),
    key: readFileSync(required('KEY_FILE')), cert: readFileSync(required('CERT_FILE')),
    peer: readFileSync(required('PEER_CERT_FILE')), signal: shutdown.signal, retryUnauthorized: true,
    onStatus: status => console.log(status === 'waiting' ? 'Connector waiting for Desktop' : 'Connector relay disconnected'),
  });
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
