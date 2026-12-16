require("reflect-metadata");
const assert = require("node:assert/strict");
const { createHash, randomBytes, randomUUID } = require("node:crypto");
const { test } = require("node:test");
const { VmAccessGuard } = require("../dist/vm/vm-access");

test("guest validates the private bridge key format at startup", () => {
  for (const token of [undefined, "", "shared", "x".repeat(64)]) assert.throws(() => new VmAccessGuard(token));
});

test("the VM exchanges the PKCE verifier and refreshes Google access with only a public client ID", async t => {
  const { OAuth2Client } = require("google-auth-library");
  const { GoogleProviderService, GMAIL_READ_SCOPE } = require("../dist/google/google-provider.service");
  const clientId = "public-test.apps.googleusercontent.com";
  const redirectUri = "http://127.0.0.1:47835/api/auth/google/callback";
  const settings = { GOOGLE_CLIENT_ID: clientId, GOOGLE_REDIRECT_URI: redirectUri, GOOGLE_CLIENT_SECRET: "", VM_BRIDGE_TOKEN: "a".repeat(64) };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, settings);
  const provider = new GoogleProviderService();
  const authorization = new URL(provider.authorizationUrl("state", "nonce", "challenge", "gmail"));
  assert.equal(authorization.searchParams.get("code_challenge_method"), "S256");
  assert.equal(authorization.searchParams.get("code_challenge"), "challenge");
  t.mock.method(OAuth2Client.prototype, "verifyIdToken", async () => ({ getPayload: () => ({
    sub: "subject", nonce: "nonce", email_verified: true, email: "fixture@example.com", iss: "accounts.google.com",
  }) }));
  const requests = t.mock.method(globalThis, "fetch", async () => Response.json({
    id_token: "fixture", refresh_token: "refresh", access_token: "access", scope: GMAIL_READ_SCOPE,
  }));
  assert.equal((await provider.exchange("code", "verifier", "nonce")).refreshToken, "refresh");
  assert.deepEqual(await provider.refreshCalendarAccess("refresh", "gmail"), { status: "ready", value: "access" });
  const bodies = requests.mock.calls.map(({ arguments: [, init] }) => Object.fromEntries(init.body));
  assert.deepEqual(bodies, [
    { code: "code", code_verifier: "verifier", client_id: clientId, redirect_uri: redirectUri, grant_type: "authorization_code" },
    { client_id: clientId, refresh_token: "refresh", grant_type: "refresh_token", scope: GMAIL_READ_SCOPE },
  ]);
  process.env.GOOGLE_REDIRECT_URI = "https://example.com/api/auth/google/callback";
  assert.throws(() => provider.configuration(), /Google OAuth is not configured/);
});

test("VM Gmail requests only read access and uses legacy grants for reads", async t => {
  const { GoogleProviderService, GMAIL_READ_SCOPE } = require("../dist/google/google-provider.service");
  const { GmailApi } = require("../dist/google/gmail-api.service");
  const provider = new GoogleProviderService();
  const gmail = new GmailApi({}, provider);
  t.mock.method(provider, "configuration", () => ({
    clientId: "desktop-test", clientSecret: "fixture", redirectUri: "http://127.0.0.1:47835/api/auth/google/callback",
  }));
  t.mock.method(gmail.cipher, "decrypt", () => "fixture-refresh-token");
  const authorization = new URL(provider.authorizationUrl("state", "nonce", "challenge", "gmail"));
  assert.deepEqual(authorization.searchParams.get("scope").split(" "), ["openid", "email", "profile", GMAIL_READ_SCOPE]);

  const sendScope = "https://www.googleapis.com/auth/gmail.send";
  let granted = `${GMAIL_READ_SCOPE} ${sendScope}`;
  const requests = t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === "https://oauth2.googleapis.com/token") {
      assert.equal(init.body.get("scope"), GMAIL_READ_SCOPE);
      return granted === undefined
        ? Response.json({ error: "invalid_scope" }, { status: 400 })
        : Response.json({ access_token: "fixture-token", scope: granted });
    }
    assert.equal(url.pathname, "/gmail/v1/users/me/labels");
    assert.equal(init.method, "GET");
    assert.equal(init.body, undefined);
    assert.equal(init.headers.Authorization, "Bearer fixture-token");
    return Response.json({ labels: [] });
  });

  assert.deepEqual(await gmail.request({ id: "mailbox", refreshToken: "fixture" }, "labels"), { labels: [] });
  granted = GMAIL_READ_SCOPE;
  assert.deepEqual(await provider.refreshCalendarAccess("fixture", "gmail"), { status: "ready", value: "fixture-token" });
  granted = sendScope;
  assert.deepEqual(await provider.refreshCalendarAccess("fixture", "gmail"), { status: "reauthorization_required" });
  granted = undefined;
  assert.deepEqual(await provider.refreshCalendarAccess("fixture", "gmail"), { status: "reauthorization_required" });
  assert.equal(requests.mock.callCount(), 5);
});

