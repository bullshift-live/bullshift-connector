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
import { startRelay } from '../demo/relay.mjs';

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
  socket.setTimeout(4000, () => socket.destroy(new Error('Echo timeout')));
  try {
    await once(socket,'secureConnect');
    assert.deepEqual(socket.getPeerCertificate().raw, new X509Certificate(server.cert).raw);
    socket.write(JSON.stringify(request) + '\n');
    let body = '';
    for await (const chunk of socket) {
      body += chunk.toString();
      if (body.includes('\n')) return JSON.parse(body);
    }
    throw new Error('No echo response');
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
});
