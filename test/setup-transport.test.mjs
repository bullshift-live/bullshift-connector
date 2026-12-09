import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { generate } from 'selfsigned';
import { runConnector } from '../connector.mjs';

test('a rejected relay credential stops the setup transport after one attempt', { timeout: 5000 }, async t => {
  const identity = await generate([{ name: 'commonName', value: 'localhost' }], { keyType: 'ec' });
  const server = createServer();
  let attempts = 0;
  server.on('upgrade', (_req, socket) => {
    attempts++;
    socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  await assert.rejects(runConnector({
    url: 'ws://127.0.0.1:' + server.address().port + '/connector',
    token: 'test-token', key: identity.private, cert: identity.cert, peer: identity.cert,
    signal: AbortSignal.timeout(3000),
  }), { code: 'RELAY_UNAUTHORIZED' });
  assert.equal(attempts, 1);
});
