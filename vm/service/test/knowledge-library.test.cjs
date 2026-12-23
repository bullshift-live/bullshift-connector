require("reflect-metadata");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { test } = require("node:test");
const { DatabaseService } = require("../dist/database/database.service");
const { KnowledgeImportService } = require("../dist/knowledge/knowledge-import.service");
const { KnowledgeService } = require("../dist/knowledge/knowledge.service");
const { excerptAroundMatch } = require("../dist/knowledge/passage-search");
const { VmHintsController } = require("../dist/vm/vm-hints.module");

test("excerpt windows preserve Unicode characters at both boundaries", () => {
  const startsInsideEmoji = "a".repeat(10) + "😀" + "b".repeat(159) + "needle";
  assert.equal(excerptAroundMatch(startsInsideEmoji, ["needle"]), "b".repeat(159) + "needle");
  const endsInsideEmoji = "needle" + "a".repeat(693) + "😀";
  assert.equal(excerptAroundMatch(endsInsideEmoji, ["needle"]), endsInsideEmoji.slice(0, 699));
});

test("document chunks are ordered, isolated by account and imported only after completion", async t => {
  const [owner, other, uploadId] = [randomUUID(), randomUUID(), randomUUID()];
  const imports = new KnowledgeImportService({}, {});
  const importDocument = t.mock.method(imports, "document", async (userId, file) => {
    assert.equal(userId, owner);
    assert.equal(file.originalname, "notes.txt");
    assert.deepEqual(file.buffer, Buffer.from("First second"));
  });
  const part = (offset, text, overrides = {}) => ({
    id: uploadId, offset, size: 12, name: "notes.txt", mime: "", data: Buffer.from(text).toString("base64"), ...overrides,
  });
  assert.deepEqual(await imports.upload(owner, part(0, "First ")), { received: 6 });
  assert.equal(importDocument.mock.callCount(), 0);
  await assert.rejects(imports.upload(other, part(6, "second")), /Start the document upload again/);
  await assert.rejects(imports.upload(owner, part(7, "later")), /does not match the active document/);
  await assert.rejects(imports.upload(owner, part(6, "second", { data: "c2Vjb25k\n" })), /Invalid upload chunk/);
  await assert.rejects(imports.upload(owner, part(6, "second", { name: "other.txt" })), /does not match the active document/);
  await assert.rejects(imports.upload(other, part(0, "First ", { size: 20 * 1024 * 1024 + 1 })), /Invalid upload chunk/);
  assert.deepEqual(await imports.upload(owner, part(6, "second")), { received: 12 });
  assert.equal(importDocument.mock.callCount(), 1);
});

test("VM library hints respect the account, enabled status and decision source", {
  skip: !process.env.VM_TEST_DATABASE_URL,
}, async () => {
  const db = new DatabaseService({ datasourceUrl: process.env.VM_TEST_DATABASE_URL });
  const [owner, other, meetingId] = [randomUUID(), randomUUID(), randomUUID()];
  const imports = new KnowledgeImportService(db, {});
  const knowledge = new KnowledgeService(db);
  const hints = new VmHintsController(db, {});
  const principal = id => ({ auth: { userId: id } });
  const context = (id, question, start) => hints.context(principal(id), { meeting_id: meetingId, question, at_start: start });
  const memory = (id, question) => hints.memory(principal(id), { question });
  try {
    await db.appUser.createMany({ data: [{ id: owner, name: "Owner" }, { id: other, name: "Other" }] });
    const text = "Meridian pavilion source excerpt";
    await imports.upload(owner, {
      id: randomUUID(), offset: 0, size: Buffer.byteLength(text), name: "notes.txt", mime: "text/plain",
      data: Buffer.from(text).toString("base64"),
    });
    const { items: [document] } = await knowledge.list(owner);
    assert.equal(document.origin, "upload");
    assert.equal((await knowledge.detail(owner, document.id)).passages[0].text, text);
    const rule = await knowledge.create(owner, { kind: "rule", title: "Minimum threshold applies", condition: "price" });
    const request = await knowledge.create(owner, { kind: "rule", title: "Review the contract", condition: "request" });
    const opening = await knowledge.create(owner, { kind: "rule", title: "Introduce your colleague", condition: "start" });
    const scope = await knowledge.create(owner, { kind: "rule", title: "Ask about deadlines", condition: "scope" });
    const input = { kind: "decision", title: "Scope workshop agreed", date: "2026-02-28", source_id: document.id };
    await assert.rejects(knowledge.create(other, input), /Unavailable decision source/);
    await assert.rejects(knowledge.create(owner, { ...input, date: "2026-02-30" }), /Invalid date/);
    const decision = await knowledge.create(owner, input);
    assert.equal((await context(owner, "Meridian pavilion"))[0].provider, "upload");
    assert.equal((await context(owner, "What is the pricing?"))[0].id, rule.id);
    assert.equal((await context(owner, "What are the requirements?"))[0].id, scope.id);
    assert.deepEqual(await context(owner, "Minimum threshold"), []);
    assert.deepEqual(await context(owner, "Review the contract"), []);
    assert.equal((await memory(owner, "Review the contract"))[0].id, request.id);
    assert.deepEqual(await context(owner, "?"), []);
    assert.deepEqual(await context(owner, "?", "true"), []);
    assert.equal((await context(owner, "?", true))[0].id, opening.id);
    assert.deepEqual(new Set((await context(owner, "Pricing requirements", true)).map(hit => hit.id)),
      new Set([opening.id, rule.id, scope.id]));
    assert.equal((await context(owner, "Scope workshop")).some(hit => hit.id === decision.id), false);
    assert.deepEqual(await memory(owner, "Scope workshop"), []);
    assert.deepEqual(await hints.search(principal(owner), { meeting_id: meetingId, source_id: decision.id, question: "Scope workshop" }), []);
    const sourceExcerpt = "Workshop scope includes design research.";
    await db.knowledgePassage.create({ data: { itemId: document.id, ordinal: 1, text: sourceExcerpt } });
    const expectedDecision = "Scope workshop agreed\n\n" + sourceExcerpt;
    assert.equal((await memory(owner, "Scope workshop")).find(hit => hit.id === decision.id).excerpt, expectedDecision);
    assert.deepEqual(await hints.search(principal(owner), { meeting_id: meetingId, source_id: decision.id, question: "Scope workshop" }), [expectedDecision]);
    assert.deepEqual(await context(other, "Scope workshop"), []);
    await knowledge.toggle(owner, scope.id, { enabled: false });
    await knowledge.toggle(owner, document.id, { enabled: false });
    assert.deepEqual(await context(owner, "Meridian pavilion"), []);
    assert.deepEqual(await context(owner, "Scope workshop"), []);
    assert.deepEqual(await memory(owner, "Scope workshop"), []);
    assert.deepEqual(await hints.search(principal(owner), { meeting_id: meetingId, source_id: decision.id, question: "Scope workshop" }), []);
    await assert.rejects(knowledge.create(owner, input), /Unavailable decision source/);
  } finally {
    try { await db.appUser.deleteMany({ where: { id: { in: [owner, other] } } }); }
    finally { await db.$disconnect(); }
  }
});
