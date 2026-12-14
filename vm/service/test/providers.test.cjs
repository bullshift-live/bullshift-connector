require("reflect-metadata");
const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const { test } = require("node:test");
const { VmAccessGuard } = require("../dist/vm/vm-access");

test("guest validates the private bridge key format at startup", () => {
  for (const token of [undefined, "", "shared", "x".repeat(64)]) assert.throws(() => new VmAccessGuard(token));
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
  Object.assign(process.env, {
    DATABASE_URL: process.env.VM_TEST_DATABASE_URL,
    TELEGRAM_SESSION_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    TELEGRAM_CONTEXT_POLL_MS: "600000",
    GOOGLE_CLIENT_ID: "desktop-test", GOOGLE_CLIENT_SECRET: "installed-secret",
    GOOGLE_REDIRECT_URI: "http://127.0.0.1:47835/api/auth/google/callback",
    GOOGLE_TOKEN_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    NOTION_TOKEN_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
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
    const api = (path, { method = "GET", token, cookie, secret = bridge, body } = {}) => fetch(base + path, {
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
    assert.deepEqual(await search(token,source.id),["December agenda"]);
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
    await db.gmailMailbox.update({where:{id:mailbox},data:{knowledgeEnabled:false}});
    assert.deepEqual(await search(token,gmail.id,"nightingale"),[]);

    const page = randomUUID();
    t.mock.method(NotionApi.prototype, "pages", async function* () {
      yield {id:page,title:"Notion fixture",edited:new Date().toISOString(),removed:false};
    });
    t.mock.method(NotionApi.prototype, "text", async id => {
      assert.equal(id,page);
      return "Skylark agenda";
    });
    await db.notionConnection.create({data:{userId:owners[0],workspaceId:randomUUID(),workspaceName:"Fixture",
      credentials:new TokenCipher("NOTION_TOKEN_ENCRYPTION_KEY").encrypt(JSON.stringify({access_token:"fixture"}))}});
    await notionWorker.tick();
    const notion = (await sources()).find(s => s.provider === "notion");
    assert.equal(notion?.title,"Notion fixture","Notion indexing created a searchable source");
    assert.deepEqual(await search(token,notion.id,"skylark"),["Skylark agenda"]);
    assert.deepEqual(await search(other,notion.id,"skylark"),[]);
    assert.equal((await api("/api/integrations/notion",{method:"DELETE",token})).status,200);
    assert.deepEqual(await search(token,notion.id,"skylark"),[]);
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
    const connection = randomUUID();
    const mcp = app.get(require("../dist/mcp/mcp.service").McpService);
    t.mock.method(mcp,"searchLibraryPages",async (user,id,q) => {
      assert.equal(user,owners[0]);
      assert.equal(id,connection);
      assert.equal(q,"agenda");
      return {hosted:true,result:{content:[{type:"text",text:JSON.stringify([{id:"page",title:"GBrain agenda"}])}]}};
    });
    const pages = await (await api("/api/knowledge/gbrain/search?connection_id=" + connection + "&q=agenda",{token})).json();
    assert.equal(pages.pages[0].title,"GBrain agenda");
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
    assert.ok((await api(callback, { cookie })).status < 400);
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
    assert.equal((await api("/api/vm/drive",{method:"DELETE",token})).status,200);
    assert.equal((await importFile("file",token)).status,409);
  } finally {
    try {
      await db.query("DELETE FROM local_knowledge.hint WHERE account_id=ANY($1::uuid[])",[owners]);
      await db.appUser.deleteMany({where:{id:{in:owners}}});
    } finally {
      await app.close();
    }
  }
});
