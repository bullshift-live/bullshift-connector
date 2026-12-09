import { timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { pathToFileURL } from "node:url";
import { WebSocket, WebSocketServer } from "ws";

const MAX_PAYLOAD = 64 * 1024;
const MAX_BUFFERED = 4 * MAX_PAYLOAD;
const VALID_TOKEN = /^[A-Za-z0-9._~+/-]+=*$/;

export async function startRelay({
  connectorToken,
  desktopToken,
  host = "127.0.0.1",
  port = 8787,
  pairingTimeoutMs = 30_000,
  tls,
} = {}) {
  if ([connectorToken, desktopToken].some((token) => typeof token !== "string" || !VALID_TOKEN.test(token))) {
    throw new Error("Set RELAY_CONNECTOR_TOKEN and RELAY_DESKTOP_TOKEN to valid bearer tokens");
  }
  if (connectorToken === desktopToken) throw new Error("Use different bearer tokens for the connector and desktop");
  if (!["127.0.0.1", "::1"].includes(host)) throw new Error("Bind the demo relay to a loopback address");
  if (tls && (!tls.cert || !tls.key)) throw new Error("Provide both a relay TLS certificate and key");

  const tokens = {
    "/connector": Buffer.from(connectorToken),
    "/desktop": Buffer.from(desktopToken),
  };
  const onRequest = (_request, response) => response.writeHead(404).end();
  const server = tls ? createTlsServer(tls, onRequest) : createServer(onRequest);
  const webSockets = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD, perMessageDeflate: false });
  const connections = new Set();
  let pair;
  let closing;

  function closePair(session, code, reason) {
    if (session.closing) return;
    session.closing = true;
    clearTimeout(session.pairingTimer);
    const peers = [session.connector, session.desktop].filter(Boolean);
    session.closeTimer = setTimeout(() => {
      for (const peer of peers) peer.terminate();
    }, 1000).unref();
    for (const peer of peers) peer.close(code, reason);
  }

  function attach(session, source, role) {
    const otherRole = role === "connector" ? "desktop" : "connector";
    source.on("message", (payload, isBinary) => {
      if (session.closing) return;
      if (!isBinary) return closePair(session, 1003, "Binary messages required");
      const peer = session[otherRole];
      if (peer?.readyState !== WebSocket.OPEN) return closePair(session, 1008, "Peer unavailable");
      if (peer.bufferedAmount + payload.length > MAX_BUFFERED) {
        return closePair(session, 1008, "Peer buffer full");
      }
      peer.send(payload, { binary: true }, (error) => {
        if (error) closePair(session, 1011, "Forwarding failed");
      });
    });
    source.on("error", () => closePair(session, 1011, "Peer error"));
    source.once("close", () => {
      closePair(session, 1000, "Peer disconnected");
      if ([session.connector, session.desktop].every((peer) => !peer || peer.readyState === WebSocket.CLOSED)) {
        clearTimeout(session.closeTimer);
        if (pair === session) pair = undefined;
      }
    });
  }

  server.on("connection", (socket) => {
    connections.add(socket);
    socket.once("close", () => connections.delete(socket));
  });
  server.on("upgrade", (request, socket, head) => {
    const reject = (status) => {
      socket.on("error", () => socket.destroy());
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    const path = request.url;
    if (path !== "/connector" && path !== "/desktop") return reject("404 Not Found");
    const token = Buffer.from(/^Bearer (\S+)$/i.exec(request.headers.authorization ?? "")?.[1] ?? "");
    if (token.length !== tokens[path].length || !timingSafeEqual(token, tokens[path])) {
      return reject("401 Unauthorized");
    }

    const isConnector = path === "/connector";
    if (closing || (isConnector ? pair : !pair || pair.desktop || pair.closing)) return reject("409 Conflict");

    webSockets.handleUpgrade(request, socket, head, (peer) => {
      if (isConnector) {
        const session = { connector: peer };
        pair = session;
        session.pairingTimer = setTimeout(
          () => closePair(session, 1008, "Pairing timed out"),
          pairingTimeoutMs,
        ).unref();
        attach(session, peer, "connector");
      } else {
        pair.desktop = peer;
        clearTimeout(pair.pairingTimer);
        attach(pair, peer, "desktop");
      }
    });
  });

  const listening = once(server, "listening");
  server.listen(port, host);
  await listening;
  const url = `${tls ? "wss" : "ws"}://${host === "::1" ? "[::1]" : host}:${server.address().port}`;
  return {
    url,
    close() {
      closing ??= new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        webSockets.close();
        for (const socket of connections) socket.destroy();
      });
      return closing;
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const {
      RELAY_CONNECTOR_TOKEN,
      RELAY_DESKTOP_TOKEN,
      RELAY_PORT,
      RELAY_TLS_CERT_FILE,
      RELAY_TLS_KEY_FILE,
    } = process.env;
    if (Boolean(RELAY_TLS_CERT_FILE) !== Boolean(RELAY_TLS_KEY_FILE)) {
      throw new Error("Set both RELAY_TLS_CERT_FILE and RELAY_TLS_KEY_FILE to use wss");
    }
    const relay = await startRelay({
      connectorToken: RELAY_CONNECTOR_TOKEN,
      desktopToken: RELAY_DESKTOP_TOKEN,
      port: RELAY_PORT === undefined ? undefined : Number(RELAY_PORT),
      tls: RELAY_TLS_CERT_FILE
        ? { cert: await readFile(RELAY_TLS_CERT_FILE), key: await readFile(RELAY_TLS_KEY_FILE) }
        : undefined,
    });
    console.log(`Demo relay listening at ${relay.url}`);
    process.once("SIGINT", () => void relay.close());
    process.once("SIGTERM", () => void relay.close());
  } catch (error) {
    console.error(`Demo relay failed: ${error.message}`);
    process.exitCode = 1;
  }
}
