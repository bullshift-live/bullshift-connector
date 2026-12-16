import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { read, createWriteStream } from "node:fs";
import { promisify } from "node:util";
import { open, readFile, rename, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

const settingsFile = "/data/integrations/settings.json";
const limit = 1024 * 1024;
const api = "http://127.0.0.1:8000";
const callback = "http://127.0.0.1:47835";
const providerKeys = new Set(["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_PICKER_API_KEY", "GOOGLE_PICKER_APP_ID",
  "NOTION_CLIENT_ID", "NOTION_CLIENT_SECRET", "TELEGRAM_API_ID", "TELEGRAM_API_HASH"]);
const bridgeToken = randomBytes(32).toString("hex");
const accounts = new Map();
let child;

async function save(settings) {
  await writeFile(settingsFile + ".tmp", JSON.stringify(settings), { mode: 0o600, flush: true });
  await rename(settingsFile + ".tmp", settingsFile);
}

async function load() {
  try {
    return JSON.parse(await readFile(settingsFile, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const settings = {};
  for (const prefix of ["GOOGLE_TOKEN", "NOTION_TOKEN", "MCP_TOKEN", "TELEGRAM_SESSION"]) {
    settings[prefix + "_ENCRYPTION_KEY"] = randomBytes(32).toString("base64");
  }
  await save(settings);
  return settings;
}

async function start(settings) {
  child = spawn(process.execPath, ["dist/vm-main.js"], { cwd: "/app", stdio: "ignore", env: {
    ...process.env, ...settings, NODE_ENV: "production", VM_BRIDGE_TOKEN: bridgeToken,
    GOOGLE_CLIENT_SECRET: settings.GOOGLE_CLIENT_SECRET ?? "",
    GOOGLE_REDIRECT_URI: callback + "/api/auth/google/callback",
    NOTION_REDIRECT_URI: callback + "/api/integrations/notion/callback",
    MCP_OAUTH_REDIRECT_URI: callback + "/api/integrations/mcp/oauth/callback",
  } });
  for (let attempt = 0; attempt < 480; attempt++) {
    if (child.exitCode !== null || child.signalCode) break;
    try {
      const ready = await fetch(api + "/api/ready", {
        headers: { "x-bullshift-bridge": bridgeToken }, signal: AbortSignal.timeout(1000),
      });
      if (ready.ok && (await ready.json()).status === "ready") return;
    } catch { /* Listener starts after migrations and Nest initialization. */ }
    await sleep(250);
  }
  throw new Error("Local integration API startup failed");
}

async function stop() {
  if (!child || child.exitCode !== null || child.signalCode) return;
  const exited = new Promise(resolve => child.once("exit", resolve));
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
  try { await exited; } finally { clearTimeout(timer); }
}

async function accountSession(id) {
  let session = accounts.get(id);
  if (!session || session.expiry < Date.now() + 30000) {
    const response = await fetch(api + "/api/vm/session", {
      method: "POST", headers: { "content-type": "application/json", "x-bullshift-bridge": bridgeToken },
      body: JSON.stringify({user_id: id}), signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error("Local session unavailable");
    const { access_token, expires_at } = await response.json();
    const expiry = Date.parse(expires_at);
    if (!access_token || !Number.isFinite(expiry)) throw new Error("Invalid local session");
    session = {token: access_token, expiry, cookie: session?.cookie};
    accounts.set(id, session);
  }
  return session;
}

async function responseBody(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > limit) throw new Error("Response too large");
    chunks.push(chunk);
  }
  if (!size) return null;
  const text = Buffer.concat(chunks).toString();
  return response.headers.get("content-type")?.includes("application/json") ? JSON.parse(text) : text;
}

async function request({ method, path, account, body }) {
  if (typeof account !== "string" || !/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(account) ||
      !["GET","POST","PUT","PATCH","DELETE"].includes(method) || typeof path !== "string" || path.length > 8192) {
    return { status: 400, body: { message: "Invalid integration request" } };
  }
  const googleDefault = path === "/vm/google-default";
  if ((path === "/vm/configure" || googleDefault) && method === "POST") {
    if (!body || typeof body !== "object" || Array.isArray(body) || !Object.keys(body).length ||
        Object.entries(body).some(([k,v]) => !providerKeys.has(k) || typeof v !== "string" || !v.trim() || v.length > 4096 ||
          /[\x00-\x1f\x7f]/.test(v))) return {status: 400, body: {message: "Invalid provider settings"}};
    if (googleDefault && (!body.GOOGLE_CLIENT_ID || Object.keys(body).length !== (body.GOOGLE_CLIENT_SECRET ? 2 : 1)))
      return {status: 400, body: {message: "Expected a Google Desktop registration"}};
    if (body.GOOGLE_CLIENT_SECRET && !body.GOOGLE_CLIENT_ID)
      return {status: 400, body: {message: "Expected a Google Desktop client ID"}};
    const previous = await load();
    // The bridge serializes requests, including concurrent manual and automatic imports.
    if (googleDefault && (previous.GOOGLE_CLIENT_ID || previous.GOOGLE_CLIENT_SECRET))
      return {status: 200, body: {configured: true}};
    const settings = {...previous, ...body};
    if (body.GOOGLE_CLIENT_ID && !body.GOOGLE_CLIENT_SECRET) delete settings.GOOGLE_CLIENT_SECRET;
    if ((settings.GOOGLE_CLIENT_ID && !/^[\w.-]+\.apps\.googleusercontent\.com$/.test(settings.GOOGLE_CLIENT_ID)) ||
        (settings.TELEGRAM_API_ID && (!/^[1-9]\d{0,9}$/.test(settings.TELEGRAM_API_ID) || Number(settings.TELEGRAM_API_ID) > 2147483647)) ||
        (settings.TELEGRAM_API_HASH && !/^[a-f\d]{32}$/i.test(settings.TELEGRAM_API_HASH)) ||
        [["NOTION_CLIENT_ID","NOTION_CLIENT_SECRET"], ["TELEGRAM_API_ID","TELEGRAM_API_HASH"]]
          .some(([id, secret]) => Boolean(settings[id]) !== Boolean(settings[secret]))) {
      return {status: 400, body: {message: "Invalid provider application credentials"}};
    }
    await stop();
    try {
      await start(settings);
      await save(settings);
    } catch (error) {
      await stop();
      await start(previous);
      throw error;
    }
    return {status: 200, body: {configured: true}};
  }
  const pathname = path.split("?")[0];
  if (!/^\/api\/[a-z\d/-]+$/i.test(pathname) || pathname.includes("//") || /^\/api\/vm\/session\/*$/i.test(pathname) ||
      /[\x00-\x20\x7f#\\]/.test(path)) return {status: 403, body: {message: "Unsupported integration route"}};
  const session = await accountSession(account);
  const headers = {authorization: "Bearer " + session.token, "x-bullshift-bridge": bridgeToken};
  if (session.cookie) headers.cookie = session.cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(api + path, { method, headers, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(40000) });
  const cookie = response.headers.getSetCookie().map(s => s.split(";")[0]).find(s => /^google_oauth_browser=[\w-]{43}$/.test(s));
  if (cookie) session.cookie = cookie;
  const result = await responseBody(response);
  if (/^\/api\/auth\/google\/result\/*$/i.test(pathname) && result && typeof result === "object") {
    delete result.access_token;
    delete result.token_type;
    delete result.expires_at;
  }
  return {status: response.status, body: result};
}

// Do not queue another blocking virtio read while processing the shutdown command.
async function* portableInput() {
  const receive = promisify(read);
  while (true) {
    const buffer = Buffer.allocUnsafe(16384);
    const { bytesRead } = await receive(3, buffer, 0, buffer.length, null);
    if (!bytesRead) return;
    yield buffer.subarray(0, bytesRead);
  }
}

async function serve(port) {
  const portable = port === "--portable";
  const device = portable ? undefined : await open(port, "r+");
  // The virtio port allows one open. PID 1 passes the descriptor used for unlocking.
  const input = portable ? portableInput()
    : device.createReadStream({ highWaterMark: 16384, autoClose: false });
  const output = portable ? createWriteStream(null, { fd: 3, autoClose: false }) : undefined;
  const send = line => output ? new Promise((resolve, reject) => {
    output.write(line + "\n", error => error ? reject(error) : resolve());
  }) : device.writeFile(line + "\n");
  await start(await load());
  if (portable) await send("BULLSHIFT_INTEGRATIONS_READY");
  else console.log("BULLSHIFT_INTEGRATIONS_READY");
  let parts = [], size = 0;
  for await (const chunk of input) {
    let offset = 0;
    while (offset < chunk.length) {
      const end = chunk.indexOf(10, offset);
      const part = chunk.subarray(offset, end < 0 ? chunk.length : end);
      size += part.length;
      if (size <= limit) parts.push(part);
      if (end < 0) {
        // Windows QEMU stdio can drop input when the virtio receive queue fills.
        if (portable && size % 96 === 0) await send("BULLSHIFT_CONTINUE");
        break;
      }
      let id = null, reply = {status: 400, body: {message: "Invalid frame"}};
      if (size <= limit) {
        try {
          const text = Buffer.concat(parts).toString();
          if (portable && text === "BULLSHIFT_SHUTDOWN") return;
          const frame = JSON.parse(text);
          if (typeof frame.id === "string" && frame.id.length <= 128) {
            id = frame.id;
            try { reply = await request(frame); } catch { reply = {status: 503, body: {message: "Local integration unavailable"}}; }
          }
        } catch { /* A malformed frame does not discard the next request. */ }
      }
      let line = JSON.stringify({id, ...reply});
      if (Buffer.byteLength(line) > limit) line = JSON.stringify({id, status: 413, body: {message: "Result too large"}});
      await send(line);
      parts = []; size = 0; offset = end + 1;
    }
  }
}

process.on("SIGTERM", () => { void stop().finally(() => process.exit(0)); });
try { await serve(process.argv[2]); } finally { await stop(); }
