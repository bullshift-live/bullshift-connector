import { BadRequestException, Body, ConflictException, Controller, Get, Header, NotFoundException, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import { AuthGuard } from "../auth/auth.guard";
import type { PrincipalRequest } from "../auth/auth.types";
import { record, stringField, uuidField } from "../common/validation";
import { DatabaseService } from "../database/database.service";

type Claim = { text: string; citations: string[] };
type Source = { id: string; kind: string; title: string; quote: string };
type Snapshot = { id: string; question: string; claims: Claim[]; sources: Source[] };
type Thread = { id: string; title: string; first_turn_id: string; updated_at: Date; person_id: null };

const threadFields = "id,title,first_turn_id,updated_at,NULL::uuid AS person_id";
const turnFields = "id,question,claims,sources";
const maxPage = 30;
const pageBudget = 768 * 1024;
const turnBudget = 128 * 1024;

function snapshotText(value: unknown, name: string, max: number, min = 1): string {
  if (typeof value !== "string" || /\u0000|[\ud800-\udfff]/u.test(value))
    throw new BadRequestException("Invalid field " + name);
  stringField(value, name, max, min);
  return value;
}

function snapshot(input: unknown): Snapshot {
  const body = record(input);
  const id = uuidField(body.request_id, "request_id");
  const question = snapshotText(body.question, "question", 512).trim();
  if (!Array.isArray(body.claims) || body.claims.length > 12 ||
      !Array.isArray(body.sources) || body.sources.length > 21)
    throw new BadRequestException("Invalid Memory answer");

  const ids = new Set<string>();
  const sources = body.sources.map(row => {
    const source = record(row);
    const id = snapshotText(source.id, "source id", 512);
    if (ids.has(id)) throw new BadRequestException("Duplicate Memory source");
    ids.add(id);
    return { id, kind: snapshotText(source.kind, "source kind", 80),
      title: snapshotText(source.title, "source title", 1000, 0), quote: snapshotText(source.quote, "source quote", 4000) };
  });
  const claims = body.claims.map(row => {
    const claim = record(row);
    if (!Array.isArray(claim.citations) || !claim.citations.length || claim.citations.length > ids.size ||
        !claim.citations.every((item: unknown) => typeof item === "string" && ids.has(item)))
      throw new BadRequestException("Invalid Memory citations");
    return { text: snapshotText(claim.text, "claim text", 2400), citations: claim.citations as string[] };
  });
  if (!claims.length && sources.length) throw new BadRequestException("Invalid Memory sources");
  const turn = { id, question, claims, sources };
  if (Buffer.byteLength(JSON.stringify(turn)) > turnBudget) throw new BadRequestException("Memory answer too large");
  return turn;
}

function visible(turn: Snapshot) {
  return { ...turn, status: turn.claims.length ? "answered" : "no_evidence", incomplete: false };
}

@Controller("api/memory/threads")
@UseGuards(AuthGuard)
export class VmMemoryController {
  constructor(private readonly db: DatabaseService) {}

  @Get()
  @Header("Cache-Control", "no-store")
  async list(@Req() req: PrincipalRequest, @Query("cursor") rawCursor?: string) {
    const cursor = rawCursor === undefined ? null : uuidField(rawCursor, "cursor");
    const { rows } = await this.db.query<Thread>(`SELECT ${threadFields} FROM local_knowledge.memory_thread
      WHERE account_id=$1::uuid AND ($2::uuid IS NULL OR (updated_at,id) < (
        SELECT updated_at,id FROM local_knowledge.memory_thread WHERE account_id=$1::uuid AND id=$2::uuid
      )) ORDER BY updated_at DESC,id DESC LIMIT 101`, [req.auth.userId, cursor]);
    return { threads: rows.slice(0, 100), ...(rows.length > 100 && { next_cursor: rows[99].id }) };
  }

  @Get(":id/turns")
  @Header("Cache-Control", "no-store")
  async history(@Req() req: PrincipalRequest, @Param("id") rawId: string,
    @Query("limit") limit = String(maxPage), @Query("before") before?: string) {
    const id = uuidField(rawId, "thread_id");
    const cursor = before === undefined ? null : uuidField(before, "before");
    if (typeof limit !== "string" || !/^(?:[1-9]|[12]\d|30)$/.test(limit))
      throw new BadRequestException("limit must be 1 to 30");
    const scope = [req.auth.userId, id];
    const [thread] = (await this.db.query<Thread>(`SELECT ${threadFields} FROM local_knowledge.memory_thread
      WHERE account_id=$1::uuid AND id=$2::uuid`, scope)).rows;
    if (!thread) throw new NotFoundException("Memory thread not found");
    const { rows } = await this.db.query<Snapshot>(`SELECT ${turnFields} FROM local_knowledge.memory_turn
      WHERE account_id=$1::uuid AND thread_id=$2::uuid AND ($3::uuid IS NULL OR seq < (
        SELECT seq FROM local_knowledge.memory_turn WHERE account_id=$1::uuid AND thread_id=$2::uuid AND id=$3::uuid
      )) ORDER BY seq DESC LIMIT $4::int`, [...scope, cursor, Number(limit) + 1]);
    const turns: ReturnType<typeof visible>[] = [];
    let remaining = pageBudget;
    for (const row of rows.slice(0, Number(limit))) {
      const turn = visible(row);
      remaining -= Buffer.byteLength(JSON.stringify(turn)) + 1;
      if (remaining < 0) break;
      turns.push(turn);
    }
    const next_before = rows.length > turns.length ? turns.at(-1)?.id ?? null : null;
    return { thread, turns: turns.reverse(), next_before };
  }

  @Post(":id/turns")
  @Header("Cache-Control", "no-store")
  async save(@Req() req: PrincipalRequest, @Param("id") rawId: string, @Body() input: unknown) {
    const id = uuidField(rawId, "thread_id");
    const turn = snapshot(input);
    const scope = [req.auth.userId, id];
    return this.db.transaction(async tx => {
      await tx.query(`INSERT INTO local_knowledge.memory_thread(account_id,id,first_turn_id,title)
        VALUES($1::uuid,$2::uuid,$3::uuid,left($4,110)) ON CONFLICT(account_id,id) DO NOTHING`,
        [...scope, turn.id, turn.question]);
      const [thread] = (await tx.query<Thread>(`SELECT ${threadFields} FROM local_knowledge.memory_thread
        WHERE account_id=$1::uuid AND id=$2::uuid FOR UPDATE`, scope)).rows;
      const existing = (await tx.query<Snapshot>(`SELECT ${turnFields} FROM local_knowledge.memory_turn
        WHERE account_id=$1::uuid AND thread_id=$2::uuid AND id=$3::uuid`, [...scope, turn.id])).rows[0];
      if (existing) {
        if (existing.question !== turn.question) throw new ConflictException("Request already used for a different question");
        return { thread, turns: [visible(existing)] };
      }
      await tx.query(`INSERT INTO local_knowledge.memory_turn(account_id,thread_id,id,question,claims,sources)
        VALUES($1::uuid,$2::uuid,$3::uuid,$4,$5::jsonb,$6::jsonb)`,
        [...scope, turn.id, turn.question, JSON.stringify(turn.claims), JSON.stringify(turn.sources)]);
      const [updated] = (await tx.query<Thread>(`UPDATE local_knowledge.memory_thread SET updated_at=clock_timestamp()
        WHERE account_id=$1::uuid AND id=$2::uuid RETURNING ${threadFields}`, scope)).rows;
      return { thread: updated, turns: [visible(turn)] };
    });
  }
}
