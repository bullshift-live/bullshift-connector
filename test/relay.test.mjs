import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import WebSocket from "ws";
import { startRelay } from "../demo/relay.mjs";

const connectorToken = "connector-test";
const desktopToken = "desktop-test";

async function setup(t, options) {
  const relay = await startRelay({ connectorToken, desktopToken, port: 0, ...options });
  t.after(() => relay.close());
  return relay;
}

function connect(relay, path, token, options) {
  return new WebSocket(relay.url + path, {
    headers: { Authorization: "Bearer " + token },
    ...options,
  });
}

async function pair(relay, options) {
  const connector = connect(relay, "/connector", connectorToken, options);
  await once(connector, "open");
  const desktop = connect(relay, "/desktop", desktopToken, options);
  await once(desktop, "open");
  return { connector, desktop };
}

test("relay authenticates each role and rejects attempts to take over an active pair", { timeout: 5000 }, async (t) => {
  await assert.rejects(startRelay({ connectorToken, desktopToken: connectorToken, port: 0 }), /different/);
  const relay = await setup(t);
  await assert.rejects(once(connect(relay, "/desktop", desktopToken), "open"), /server response: 409/);
  await assert.rejects(once(connect(relay, "/connector", desktopToken), "open"), /server response: 401/);
  await assert.rejects(once(connect(relay, "/desktop", connectorToken), "open"), /server response: 401/);

  const { connector, desktop } = await pair(relay);
  await assert.rejects(once(connect(relay, "/connector", connectorToken), "open"), /server response: 409/);
  await assert.rejects(once(connect(relay, "/desktop", desktopToken), "open"), /server response: 409/);

  const opening = Buffer.from([0, 27, 128, 255]);
  const connectorMessage = once(connector, "message");
  desktop.send(opening);
  assert.deepEqual(await connectorMessage, [opening, true]);

  const desktopMessage = once(desktop, "message");
  const response = Buffer.alloc(64 * 1024, 0x7f);
  connector.send(response);
  assert.deepEqual(await desktopMessage, [response, true]);

  const connectorClosing = once(connector, "close");
  const desktopClosing = once(desktop, "close");
  desktop.send(Buffer.alloc(64 * 1024 + 1));
  assert.equal((await desktopClosing)[0], 1009);
  await connectorClosing;
});

test("relay disconnects a connector that waits past the pairing timeout", { timeout: 5000 }, async (t) => {
  const relay = await setup(t, { pairingTimeoutMs: 25 });
  const connector = connect(relay, "/connector", connectorToken);
  const [code, reason] = await once(connector, "close");
  assert.equal(code, 1008);
  assert.equal(reason.toString(), "Pairing timed out");
});

test("wss relay requires clients to trust the relay certificate", { timeout: 5000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bullshift-relay-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const keyFile = join(dir, "relay.key");
  const certFile = join(dir, "relay.pem");
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
    "-keyout", keyFile, "-out", certFile, "-subj", "/CN=127.0.0.1",
    "-addext", "subjectAltName=IP:127.0.0.1", "-days", "1",
  ], { stdio: "ignore" });
  const [key, cert] = await Promise.all([readFile(keyFile), readFile(certFile)]);
  const relay = await setup(t, { tls: { key, cert } });
  assert.match(relay.url, /^wss:\/\/127\.0\.0\.1:/);
  const untrusted = connect(relay, "/connector", connectorToken);
  await assert.rejects(once(untrusted, "open"), { code: "DEPTH_ZERO_SELF_SIGNED_CERT" });

  const { connector, desktop } = await pair(relay, { ca: cert });
  const opening = Buffer.from([255, 0, 27]);
  const connectorMessage = once(connector, "message");
  desktop.send(opening);
  assert.deepEqual(await connectorMessage, [opening, true]);
});