test("VM providers enforce workspace access and index private sources", {
  skip: !process.env.VM_TEST_DATABASE_URL,
  timeout: 60_000,
}, async t => {
  const notionClientId = "desktop-notion-fixture";
  const notionClientSecret = "desktop-notion-secret-fixture";
  const notionRedirect = "http://127.0.0.1:47835/api/integrations/notion/callback";
  const mcpRedirect = "http://127.0.0.1:47835/api/integrations/mcp/oauth/callback";
  Object.assign(process.env, {
    DATABASE_URL: process.env.VM_TEST_DATABASE_URL,
    TELEGRAM_SESSION_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    TELEGRAM_CONTEXT_POLL_MS: "600000",
    GOOGLE_CLIENT_ID: "desktop-test", GOOGLE_CLIENT_SECRET: "installed-secret",
    GOOGLE_REDIRECT_URI: "http://127.0.0.1:47835/api/auth/google/callback",
    GOOGLE_TOKEN_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    NOTION_CLIENT_ID: notionClientId, NOTION_CLIENT_SECRET: notionClientSecret, NOTION_REDIRECT_URI: notionRedirect,
    NOTION_TOKEN_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    MCP_OAUTH_REDIRECT_URI: mcpRedirect,
    MCP_TOKEN_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  });
  const { NestFactory } = require("@nestjs/core");
  const { VmModule } = require("../dist/vm/vm.module");
  const { DatabaseService } = require("../dist/database/database.service");
  const { GoogleProviderService, DRIVE_READ_SCOPE } = require("../dist/google/google-provider.service");
  const { GmailApi } = require("../dist/google/gmail-api.service");
  const { GmailKnowledgeWorker } = require("../dist/google/gmail-knowledge.worker");
  const { NotionApi } = require("../dist/notion/notion-api");
  const { NotionSync } = require("../dist/notion/notion-sync");
  const { TokenCipher } = require("../dist/common/token-cipher");
  const app = await NestFactory.create(VmModule, { logger: ["error"], abortOnError: false });
  const bridge = randomBytes(32).toString("hex");
  app.useGlobalGuards(new VmAccessGuard(bridge));
  const db = app.get(DatabaseService);
  const gmailWorker = app.get(GmailKnowledgeWorker);
  const notionWorker = app.get(NotionSync);
  // Drive the indexing ticks explicitly so background polling cannot claim our fixture first.
  t.mock.method(gmailWorker, "onModuleInit", () => {});
  t.mock.method(notionWorker, "onModuleInit", () => {});
  const owners = [randomUUID(), randomUUID()];
  try {
    await app.listen(0, "127.0.0.1");
    const base = await app.getUrl();
    const fetchLocal = globalThis.fetch;
    const api = (path, { method = "GET", token, cookie, secret = bridge, body } = {}) => fetchLocal(base + path, {
      method, redirect: "manual", headers: { "x-bullshift-bridge": secret,
        ...(token && { Authorization: "Bearer " + token }), ...(cookie && { Cookie: cookie }),
        ...(body && { "Content-Type": "application/json" }) }, ...(body && { body: JSON.stringify(body) }),
    });
    assert.equal((await api("/api/ready", { secret: "" })).status, 401);
    assert.equal((await api("/api/ready")).status, 200);
    assert.equal((await api("/api/vm/session", {method:"POST", secret:"wrong",body:{user_id:owners[0]}})).status,401);
    assert.equal((await api("/api/auth/google/start", { method:"POST" })).status, 404);
    assert.equal((await api("/api/vm/drive")).status, 401);
    const [token, other] = await Promise.all(owners.map(async user_id => {
      const session = await api("/api/vm/session", { method: "POST", body: { user_id } });
      assert.equal(session.status, 201);
      return (await session.json()).access_token;
    }));
    assert.equal((await api(`/api/meetings/${randomUUID()}/private-hints`, { method:"POST", token })).status,404);
    for (const path of ["/api/integrations/google-calendar/status", "/api/integrations/google/gmail",
      "/api/integrations/telegram", "/api/integrations/notion", "/api/integrations/mcp/connections", "/api/knowledge", "/api/vm/hints/sources"]) {
      assert.equal((await api(path, { token })).status, 200, path);
    }
    const status = await api("/api/integrations/google/gmail", { token });
    assert.equal((await status.json()).read_only, true);
    for (const action of ["options", "reply"]) {
      const path = `/api/glasses/gmail-notifications/${randomUUID()}/${action}`;
      assert.equal((await api(path, { method: "POST", token })).status, 404, path);
    }
    const sessions = app.get(require("../dist/telegram/telegram-session.store").TelegramSessionStore);
    const telegram = app.get(require("../dist/telegram/telegram-client.service").TelegramClientService);
    const worker = app.get(require("../dist/telegram/telegram-context-worker").TelegramContextWorker);
    const session = await sessions.create("private-test-session",{id:"823456",firstName:"Owner"},owners[0]);
    const dialog = {id:"812345",title:"Selected contact",type:"user",offsetId:17,offsetDate:0,peer:{kind:"user",id:"812345",hash:"1"}};
    await sessions.rememberDialogs(session.sessionId,[dialog]);
    const choose = (chat_ids, expected_chat_ids) => api("/api/integrations/telegram/selected-chats", {
      method:"PUT", token, body:{chat_ids,expected_chat_ids}
    });
    assert.ok((await choose([dialog.id],[])).ok);
    t.mock.method(telegram,"readBackgroundPage",async cursor => {
      assert.equal(cursor.user_id,owners[0]);
      assert.equal(cursor.chat_id,dialog.id);
      return { messages:[{id:17,date:new Date(),body:"December agenda",outgoing:false}],
        readHistory:true,highId:17,beforeId:null,readOlder:false,backlog:false,accessHash:"1",dialogOffset:null };
    });
    assert.equal(await worker.runOnce(),true);
    const sources = async () => {
      const response = await api("/api/vm/hints/sources", {token});
      assert.equal(response.status, 200);
      return response.json();
    };
    const source = (await sources()).find(s => s.provider==="telegram");
    assert.equal(source.title,dialog.title);
    const search = async (account, source_id, question = "agenda") => {
      const response = await api("/api/vm/hints/search",{method:"POST",token:account,
        body:{source_id,meeting_id:randomUUID(),question}});
      assert.equal(response.status, 201);
      return response.json();
    };
    const contextPath = "/api/vm/hints/context";
    const contextRequest = (account, question, meeting_id = randomUUID(), secret = bridge) =>
      api(contextPath, {method:"POST",token:account,secret,body:{meeting_id,question}});
    const context = async (account, question) => {
      const response = await contextRequest(account, question);
      assert.equal(response.status, 201);
      assert.equal(response.headers.get("cache-control"), "no-store");
      return response.json();
    };
    assert.equal((await contextRequest(undefined, "agenda")).status,401);
    assert.equal((await contextRequest(token, "agenda", randomUUID(), "wrong")).status,401);
    assert.equal((await contextRequest(token, "agenda", "bad")).status,400);
    assert.equal((await contextRequest(token, "a".repeat(513))).status,400);
    assert.deepEqual(await context(token,"How about this?"),[]);
    assert.deepEqual(await search(token,source.id),["December agenda"]);
    assert.deepEqual(await context(token,"December agenda"),[]);
    assert.deepEqual(await search(other,source.id),[]);
    assert.ok((await choose([],[dialog.id])).ok);
    assert.deepEqual(await search(token,source.id),[]);

    const mailbox = randomUUID();
    t.mock.method(app.get(GmailApi), "request", async (box, path) => {
      assert.equal(box.id, mailbox);
      if (path === "profile") return {historyId:"1"};
      if (path === "messages") return {messages:[{id:"mail"}]};
      assert.equal(path,"messages/mail");
      return {id:"mail",internalDate:String(Date.now()),payload:{mimeType:"text/plain",
        headers:[{name:"Subject",value:"Gmail fixture"}],body:{data:Buffer.from("Nightingale agenda").toString("base64url")}}};
    });
    await db.gmailMailbox.create({data:{id:mailbox,userId:owners[0],googleSub:"gmail-owner",
      email:"gmail@example.test",refreshToken:"fixture",knowledgeEnabled:true,due:new Date("2100-01-01")}});
    await gmailWorker.tick();
    const gmail = (await sources()).find(s => s.provider === "gmail");
    assert.equal(gmail?.title,"Gmail fixture","Gmail indexing created a searchable source");
    assert.match((await search(token,gmail.id,"nightingale")).join(" "),/Nightingale agenda/);
    assert.deepEqual(await search(other,gmail.id,"nightingale"),[]);
    const [{excerpt: gmailExcerpt, ...gmailSource}] = await context(token,"Where is Nightingale?");
    const memory = (account, question = "Nightingale", secret = bridge) =>
      api("/api/vm/hints/memory", {method:"POST",token:account,secret,body:{question}});
    assert.equal((await memory(undefined)).status,401);
    assert.equal((await memory(token,"Nightingale","wrong")).status,401);
    assert.equal((await memory(token,"x".repeat(513))).status,400);
    const match = await memory(token);
    assert.equal(match.status,201);
    assert.equal(match.headers.get("cache-control"),"no-store");
    assert.deepEqual(await match.json(),[{...gmail,excerpt:gmailExcerpt}]);
    assert.deepEqual(await (await memory(other)).json(),[]);
    assert.deepEqual(gmailSource,gmail);
    assert.match(gmailExcerpt,/Nightingale agenda/);
    assert.deepEqual(await context(other,"Nightingale"),[]);
    assert.deepEqual(await context(token,"Nightingale unrelated"),[]);
    await db.gmailMailbox.update({where:{id:mailbox},data:{knowledgeEnabled:false}});
    assert.deepEqual(await search(token,gmail.id,"nightingale"),[]);
    assert.deepEqual(await context(token,"Nightingale"),[]);
    assert.deepEqual(await (await memory(token)).json(),[]);
    await db.gmailMailbox.update({where:{id:mailbox},data:{knowledgeEnabled:true,revoked:true}});
    assert.deepEqual(await context(token,"Nightingale"),[]);


    const page = randomUUID();
    const workspaceId = randomUUID();
    t.mock.method(NotionApi.prototype, "pages", async function* () {
      yield {id:page,title:"Notion fixture",edited:new Date().toISOString(),removed:false};
    });
    t.mock.method(NotionApi.prototype, "text", async id => {
      assert.equal(id,page);
      return "Skylark agenda";
    });
    const notionToken = { access_token: "notion-token-fixture", workspace_id: workspaceId, workspace_name: "Fixture" };
    const notionFetch = t.mock.method(globalThis, "fetch", async (url, init) => {
      assert.equal(String(url), "https://api.notion.com/v1/oauth/token");
      assert.equal(init.method, "POST");
      assert.equal(init.headers.Authorization, "Basic " + Buffer.from(notionClientId + ":" + notionClientSecret).toString("base64"));
      assert.deepEqual(JSON.parse(init.body), { grant_type: "authorization_code", code: "notion-code", redirect_uri: notionRedirect });
      return Response.json(notionToken);
    });
    const notionPath = "/api/integrations/notion";
    const notionStart = await api(notionPath + "/start", { method: "POST", token });
    assert.equal(notionStart.status, 201);
    const notionConsent = new URL((await notionStart.json()).authorization_url);
    assert.equal(notionConsent.origin + notionConsent.pathname, "https://api.notion.com/v1/oauth/authorize");
    assert.equal(notionConsent.searchParams.get("client_id"), notionClientId);
    assert.equal(notionConsent.searchParams.get("redirect_uri"), notionRedirect);
    const notionCallback = await api(notionPath + "/callback?" + new URLSearchParams({
      code: "notion-code", state: notionConsent.searchParams.get("state"),
    }));
    assert.equal(notionCallback.status, 200);
    const notionReceipt = await notionCallback.text();
    assert.ok(!notionReceipt.includes(notionToken.access_token));
    const confirmation = notionReceipt.match(/<strong>([A-F0-9]{16})<\/strong>/)?.[1];
    assert.ok(confirmation);
    assert.equal(notionFetch.mock.callCount(), 1);
    notionFetch.mock.restore();
    const completeNotion = account => api(notionPath + "/complete", { method: "POST", token: account, body: { code: confirmation } });
    const pendingNotion = await (await api(notionPath, { token })).json();
    assert.equal(pendingNotion.awaiting_confirmation, true);
    assert.equal(pendingNotion.connected, false);
    assert.equal((await completeNotion(other)).status, 400);
    assert.deepEqual(await (await completeNotion(token)).json(), { connected: true });
    assert.equal((await completeNotion(token)).status, 400);
    const storedNotion = await db.notionConnection.findUniqueOrThrow({ where: { userId: owners[0] } });
    assert.notEqual(storedNotion.credentials, JSON.stringify(notionToken));
    assert.deepEqual(JSON.parse(new TokenCipher("NOTION_TOKEN_ENCRYPTION_KEY").decrypt(storedNotion.credentials)), notionToken);
    await notionWorker.tick();
    const notion = (await sources()).find(s => s.provider === "notion");
    assert.equal(notion?.title,"Notion fixture","Notion indexing created a searchable source");
    assert.deepEqual(await search(token,notion.id,"skylark"),["Skylark agenda"]);
    assert.deepEqual(await search(other,notion.id,"skylark"),[]);
    assert.deepEqual(await context(token,"Skylark"),[{...notion,excerpt:"Skylark agenda"}]);
    assert.deepEqual(await context(other,"Skylark"),[]);
    assert.equal((await api("/api/integrations/notion",{method:"DELETE",token})).status,200);
    assert.deepEqual(await search(token,notion.id,"skylark"),[]);
    assert.deepEqual(await context(token,"Skylark"),[]);
    const archived = { meeting_id: randomUUID(), id: randomUUID(), hint: "December agenda" };
    const archive = (account, meeting = archived.meeting_id) =>
      api("/api/vm/hints/archive?meeting_id=" + meeting, { token: account });
    const saveHint = body => api("/api/vm/hints/archive", { method:"POST", token, body });
    assert.equal((await saveHint(archived)).status,201);
    assert.equal((await saveHint({ ...archived, hint: "Duplicate" })).status,201);
    const history = await archive(token);
    assert.equal(history.headers.get("cache-control"),"no-store");
    assert.deepEqual(await history.json(),[{ id:archived.id, hint:archived.hint }]);
    assert.deepEqual(await (await archive(other)).json(),[]);
    assert.deepEqual(await (await archive(token,randomUUID())).json(),[]);
    const calendarResponse = await api("/api/integrations/google-calendar/events",{token});
    assert.equal(calendarResponse.status,200);
    const calendar = await calendarResponse.json();
    assert.equal(calendar.status,"not_connected");
    const calendarGrant = {userId:owners[0],googleSub:"calendar-owner",refreshToken:"fixture",
      scopes:["https://www.googleapis.com/auth/calendar.events.readonly"]};
    await db.googleConnection.create({data:calendarGrant});
    const calendarMeeting = await db.meeting.create({data:{
      id:randomUUID(),userId:owners[0],originKey:"google:calendar-owner:event",title:"Project minutes Atlas review",
      type:"technical_debate",goals:["Review project"],scheduledAt:new Date("2031-02-03T11:00:00Z"),
    }});
    const [calendarContext] = await context(token,"When is the Atlas review?");
    assert.equal(calendarContext.id,calendarMeeting.id);
    assert.equal(calendarContext.provider,"calendar");
    assert.match(calendarContext.excerpt,/Atlas review 2031-02-03/);
    assert.deepEqual(await context(other,"Atlas review"),[]);
    await db.googleConnection.update({where:{userId:owners[0]},data:{syncStatus:"reauthorization_required"}});
    assert.deepEqual(await context(token,"Atlas review"),[]);
    await db.googleConnection.update({where:{userId:owners[0]},data:{syncStatus:"idle"}});
    const mcpOrigin = "https://gbrain.example.test";
    const mcpResource = mcpOrigin + "/mcp";
    const mcpMetadataPath = "/.well-known/oauth-protected-resource/mcp";
    const mcpPath = "/api/integrations/mcp";
    let mcpCodeChallenge;
    let mcpExchanges = 0;
    const mcpFetch = t.mock.method(globalThis, "fetch", async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      assert.equal(url.origin, mcpOrigin);
      if (url.pathname === mcpMetadataPath) return Response.json({ resource: mcpResource, authorization_servers: [mcpOrigin] });
      if (url.pathname === "/.well-known/oauth-authorization-server") return Response.json({
        issuer: mcpOrigin, authorization_endpoint: mcpOrigin + "/authorize", token_endpoint: mcpOrigin + "/token",
        response_types_supported: ["code"], grant_types_supported: ["authorization_code"],
        code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"],
      });
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      if (url.pathname === "/token") {
        mcpExchanges++;
        const form = new URLSearchParams(init?.body ?? await input.text());
        assert.equal(form.get("client_id"), "desktop-gbrain-fixture");
        assert.equal(form.get("code"), "mcp-code");
        assert.equal(form.get("grant_type"), "authorization_code");
        assert.equal(form.get("redirect_uri"), mcpRedirect);
        assert.equal(form.has("client_secret"), false);
        assert.equal(headers.has("authorization"), false);
        assert.equal(createHash("sha256").update(form.get("code_verifier")).digest("base64url"), mcpCodeChallenge);
        return Response.json({ access_token: "gbrain-token-fixture", token_type: "Bearer" });
      }
      assert.equal(url.pathname, "/mcp");
      if (!headers.has("authorization")) return new Response(null, { status: 401, headers: {
        "WWW-Authenticate": `Bearer resource_metadata="${mcpOrigin + mcpMetadataPath}"`,
      } });
      assert.equal(headers.get("authorization"), "Bearer gbrain-token-fixture");
      const request = JSON.parse(init?.body ?? await input.text());
      if (!("id" in request)) return new Response(null, { status: 202 });
      const result = request.method === "initialize"
        ? { protocolVersion: request.params.protocolVersion, serverInfo: { name: "GBrain", version: "1" }, capabilities: { tools: {} } }
        : { tools: [] };
      return Response.json({ jsonrpc: "2.0", id: request.id, result });
    });
    const mcpStart = await api(mcpPath + "/connections", { method: "POST", token, body: {
      name: "GBrain", server_url: mcpResource, oauth_client: { client_id: "desktop-gbrain-fixture" },
    } });
    assert.equal(mcpStart.status, 201);
    const { connection_id: connection, authorization_url: mcpAuthorization } = await mcpStart.json();
    const mcpConsent = new URL(mcpAuthorization);
    assert.equal(mcpConsent.origin + mcpConsent.pathname, mcpOrigin + "/authorize");
    assert.equal(mcpConsent.searchParams.get("code_challenge_method"), "S256");
    assert.equal(mcpConsent.searchParams.get("redirect_uri"), mcpRedirect);
    mcpCodeChallenge = mcpConsent.searchParams.get("code_challenge");
    assert.match(mcpCodeChallenge, /^[\w-]{43}$/);
    const mcpCallback = mcpPath + "/oauth/callback?" + new URLSearchParams({
      state: mcpConsent.searchParams.get("state"), code: "mcp-code", iss: mcpOrigin,
    });
    assert.equal((await api(mcpCallback)).status, 200);
    assert.equal((await api(mcpCallback)).status, 400);
    const connectionPath = mcpPath + "/connections/" + connection;
    assert.equal((await (await api(connectionPath, { token })).json()).status, "connected");
    assert.equal((await api(connectionPath, { token: other })).status, 404);
    assert.equal(mcpExchanges, 1);
    mcpFetch.mock.restore();
    const mcp = app.get(require("../dist/mcp/mcp.service").McpService);
    t.mock.method(mcp,"searchLibraryPages",async (user,id,q) => {
      assert.equal(user,owners[0]);
      assert.equal(id,connection);
      assert.equal(q,"agenda");
      return {hosted:true,result:{content:[{type:"text",text:JSON.stringify([{id:"page",title:"GBrain agenda"}])}]}};
    });
    const pages = await (await api("/api/knowledge/gbrain/search?connection_id=" + connection + "&q=agenda",{token})).json();
    assert.equal(pages.pages[0].title,"GBrain agenda");
    const remote = await db.knowledgeItem.create({data:{
      userId:owners[0],kind:"gbrain",title:"GBrain remoteonly",originKey:`gbrain:${connection}:fixture`,
      connectionId:connection,pageRef:"page",
      passages:{create:{ordinal:0,text:"GBrain remoteonly"}},
    }});
    assert.ok((await sources()).some(source => source.id === remote.id));
    assert.deepEqual(await context(token,"remoteonly"),[]);
    const start = await api("/api/vm/drive/connect", { method:"POST", token });
    const cookie = start.headers.get("set-cookie").split(";")[0];
    const flow = await start.json();
    const consent = new URL(flow.authorization_url);
    assert.equal(consent.searchParams.get("code_challenge_method"), "S256");
    assert.ok(consent.searchParams.get("scope").split(" ").includes(DRIVE_READ_SCOPE));
    const refresh = randomBytes(20).toString("hex");
    const provider = app.get(GoogleProviderService);
    t.mock.method(provider,"exchange", async () => ({ identity: { provider:"google",subject:"drive-owner",email:"owner@example.test",name:"Owner" },
      refreshToken:refresh, scopes:[DRIVE_READ_SCOPE] }));
    const callback = "/api/auth/google/callback?code=test&state=" + consent.searchParams.get("state");
    assert.equal((await api(callback)).status, 401);
    assert.deepEqual(await (await api(callback, { cookie })).json(), { status: "ready" });
    const result = auth => api("/api/auth/google/result", { method:"POST", token:auth, cookie, body:{poll_token:flow.poll_token} });
    assert.equal((await result(other)).status,401);
    assert.deepEqual(await (await result(token)).json(), {status:"connected"});
    const stored = await db.vmDriveGrant.findUniqueOrThrow({where:{userId:owners[0]}});
    assert.notEqual(stored.refreshToken,refresh);
    assert.deepEqual(await (await api("/api/vm/drive", {token:other})).json(),{configured:true,connected:false,email:null});
    const importFile = (file_id, account) => api("/api/vm/drive/import", {method:"POST",token:account,body:{file_id}});
    assert.equal((await importFile("../file",token)).status,400);
    assert.equal((await importFile("file",other)).status,409);
    t.mock.method(provider,"refreshCalendarAccess",async (saved, purpose) => {
      assert.equal(saved,refresh);
      assert.equal(purpose,"drive");
      return {status:"ready",value:"test-access"};
    });
    const realFetch = globalThis.fetch;
    t.mock.method(globalThis,"fetch",async (input, options) => {
      const url = new URL(input);
      if (url.hostname !== "www.googleapis.com") return realFetch(input,options);
      assert.equal(url.pathname,"/drive/v3/files/file");
      assert.equal(options.headers.Authorization,"Bearer test-access");
      return url.searchParams.has("fields")
        ? Response.json({id:"file",name:"Minutes",mimeType:"text/plain",isAppAuthorized:false,capabilities:{canDownload:true}})
        : new Response("Project minutes");
    });
    const imported = await importFile("file",token);
    assert.equal(imported.status,201);
    assert.equal((await imported.json()).excerpt,"Project minutes");
    const driveContext = (await context(token,"Project minutes")).find(source => source.provider === "drive");
    assert.equal(driveContext.excerpt,"Project minutes");
    const fixture = (name, title, text, state = {}) => db.knowledgeItem.create({data:{
      userId:owners[0],kind:"document",title,originKey:"drive:drive-owner:" + name,
      passages:{create:{ordinal:0,text}}, ...state,
    }});
    const longExcerpt = "Project minutes Atlas " + "x".repeat(850);
    await fixture("duplicate-one","Duplicate one",longExcerpt);
    await fixture("duplicate-two","Duplicate two",longExcerpt);
    const nearby = await fixture("related","Related notes","The Atlas project minutes are filed.");
    await fixture("disabled","Disabled notes","Project minutes Atlas disabled",{enabled:false});
    await fixture("processing","Processing notes","Project minutes Atlas processing",{status:"processing"});
    await fixture("title-only","Metadata only","Actual material");
    assert.deepEqual(await context(token,"metadata"),[]);
    await fixture("apart","Separated terms","monarch " + "x".repeat(900) + " pavilion");
    await fixture("substring","Unrelated prefix","cartwheel " + "x".repeat(900) + " art");
    assert.deepEqual(await context(token,"monarch pavilion"),[]);
    assert.deepEqual(await context(token,"art"),[]);
    const ranked = await context(token,"Project minutes Atlas");
    assert.equal(ranked.length,3);
    assert.ok(ranked.some(result => result.id === calendarMeeting.id));
    assert.ok(ranked.some(result => result.id === nearby.id));
    assert.equal(ranked.filter(result => result.excerpt === longExcerpt.slice(0,700)).length,1);
    assert.deepEqual(await context(other,"Project minutes Atlas"),[]);
    assert.equal((await api("/api/vm/drive",{method:"DELETE",token})).status,200);
    assert.equal((await importFile("file",token)).status,409);
    assert.deepEqual((await context(token,"Project minutes Atlas")).map(source => source.provider),["calendar"]);
  } finally {
    try {
      await db.query("DELETE FROM local_knowledge.hint WHERE account_id=ANY($1::uuid[])",[owners]);
      await db.appUser.deleteMany({where:{id:{in:owners}}});
    } finally {
      await app.close();
    }
  }
});
