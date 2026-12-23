import { Body, Controller, Get, Header, Module, Post, Query, Req, UseGuards } from "@nestjs/common";
import { AuthGuard } from "../auth/auth.guard";
import type { PrincipalRequest } from "../auth/auth.types";
import { record, stringField, uuidField } from "../common/validation";
import { DatabaseService } from "../database/database.service";
import { KnowledgeGbrainService } from "../knowledge/knowledge-gbrain.service";
import { documentGrant } from "../knowledge/knowledge-grants";
import { excerptAroundMatch, excerptLimit, excerptSlice, searchTerms } from "../knowledge/passage-search";
import { McpModule } from "../mcp/mcp.module";

type Source = { id: string; title: string; provider: string; connection_id: string | null; page_ref: string | null };

// Keep the current grants shared by manual and automatic retrieval.
const localKnowledgeGrants = `(${documentGrant("k")} OR k.kind='rule' OR (k.kind='decision' AND EXISTS (
  SELECT FROM knowledge_items source WHERE source.id=k.source_id AND source.user_id=k.user_id AND source.enabled
    AND source.status='ready' AND ${documentGrant("source")})))`;
const knowledgeProvider = `CASE WHEN k.kind IN ('rule','decision') THEN k.kind ELSE split_part(k.origin_key,':',1) END`;
const calendarFrom = `FROM meetings m JOIN google_connections g ON g.user_id=m.user_id
  WHERE m.user_id=$1::uuid AND g.sync_status<>'reauthorization_required' AND m.origin_key LIKE 'google:%'
    AND split_part(m.origin_key,':',2)=g.google_sub
    AND g.scopes ?| array['https://www.googleapis.com/auth/calendar.events.readonly','https://www.googleapis.com/auth/calendar.events.owned']`;
const sources = `WITH sources AS (
  SELECT k.id::text, k.title, ${knowledgeProvider} AS provider, k.connection_id, k.page_ref
  FROM knowledge_items k WHERE k.user_id=$1::uuid AND k.enabled AND k.status='ready' AND (
    ${localKnowledgeGrants}
    OR (k.kind='gbrain' AND EXISTS (SELECT FROM mcp_connections m WHERE m.user_id=k.user_id AND m.id=k.connection_id AND m.status='connected')))
  UNION ALL
  SELECT m.id::text, m.title, 'calendar', NULL, NULL ${calendarFrom}
  UNION ALL
  SELECT s.id::text || '/' || c.chat_id,p.name,'telegram',NULL,NULL FROM telegram_context_cursors c
  JOIN telegram_selected_chats sc USING(session_id,chat_id)
  JOIN telegram_sessions s ON s.id=c.session_id AND s.app_owner_id=c.user_id
  JOIN auth_identities i ON i.user_id=c.user_id AND i.provider='telegram' AND i.subject=s.telegram_user->>'id'
  JOIN app_users u ON u.id=c.user_id AND u.personal_telegram_enabled IS TRUE
  JOIN people_identities pi ON pi.user_id=c.user_id AND pi.provider='telegram' AND pi.external_id=c.chat_id
  JOIN people p ON p.user_id=c.user_id AND p.id=pi.person_id
  WHERE c.user_id=$1::uuid AND s.revoked_at IS NULL AND s.expires_at>now()
  UNION ALL
  SELECT DISTINCT n.session_id::text || '/' || n.chat_id, n.title, 'telegram-group',NULL::uuid,NULL::text
  FROM telegram_active_group_notification_messages n WHERE n.user_id=$1::uuid
)`;

const questionWords = new Set("who where when which was were did does please tell show find could would should где кто чем почему какой давайте хорошо спасибо сейчас уже нет думаю просто конечно может нужно можно так для или это ещё еще есть нас все как yes okay thanks right just now never also".split(" "));

function reminderConditions(question: string, atStart: boolean) {
  const conditions = [];
  if (atStart) conditions.push("start");
  if (/цен[аыуе]|стоимост|бюджет|скидк|оплат|тариф|\b(pric\w*|costs?|budget\w*|discount\w*|payment\w*|fees?)\b/i.test(question)) conditions.push("price");
  if (/объ[её]м|рамк[иа]|требован|границ|\b(scope|requirements?|deliverables?)\b/i.test(question)) conditions.push("scope");
  return conditions;
}

function decisionEvidence(query: "q" | "k.q") {
  return `SELECT p.text FROM knowledge_passages p WHERE p.item_id=k.source_id AND btrim(p.text)<>''
    ORDER BY ts_rank_cd(to_tsvector('simple',p.text),${query}) DESC,p.ordinal LIMIT 1`;
}

function decisionExcerpt(statement: string, evidence: string | null, terms: string[]) {
  if (!evidence) return null;
  const available = excerptLimit - statement.length - 2;
  const quote = excerptAroundMatch(evidence, terms, available) || excerptSlice(evidence, 0, available);
  return quote ? `${statement}\n\n${quote}` : null;
}

