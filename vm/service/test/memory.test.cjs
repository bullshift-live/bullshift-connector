require("reflect-metadata");
const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const { test } = require("node:test");
const { VmMemoryController } = require("../dist/vm/vm-memory.controller");

const source = { id: "desktop:0", kind: "notion", title: "Operations", quote: "The meeting starts at ten." };
const payload = () => ({
  request_id: randomUUID(),
  question: "When does the meeting start?",
  claims: [{ text: "At ten.", citations: [source.id] }],
  sources: [source],
});

test("the VM rejects invalid or oversized Memory snapshots before opening a transaction", async () => {
  const controller = new VmMemoryController({
    transaction() { assert.fail("Invalid snapshot reached the database"); },
  });
  const req = { auth: { userId: randomUUID() } };
  const thread = randomUUID();
  for (const body of [
    { ...payload(), question: "\0" },
    { ...payload(), sources: [{ ...source, quote: "\ud800" }] },
    { ...payload(), sources: [] },
    { ...payload(), claims: [] },
    { ...payload(), sources: [source, source] },
    { ...payload(), sources: Array.from({ length: 12 }, (_, i) => ({ ...source, id: "source:" + i, quote: "本".repeat(4000) })),
      claims: [{ text: "At ten.", citations: ["source:0"] }] },
  ]) {
    await assert.rejects(controller.save(req, thread, body), error => error.getStatus?.() === 400);
  }
});

test("the private bridge saves account-scoped Memory history and returns stable pages", {
  skip: !process.env.VM_TEST_DATABASE_URL,
  timeout: 15_000,
}, async () => {
  process.env.DATABASE_URL = process.env.VM_TEST_DATABASE_URL;
  const { Module } = require("@nestjs/common");
  const { NestFactory } = require("@nestjs/core");
  const { AuthGuard } = require("../dist/auth/auth.guard");
  const { AuthService } = require("../dist/auth/auth.service");
  const { DatabaseModule } = require("../dist/database/database.module");
  const { DatabaseService } = require("../dist/database/database.service");
  const { VmAccessGuard } = require("../dist/vm/vm-access");
  const { VmSessionController } = require("../dist/vm/vm-session.controller");
  class FixtureModule {}
  Module({ imports: [DatabaseModule], controllers: [VmSessionController, VmMemoryController], providers: [AuthService, AuthGuard] })(FixtureModule);

  const app = await NestFactory.create(FixtureModule, { logger: false, abortOnError: false });
  const db = app.get(DatabaseService);
  const bridge = randomBytes(32).toString("hex");
  const owners = [randomUUID(), randomUUID()];
  app.useGlobalGuards(new VmAccessGuard(bridge));
  try {
    await app.listen(0, "127.0.0.1");
    const base = await app.getUrl();
    const api = (path, token, body, secret = bridge) => fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "x-bullshift-bridge": secret, ...(token && { Authorization: "Bearer " + token }),
        ...(body && { "Content-Type": "application/json" }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    const [owner, other] = await Promise.all(owners.map(async user_id => {
      const session = await api("/api/vm/session", undefined, { user_id });
      assert.equal(session.status, 201);
      return (await session.json()).access_token;
    }));

    const list = "/api/memory/threads";
    const path = list + "/" + randomUUID() + "/turns";
    assert.equal((await api(list, owner, undefined, "wrong")).status, 401);
    assert.equal((await api(list)).status, 401);
    assert.equal((await api(path, owner)).status, 404);
    const first = { ...payload(), sources: [{ ...source, href: "https://example.test/" }] };
    const replies = await Promise.all([api(path, owner, first), api(path, owner, first)]);
    for (const reply of replies) {
      assert.equal(reply.status, 201);
      assert.equal(reply.headers.get("cache-control"), "no-store");
    }
    const [saved, duplicate] = await Promise.all(replies.map(reply => reply.json()));
    assert.deepEqual(duplicate, saved);
    assert.equal(saved.thread.title, first.question);
    assert.equal(saved.thread.first_turn_id, first.request_id);
    assert.equal(saved.thread.person_id, null);
    assert.deepEqual(saved.turns, [{
      id: first.request_id, question: first.question, claims: first.claims, sources: [source],
      status: "answered", incomplete: false,
    }]);

    assert.equal((await api(path, owner, { ...first, question: "Different question" })).status, 409);
    const second = { ...payload(), question: "Which other meetings are there?", claims: [], sources: [] };
    assert.equal((await api(path, owner, second)).status, 201);
    assert.equal((await api(path + "?limit=31", owner)).status, 400);
    const latest = await (await api(path + "?limit=1", owner)).json();
    assert.equal(latest.turns[0].id, second.request_id);
    assert.equal(latest.turns[0].status, "no_evidence");
    assert.equal(latest.next_before, second.request_id);
    const earlier = await (await api(path + "?limit=1&before=" + latest.next_before, owner)).json();
    assert.deepEqual(earlier.turns, saved.turns);
    assert.equal(earlier.next_before, null);
    assert.deepEqual(await (await api(list, owner)).json(), { threads: [latest.thread] });
    assert.deepEqual(await (await api(list, other)).json(), { threads: [] });
    await db.query(`INSERT INTO local_knowledge.memory_thread (account_id,id,first_turn_id,title,updated_at)
      SELECT $1::uuid,gen_random_uuid(),gen_random_uuid(),'Archive',now()-interval '1 day' FROM generate_series(1,100)`, [owners[0]]);
    const page = await (await api(list, owner)).json();
    assert.equal(page.threads.length, 100);
    const last = await (await api(list + "?cursor=" + page.next_cursor, owner)).json();
    assert.equal(last.threads.length, 1);
    assert.equal(last.next_cursor, undefined);
    assert.ok(!page.threads.some(row => row.id === last.threads[0].id));
    assert.equal((await api(path, other)).status, 404);
  } finally {
    try {
      for (const id of owners) await db.query("DELETE FROM local_knowledge.memory_thread WHERE account_id=$1::uuid", [id]);
      await db.appUser.deleteMany({ where: { id: { in: owners } } });
    } finally { await app.close(); }
  }
});
