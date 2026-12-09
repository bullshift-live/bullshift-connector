import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { pairAccount } from '../setup/pairing.mjs';

const createPath = '/api/devices/pairing-codes';
const pollPath = '/api/devices/pairing-status';
const code = '12345678';
const pollToken = `pair_${'a'.repeat(43)}`;
const connectorToken = `br_${'b'.repeat(43)}`;

function offer(overrides) {
  return {
    code,
    poll_token: pollToken,
    expires_at: new Date(Date.now() + 10_000).toISOString(),
    poll_interval_ms: 250,
    ...overrides,
  };
}

function paired(overrides) {
  return { status: 'paired', device_token: connectorToken, device: { relay_role: 'connector' }, ...overrides };
}

function json(response, value, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
}

async function listen(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

test('creates a Connector code once and polls at intervals through pending and a temporary outage', async (t) => {
  const session = offer();
  const requests = [];
  let polls = 0;
  const origin = await listen(t, async (request, response) => {
    const body = JSON.parse(await new Response(request).text());
    requests.push({ path: request.url, method: request.method, body, time: performance.now() });
    if (request.url === createPath) return json(response, session, 201);
    if (++polls === 1) return json(response, { status: 'pending' }, 201);
    if (polls === 2) return json(response, { message: 'Unexpected error' }, 503);
    json(response, paired(), 201);
  });
  const codes = [];

  assert.equal(await pairAccount({ origin, onCode: (value) => codes.push(value) }), connectorToken);
  assert.deepEqual(codes, [{ code, expiresAt: session.expires_at }]);
  assert.deepEqual(requests.map(({ path, method, body }) => ({ path, method, body })), [
    { path: createPath, method: 'POST', body: { relay_role: 'connector' } },
    ...Array.from({ length: 3 }, () => ({ path: pollPath, method: 'POST', body: { poll_token: pollToken } })),
  ]);
  for (let i = 1; i < requests.length; i++) {
    assert.ok(requests[i].time - requests[i - 1].time >= session.poll_interval_ms - 10);
  }
});

test('stops after the backend reports that the one-time token was already delivered', async (t) => {
  const paths = [];
  const origin = await listen(t, (request, response) => {
    paths.push(request.url);
    json(response, request.url === createPath ? offer() : { status: 'delivered' });
  });
  await assert.rejects(pairAccount({ origin, onCode() {} }), { code: 'PAIRING_DELIVERED' });
  assert.deepEqual(paths, [createPath, pollPath]);
});

test('rejects a glasses token, a desktop role and a poll token presented as a device bearer', async (t) => {
  for (const payload of [
    paired({ device_token: `dev_${'b'.repeat(43)}` }),
    paired({ device: { relay_role: 'desktop' } }),
    paired({ device_token: pollToken }),
  ]) {
    const origin = await listen(t, (request, response) => {
      json(response, request.url === createPath ? offer() : payload);
    });
    await assert.rejects(pairAccount({ origin, onCode() {} }), (error) => {
      assert.equal(error.code, 'PAIRING_PROTOCOL');
      assert.ok(!error.message.includes(payload.device_token));
      return true;
    });
  }
});

test('stops at expiry before issuing a poll scheduled after expiry', async (t) => {
  const paths = [];
  const origin = await listen(t, (request, response) => {
    paths.push(request.url);
    json(response, offer({ expires_at: new Date(Date.now() + 200).toISOString(), poll_interval_ms: 2000 }));
  });
  await assert.rejects(pairAccount({ origin, onCode() {} }), { code: 'PAIRING_EXPIRED' });
  assert.deepEqual(paths, [createPath]);
});

test('bounds an in-progress poll by the expiry of the current code', { timeout: 2_000 }, async (t) => {
  const paths = [];
  const origin = await listen(t, (request, response) => {
    paths.push(request.url);
    if (request.url === createPath) {
      return json(response, offer({ expires_at: new Date(Date.now() + 700).toISOString() }));
    }
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.write('{"status":');
  });
  await assert.rejects(pairAccount({ origin, onCode() {} }), { code: 'PAIRING_EXPIRED' });
  assert.deepEqual(paths, [createPath, pollPath]);
});

test('reports malformed expiry without exposing a code', async (t) => {
  const origin = await listen(t, (_, response) => {
    json(response, offer({ expires_at: { toString: pollToken } }));
  });
  await assert.rejects(pairAccount({ origin, onCode() { assert.fail('Unexpected code'); } }), { code: 'PAIRING_PROTOCOL' });
});

test('aborts an in-progress poll', async (t) => {
  const controller = new AbortController();
  const paths = [];
  const origin = await listen(t, (request, response) => {
    paths.push(request.url);
    if (request.url === createPath) return json(response, offer());
    controller.abort(new Error(pollToken));
  });
  await assert.rejects(pairAccount({ origin, signal: controller.signal, onCode() {} }), (error) => {
    assert.equal(error.code, 'PAIRING_ABORTED');
    assert.ok(!error.message.includes(pollToken));
    return true;
  });
  assert.deepEqual(paths, [createPath, pollPath]);
});

test('rejects insecure origins and prevents redirects from forwarding the poll token', async (t) => {
  for (const origin of ['http://example.test', 'http://127.0.0.1.example.test', 'https://user:pw@example.test']) {
    await assert.rejects(pairAccount({ origin, onCode() {} }), { code: 'PAIRING_ORIGIN' });
  }

  let redirected = 0;
  const target = await listen(t, (_, response) => {
    redirected++;
    json(response, paired());
  });
  const origin = await listen(t, (request, response) => {
    if (request.url === createPath) return json(response, offer());
    response.writeHead(307, { Location: target }).end();
  });
  await assert.rejects(pairAccount({ origin, onCode() {} }), { code: 'PAIRING_PROTOCOL' });
  assert.equal(redirected, 0);
});

test('reports rate limiting without recreating a code or exposing the response body', async (t) => {
  let requests = 0;
  const origin = await listen(t, (_, response) => {
    requests++;
    json(response, { message: pollToken }, 429);
  });
  await assert.rejects(pairAccount({ origin, onCode() {} }), (error) => {
    assert.equal(error.code, 'PAIRING_RATE_LIMIT');
    assert.ok(!error.message.includes(pollToken));
    return true;
  });
  assert.equal(requests, 1);
});

test('rejects an oversized response without waiting for its body to finish', async (t) => {
  const origin = await listen(t, (_, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.write('X'.repeat(64 * 1024));
  });
  await assert.rejects(pairAccount({ origin, onCode() {} }), { code: 'PAIRING_PROTOCOL' });
});
