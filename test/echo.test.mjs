import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import WebSocket, { createWebSocketStream } from 'ws';
import { runConnector } from '../connector.mjs';
import { startRelay } from '../demo/relay.mjs';
import { searchGmail } from '../gmail-search.mjs';

async function identity(dir, name) {
  const keyFile = join(dir, name + '.key');
  const certFile = join(dir, name + '.pem');
  execFileSync('openssl', ['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1','-nodes',
    '-keyout',keyFile,'-out',certFile,'-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost',
    '-addext','basicConstraints=critical,CA:FALSE','-days','1'], { stdio: 'ignore' });
  return { keyFile, certFile, key: await readFile(keyFile), cert: await readFile(certFile) };
}

async function dial(url, token) {
  for (let attempt = 0; attempt < 80; attempt++) {
    const socket = new WebSocket(url + '/desktop', {headers:{Authorization:'Bearer ' + token}});
    try {
      await once(socket, 'open');
      return socket;
    } catch (error) {
      if (!/503|409/.test(error.message)) throw error;
      await delay(100);
    }
  }
  throw new Error('Connector did not join the relay');
}

async function roundTrip(relay, token, client, server, request, captured) {
  const ws = await dial(relay.url, token);
  const stream = createWebSocketStream(ws);
  // Observe the exact bytes that the relay forwards in both directions.
  const send = ws.send.bind(ws);
  ws.send = (data, ...rest) => { captured.push(Buffer.from(data)); return send(data, ...rest); };
  ws.on('message', data => captured.push(Buffer.from(data)));
  stream.on('error', () => {});
  const socket = tls.connect({socket:stream, key:client.key, cert:client.cert, ca:server.cert,
    servername:'localhost', minVersion:'TLSv1.3', maxVersion:'TLSv1.3'});
  socket.setTimeout(4000, () => socket.destroy(new Error('Connector reply timeout')));
  try {
    await once(socket,'secureConnect');
    assert.deepEqual(socket.getPeerCertificate().raw, new X509Certificate(server.cert).raw);
    socket.write(JSON.stringify(request) + '\n');
    let body = '';
    for await (const chunk of socket) {
      body += chunk.toString();
      if (body.includes('\n')) return JSON.parse(body);
    }
    throw new Error('No connector response');
  } finally { socket.destroy(); ws.terminate(); }
}

test('standalone relay and connector authenticate both peers and return only valid echo requests', {timeout: 45000}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bullshift-echo-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const [server, desktop, stranger] = await Promise.all(['connector','desktop','other'].map(n => identity(dir,n)));
  const connectorToken = randomUUID();
  const desktopToken = randomUUID();
  const relay = await startRelay({host:'127.0.0.1', port:0, connectorToken, desktopToken});
  const electronRuntime = process.env.CONNECTOR_TEST_ELECTRON === '1';
  const runtime = electronRuntime ? (await import('electron')).default : process.execPath;
  const proc = spawn(runtime,['connector.mjs'],{env:{...process.env, ...(electronRuntime && {ELECTRON_RUN_AS_NODE:'1'}), RELAY_URL:relay.url + '/connector',
    RELAY_TOKEN:connectorToken, KEY_FILE:server.keyFile,CERT_FILE:server.certFile,PEER_CERT_FILE:desktop.certFile},stdio:'ignore'});
  const stopped = once(proc,'exit');
  t.after(async () => { proc.kill(); await stopped; await relay.close(); });
  const captured = [];
  const marker = 'private-' + randomUUID();
  const request = () => ({v:1,id:randomUUID(),op:'echo',expiresAt:Date.now()+15000,args:{text:marker}});
  const valid = request();
  const reply = await roundTrip(relay,desktopToken,desktop,server,valid,captured);
  assert.equal(reply.id,valid.id);
  assert.equal(reply.result.text,marker);
  assert.ok(captured.length > 0);
  assert.ok(!Buffer.concat(captured).includes(Buffer.from(marker)));
  await assert.rejects(() => roundTrip(relay,desktopToken,stranger,server,request(),captured));
  await assert.rejects(() => roundTrip(relay,desktopToken,desktop,stranger,request(),captured));
  for (const invalid of [{...request(),expiresAt:0},{...request(),op:'shell'},{...request(),args:{text:'x'.repeat(1025)}}]) {
    const result = await roundTrip(relay,desktopToken,desktop,server,invalid,captured).catch(() => undefined);
    assert.ok(!result?.result);
  }
  const last = await roundTrip(relay,desktopToken,desktop,server,request(),captured);
  assert.equal(last.result.text,marker);
  const gmail = { ...request(), op: 'gmail.search', args: { query: 'example' } };
  assert.deepEqual(await roundTrip(relay, desktopToken, desktop, server, gmail, captured), {
    v: 1, id: gmail.id, error: { code: 'GMAIL_AUTH_REQUIRED' },
  });
});