@Controller("api/vm/hints")
@UseGuards(AuthGuard)
export class VmHintsController {
  constructor(private readonly db: DatabaseService, private readonly gbrain: KnowledgeGbrainService) {}

  @Get("sources")
  @Header("Cache-Control", "no-store")
  async list(@Req() req: PrincipalRequest, @Query("q") filter = "") {
    return (await this.db.query(`${sources} SELECT id,title,provider FROM sources
      WHERE strpos(lower(title),lower($2))>0 ORDER BY title,id LIMIT 200`, [req.auth.userId, stringField(filter, "q", 200, 0)])).rows;
  }

  @Post("search")
  @Header("Cache-Control", "no-store")
  async search(@Req() req: PrincipalRequest, @Body() input: unknown) {
    const body = record(input);
    uuidField(body.meeting_id, "meeting_id");
    const id = stringField(body.source_id, "source_id", 100);
    const terms = searchTerms(stringField(body.question, "question", 512));
    if (!terms.length) return [];
    const params = [req.auth.userId,id];
    const lookup = () => this.db.query<Source>(`${sources} SELECT * FROM sources WHERE id=$2`, params);
    const [source] = (await lookup()).rows;
    if (!source) return [];
    if (source.provider === "gbrain" && source.connection_id && source.page_ref) {
      const page = await this.gbrain.readPage(req.auth.userId, source.connection_id, source.page_ref, AbortSignal.timeout(6000));
      const excerpt = page && excerptAroundMatch(page.text, terms);
      return excerpt && (await lookup()).rows.some(s => s.connection_id === source.connection_id && s.page_ref === source.page_ref) ? [excerpt] : [];
    }
    if (source.provider === "decision") {
      const { rows: [decision] } = await this.db.query<{ title: string; evidence: string }>(`${sources}
        SELECT k.title,evidence.text AS evidence FROM knowledge_items k JOIN sources s ON s.id=k.id::text AND s.provider='decision'
        CROSS JOIN to_tsquery('simple',$3) q JOIN LATERAL (${decisionEvidence("q")}) evidence ON true
        WHERE k.id=$2::uuid AND to_tsvector('simple',k.title) @@ q`, [...params, terms.join(" | ")]);
      const statement = decision && excerptAroundMatch(decision.title, terms, 350);
      const excerpt = statement && decisionExcerpt(statement, decision.evidence, terms);
      return excerpt ? [excerpt] : [];
    }
    const query = source.provider === "telegram"
      ? `SELECT m.body AS text FROM telegram_context_messages m JOIN sources s ON s.id=$2 AND s.provider='telegram'
         WHERE m.user_id=$1::uuid AND m.session_id=split_part($2,'/',1)::uuid AND m.chat_id=split_part($2,'/',2)
         AND to_tsvector('simple',m.body) @@ q ORDER BY ts_rank(to_tsvector('simple',m.body),q) DESC,m.sent_at DESC`
      : source.provider === "telegram-group"
      ? `SELECT n.body AS text FROM telegram_active_group_notification_messages n
         WHERE n.user_id=$1::uuid AND n.session_id=split_part($2,'/',1)::uuid AND n.chat_id=split_part($2,'/',2)
         AND to_tsvector('simple',n.body) @@ q ORDER BY ts_rank(to_tsvector('simple',n.body),q) DESC,n.sent_at DESC`
      : source.provider === "calendar"
      ? `SELECT concat_ws(' ',m.title,m.scheduled_at::text) AS text FROM meetings m JOIN sources s ON s.id=$2 AND s.provider='calendar'
         WHERE m.user_id=$1::uuid AND m.id=$2::uuid AND to_tsvector('simple',m.title) @@ q`
      : `SELECT p.text FROM knowledge_passages p JOIN sources s ON s.id=$2 WHERE p.item_id=$2::uuid
         AND to_tsvector('simple',p.text) @@ q ORDER BY ts_rank(to_tsvector('simple',p.text),q) DESC,p.ordinal`;
    const result = await this.db.query<{text: string}>(`${sources} SELECT matches.text FROM to_tsquery('simple',$3) q
      CROSS JOIN LATERAL (${query} LIMIT 3) matches`, [...params, terms.join(" | ")]);
    return result.rows.flatMap(row => excerptAroundMatch(row.text, terms) ?? []);
  }

  @Post("context")
  @Header("Cache-Control", "no-store")
  async context(@Req() req: PrincipalRequest, @Body() input: unknown) {
    const body = record(input);
    uuidField(body.meeting_id, "meeting_id");
    const question = stringField(body.question, "question", 512);
    return this.lookup(req.auth.userId, question, reminderConditions(question, body.at_start === true));
  }

  @Post("memory")
  @Header("Cache-Control", "no-store")
  memory(@Req() req: PrincipalRequest, @Body() input: unknown) {
    return this.lookup(req.auth.userId, stringField(record(input).question, "question", 512));
  }

