import { Body, Controller, Get, Header, Module, Post, Query, Req, UseGuards } from "@nestjs/common";
import { AuthGuard } from "../auth/auth.guard";
import type { PrincipalRequest } from "../auth/auth.types";
import { record, stringField, uuidField } from "../common/validation";
import { DatabaseService } from "../database/database.service";
import { KnowledgeGbrainService } from "../knowledge/knowledge-gbrain.service";
import { excerptAroundMatch, searchTerms } from "../knowledge/passage-search";
import { McpModule } from "../mcp/mcp.module";

type Source = { id: string; title: string; provider: string; connection_id: string | null; page_ref: string | null };

// Reuse the same current grants for listing and retrieval so disconnected sources disappear from both.
const sources = `WITH sources AS (
  SELECT k.id::text, k.title, split_part(k.origin_key,':',1) AS provider, k.connection_id, k.page_ref
  FROM knowledge_items k WHERE k.user_id=$1::uuid AND k.enabled AND k.status='ready' AND (
    EXISTS (SELECT FROM "GmailMailbox" b WHERE b.id=k.gmail_mailbox_id AND b."userId"=k.user_id AND NOT b.revoked AND b."knowledgeEnabled")
    OR (k.origin_key LIKE 'notion:%' AND EXISTS (SELECT FROM notion_connections n WHERE n.user_id=k.user_id
      AND n.workspace_id::text=split_part(k.origin_key,':',2)))
    OR (k.origin_key LIKE 'drive:%' AND EXISTS (SELECT FROM vm_drive_grants g WHERE g.user_id=k.user_id
      AND g.google_sub=split_part(k.origin_key,':',2)))
    OR (k.kind='gbrain' AND EXISTS (SELECT FROM mcp_connections m WHERE m.user_id=k.user_id AND m.id=k.connection_id AND m.status='connected')))
  UNION ALL
  SELECT m.id::text, m.title, 'calendar', NULL, NULL FROM meetings m JOIN google_connections g ON g.user_id=m.user_id
  WHERE m.user_id=$1::uuid AND g.sync_status<>'reauthorization_required' AND m.origin_key LIKE 'google:%' AND split_part(m.origin_key,':',2)=g.google_sub
    AND g.scopes ?| array['https://www.googleapis.com/auth/calendar.events.readonly','https://www.googleapis.com/auth/calendar.events.owned']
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