test('Gmail search keeps bounded metadata and failures inside inner TLS', { timeout: 15_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bullshift-gmail-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const [server, desktop] = await Promise.all(['connector', 'desktop'].map(name => identity(dir, name)));
  const connectorToken = randomUUID();
  const desktopToken = randomUUID();
  const relay = await startRelay({ host: '127.0.0.1', port: 0, connectorToken, desktopToken });
  const shutdown = new AbortController();
  const accessToken = `token-${randomUUID()}`;
  const marker = `subject-${randomUUID()}`;
  const attachment = `attachment-${randomUUID()}.pdf`;
  const internalDate = '1735689600000';
  const query = 'from:private@example.test after:2024/01/01 before:2026/01/01';
  const privateData = `not-in-reply-${randomUUID()}`;
  const searches = [];
  const details = [];
  const pendingSearches = Object.fromEntries(['deadline', 'relay disconnect'].map(value => [value, {
    started: Promise.withResolvers(), aborted: Promise.withResolvers(),
  }]));
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.origin, 'https://gmail.googleapis.com');
    assert.equal(options.headers.Authorization, `Bearer ${accessToken}`);
    assert.equal(options.redirect, 'error');
    const listPath = '/gmail/v1/users/me/messages';
    if (url.pathname === listPath) {
      assert.equal(url.searchParams.get('fields'), 'messages(id)');
      assert.equal(url.searchParams.get('maxResults'), '5');
      const actual = url.searchParams.get('q');
      searches.push(actual);
      if (actual === 'failure') return Response.json({ error: { message: privateData } }, { status: 500 });
      if (actual === 'denied') return Response.json({ error: { message: privateData } }, { status: 401 });
      if (actual === 'wrong scope') return Response.json({ error: { errors: [{ reason: 'insufficientPermissions' }] } }, { status: 403 });
      if (actual === 'quota') return Response.json({ error: { errors: [{ reason: 'rateLimitExceeded' }] } }, { status: 403 });
      if (actual === 'bad query') return Response.json({ error: { message: privateData } }, { status: 400 });
      if (actual === 'malformed') return Response.json({ messages: { id: privateData } });
      if (actual === 'too big') return new Response(' '.repeat(256 * 1024) + '{}');
      const pending = pendingSearches[actual];
      if (pending) {
        pending.started.resolve();
        return new Promise((_, reject) => {
          options.signal.addEventListener('abort', () => {
            pending.aborted.resolve();
            reject(options.signal.reason);
          }, { once: true });
        });
      }
      return Response.json({ messages: Array.from({ length: 6 }, (_, index) => ({ id: `${privateData}-${index}` })) });
    }

    assert.match(url.pathname, new RegExp(`^${listPath}/${privateData}-[0-4]$`));
    assert.equal(url.searchParams.get('format'), 'full');
    const fields = url.searchParams.get('fields');
    assert.match(fields, /^internalDate,payload\(headers\(name,value\),filename,parts\(filename,parts\(filename/);
    assert.doesNotMatch(fields, /body|snippet|raw|attachmentId|\*/);
    details.push(url.pathname);
    return Response.json({
      id: privateData,
      snippet: privateData,
      internalDate,
      payload: {
        headers: [{ name: 'From', value: privateData }, { name: 'suBJeCt', value: marker + '\0'.repeat(240) }],
        body: { data: privateData },
        parts: [{ parts: [{ filename: attachment + '\0'.repeat(80) }] },
          { filename: '\0'.repeat(81) }, { filename: '\0'.repeat(82) }, { filename: privateData }],
      },
    });
  });
  const connector = runConnector({
    url: `${relay.url}/connector`, token: connectorToken, key: server.key, cert: server.cert,
    peer: desktop.cert, signal: shutdown.signal,
    searchGmail: (value, signal) => searchGmail(value, accessToken, signal),
  });
  t.after(async () => { shutdown.abort(); await connector; await relay.close(); });
  const captured = [];
  const request = (value, ttl = 3000) => ({
    v: 1, id: randomUUID(), op: 'gmail.search', expiresAt: Date.now() + ttl, args: { query: value },
  });
  const send = value => roundTrip(relay, desktopToken, desktop, server, value, captured);
  const valid = request(`  ${query}  `);
  const reply = await send(valid);
  const message = {
    date: '2025-01-01T00:00:00.000Z', subject: (marker + '\0'.repeat(240)).slice(0, 240),
    attachments: [(attachment + '\0'.repeat(80)).slice(0, 80), '\0'.repeat(80), '\0'.repeat(80)],
  };
  assert.deepEqual(reply, { v: 1, id: valid.id, result: { messages: Array(5).fill(message) } });
  assert.ok(Buffer.byteLength(JSON.stringify(reply) + '\n') < 16384);
  assert.equal(details.length, 5);
  const failures = [['  ', 'INVALID_QUERY'], ['é'.repeat(257), 'INVALID_QUERY'],
    ['failure', 'GMAIL_UNAVAILABLE'], ['denied', 'GMAIL_AUTH_REQUIRED'], ['bad query', 'INVALID_QUERY'],
    ['malformed', 'GMAIL_UNAVAILABLE'], ['too big', 'GMAIL_UNAVAILABLE'],
    ['wrong scope', 'GMAIL_AUTH_REQUIRED'], ['quota', 'GMAIL_UNAVAILABLE']];
  for (const [value, code] of failures) {
    const invalid = request(value);
    assert.deepEqual(await send(invalid), { v: 1, id: invalid.id, error: { code } });
  }
  assert.deepEqual(searches, [query, ...failures.slice(2).map(([name]) => name)]);
  const relayBytes = Buffer.concat(captured);
  assert.ok(relayBytes.length > 0);
  for (const secret of [query, marker, attachment, accessToken, privateData, valid.id, 'GMAIL_AUTH_REQUIRED', 'GMAIL_UNAVAILABLE', 'INVALID_QUERY']) {
    assert.equal(relayBytes.includes(secret), false);
  }

  const expiring = assert.rejects(send(request('deadline', 1200)));
  await Promise.all([pendingSearches.deadline.started.promise, expiring, pendingSearches.deadline.aborted.promise]);
  const disconnecting = assert.rejects(send(request('relay disconnect', 8000)));
  await pendingSearches['relay disconnect'].started.promise;
  const closed = relay.close();
  await Promise.race([pendingSearches['relay disconnect'].aborted.promise, delay(750).then(() => assert.fail('Gmail abort was delayed'))]);
  await Promise.all([closed, disconnecting]);
});