  private async lookup(owner: string, question: string, conditions: string[] | null = null) {
    const terms = searchTerms(question).filter(term => !questionWords.has(term));
    if (!terms.length && !conditions?.length) return [];

    const { rows } = await this.db.query<{ id: string; title: string; provider: string; text: string; triggered: boolean; evidence: string | null }>(`
      WITH search_query AS (SELECT to_tsquery('simple',nullif($2,'')) AS q), candidates AS (
        SELECT k.id,k.title,${knowledgeProvider} AS provider,p.text,p.ordinal,k.source_id,
          to_tsvector('simple',p.text) AS document,q,false AS triggered
        FROM knowledge_passages p JOIN knowledge_items k ON k.id=p.item_id CROSS JOIN search_query
        WHERE k.user_id=$1::uuid AND k.enabled AND k.status='ready' AND ${localKnowledgeGrants}
          AND ($4::text[] IS NULL OR k.kind<>'rule')
          AND to_tsvector('simple',p.text) @@ q
        UNION ALL
        SELECT m.id,m.title,'calendar',concat_ws(' ',m.title,m.scheduled_at::text),0,NULL::uuid,
          to_tsvector('simple',m.title),(SELECT q FROM search_query),false
        ${calendarFrom} AND m.scheduled_at IS NOT NULL AND m.calendar_sync_issue IS DISTINCT FROM 'cancelled'
          AND to_tsvector('simple',m.title) @@ (SELECT q FROM search_query)
        UNION ALL
        SELECT k.id,k.title,'rule',k.title,0,NULL::uuid,NULL::tsvector,(SELECT q FROM search_query),true
        FROM knowledge_items k WHERE k.user_id=$1::uuid AND k.enabled AND k.status='ready' AND k.kind='rule' AND k.condition=ANY($4::text[])
      ), ranked AS (
        SELECT *, (SELECT count(*) FROM unnest(tsvector_to_array(document)) AS word
          WHERE word=ANY($3::text[])) AS coverage
        FROM candidates
      ), shortlist AS (
        SELECT *,ts_rank_cd(document,q) AS rank FROM ranked WHERE triggered OR coverage>=least(2,cardinality($3::text[]))
        ORDER BY triggered DESC,coverage DESC,rank DESC,id,ordinal LIMIT 18
      )
      SELECT k.id,k.title,k.provider,k.text,k.triggered,evidence.text AS evidence FROM shortlist k
      LEFT JOIN LATERAL (${decisionEvidence("k.q")}) evidence ON k.provider='decision'
      ORDER BY k.triggered DESC,k.coverage DESC,k.rank DESC,k.id,k.ordinal
    `, [owner, terms.join(" | "), terms, conditions]);

    // shortcut: the ranked shortlist may contain repeated excerpts, deduplicate in SQL if repetition exhausts it.
    const excerpts = new Set<string>();
    const matches = [];
    for (const { id, title, provider, text, triggered, evidence } of rows) {
      const statement = triggered ? excerptSlice(text) : excerptAroundMatch(text, terms, provider === "decision" ? 350 : excerptLimit);
      if (!statement) continue;
      // When ranking used the whole passage, the excerpt must still contain the matching words.
      const words = new Set(statement.toLowerCase().match(/[\p{L}\p{N}]+/gu));
      if (!triggered && terms.filter(term => words.has(term)).length < Math.min(terms.length, 2)) continue;
      const excerpt = provider === "decision" ? decisionExcerpt(statement, evidence, terms) : statement;
      if (!excerpt || excerpts.has(excerpt)) continue;
      excerpts.add(excerpt);
      matches.push({ id, title, provider, excerpt });
      if (matches.length === 3) break;
    }
    return matches;
  }

  @Post("archive")
  async save(@Req() req: PrincipalRequest, @Body() input: unknown) {
    const b = record(input);
    await this.db.query(`INSERT INTO local_knowledge.hint(account_id,meeting_id,id,body) VALUES($1::uuid,$2::uuid,$3::uuid,$4)
      ON CONFLICT(account_id,meeting_id,id) DO NOTHING`, [req.auth.userId, uuidField(b.meeting_id,"meeting_id"), uuidField(b.id,"id"), stringField(b.hint,"hint",700)]);
    return { saved: true };
  }

  @Get("archive")
  @Header("Cache-Control", "no-store")
  async history(@Req() req: PrincipalRequest, @Query("meeting_id") meeting: string) {
    return (await this.db.query(`SELECT id,body AS hint FROM local_knowledge.hint WHERE account_id=$1::uuid
      AND meeting_id=$2::uuid ORDER BY created_at DESC,id LIMIT 50`, [req.auth.userId, uuidField(meeting,"meeting_id")])).rows;
  }
}
@Module({imports:[McpModule],controllers:[VmHintsController],providers:[KnowledgeGbrainService]})
export class VmHintsModule {}
