import { displayVariants } from "../display-translations/field-variants";
import { BadGatewayException, HttpException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { DatabaseService } from "../database/database.service";
import { TelegramClientService } from "./telegram-client.service";

type Scope = {user_id:string; person_id:string; session_id:string; grant_id:string; chat_id:string};
type Target = Scope & {reply_to_id:number|null;id:number; text:string; access_hash:string|null; high_id:number;voice_document_id:string|null;revision:string};
type Draft = {display_translations?:unknown;id:string; text:string; dispatch_started:boolean; sent:boolean; source_digest:string; random_id:bigint};
const draftView = (d:Draft) => {
  const pairs = displayVariants([d.text],d.display_translations);
  return {id:d.id,text:d.text,status:d.sent ? "sent" : d.dispatch_started ? "pending" : "draft",...(pairs.length > 0 && {display_translations:pairs})};
};
// A checked voice document and its nonempty transcript can be replied to independently of portrait extraction.
export const replySource = Prisma.sql`(m.portrait_source_verified OR (m.voice_document_id IS NOT NULL AND NOT m.outgoing))`;
export const replyRevision = Prisma.sql`encode(sha256(convert_to(m.body,'UTF8') ||
  CASE WHEN m.voice_document_id IS NULL THEN ''::bytea ELSE decode('00','hex') || convert_to(m.voice_document_id,'UTF8') END),'hex')`;
const incoming = Prisma.sql`${replySource} AND m.invitation_eligible AND NOT m.outgoing AND btrim(m.body)<>''`;
function scope(user:string, person:string, grant?:string) {
  return Prisma.sql`g.user_id=${user}::uuid AND g.person_id=${person}::uuid ${grant ? Prisma.sql`AND g.grant_id=${grant}::uuid` : Prisma.empty}`;
}
const chat = Prisma.sql`telegram_portrait_grants g JOIN telegram_context_messages m USING (user_id,session_id,chat_id)`;

@Injectable()
export class TelegramReplyService {
  constructor(private readonly db:DatabaseService,
    private readonly telegram:TelegramClientService) {}

  async list(user:string, person:string, before?:number, grant?:string) {
    // A contact normally has one personal dialog. Keep a pagination cursor pinned to its original grant.
    const [source] = await this.db.$queryRaw<{grant_id:string;backfilling:boolean}[]>`
      SELECT g.grant_id,(NOT c.checked OR c.before_id IS NOT NULL) AS backfilling
      FROM telegram_portrait_grants g JOIN telegram_context_cursors c USING(grant_id)
      WHERE ${scope(user,person,grant)} ORDER BY c.portrait_bootstrap_at DESC,g.grant_id LIMIT 1`;
    if (!source) {
      if (grant) throw new NotFoundException("Telegram chat access changed");
      return {grant_id:null, items:[], next_before:null, backfilling:false};
    }
    const rows = await this.db.$queryRaw<{id:number;text:string;sent_at:Date}[]>`
      SELECT m.message_id AS id,m.body AS text,m.sent_at FROM ${chat}
      WHERE ${scope(user,person,source.grant_id)} AND ${incoming} AND m.message_id < ${before ?? 2147483648}::bigint
      ORDER BY m.message_id DESC LIMIT 21`;
    return {...source, items:rows.slice(0,20), next_before:rows.length>20 ? rows[19].id : null};
  }

  private async target(user:string, person:string, grant:string, id:number) {
    const [row] = await this.db.$queryRaw<Target[]>`SELECT g.*,m.action_reply_to_id AS reply_to_id,m.message_id AS id,m.body AS text,c.access_hash,m.voice_document_id,${replyRevision} AS revision,
      (SELECT max(h.message_id) FROM telegram_context_messages h WHERE h.user_id=g.user_id
        AND h.session_id=g.session_id AND h.chat_id=g.chat_id) AS high_id FROM ${chat} JOIN telegram_context_cursors c USING(grant_id)
      WHERE ${scope(user,person,grant)} AND ${incoming} AND m.message_id=${id}`;
    if (!row) throw new NotFoundException("Incoming Telegram message is no longer available");
    return row;
  }

  async draft(user:string, person:string, grant:string, id:number) {
    await this.target(user,person,grant,id);
    const [existing] = await this.db.$queryRaw<Draft[]>`SELECT * FROM telegram_reply_drafts WHERE
      grant_id=${grant}::uuid AND person_id=${person}::uuid AND message_id=${id} AND dispatch_started`;
    if (existing) return draftView(existing);
    throw new ServiceUnavailableException("Telegram draft generation is unavailable in the connector VM");
  }

  private async findDraft(user:string, person:string, draftId:string) {
    const [d] = await this.db.$queryRaw<(Draft & {grant_id:string;message_id:number})[]>`
      SELECT d.* FROM telegram_reply_drafts d JOIN telegram_portrait_grants g ON g.grant_id=d.grant_id AND g.person_id=d.person_id
      WHERE ${scope(user,person)} AND d.id=${draftId}::uuid`;
    if (!d) throw new NotFoundException("Telegram reply unavailable");
    return d;
  }

  async status(user:string, person:string, draftId:string) {
    return draftView(await this.findDraft(user,person,draftId));
  }

  async send(user:string, person:string, draftId:string, text:string) {
    const d=await this.findDraft(user,person,draftId);
    if (d.dispatch_started && d.text!==text) throw new ConflictException("A different reply was already submitted");
    if (d.sent) return {status:"sent"};
    const pendingSource = "Delivery is unconfirmed and the original message changed. Check the Telegram chat.";
    const t = await this.target(user,person,d.grant_id,d.message_id).catch(error=>{
      if (d.dispatch_started && error instanceof NotFoundException) throw new ConflictException(pendingSource);
      throw error;
    });
    if (t.revision!==d.source_digest) throw new ConflictException(d.dispatch_started ? pendingSource : "Telegram message changed; prepare a new reply");
    if (!t.access_hash) throw new ServiceUnavailableException("Telegram chat is still syncing");
    // Freeze the user's exact approved payload before the network call. All retries (including on another replica)
    // reuse this random_id and text, even if Telegram delivered the message before the original HTTP response was lost.
    const check = async () => {
      const [current] = await this.db.$queryRaw<{id:string}[]>`UPDATE telegram_reply_drafts AS d SET dispatch_started=true,text=${text},
        display_translations=(SELECT jsonb_agg(pair) FROM jsonb_array_elements(d.display_translations) pair WHERE pair->>'original'=${text})
        FROM ${chat} WHERE d.id=${draftId}::uuid AND d.grant_id=g.grant_id AND d.person_id=g.person_id
        AND ${scope(user,person,d.grant_id)} AND ${incoming} AND m.message_id=d.message_id AND ${replyRevision}=${t.revision}
        AND d.source_digest=${d.source_digest} AND (NOT d.dispatch_started OR d.text=${text}) RETURNING d.id`;
      if (!current) throw new ConflictException("Telegram chat, message or approved reply changed");
    };
    try {
      await this.telegram.sendContextualReply(t.session_id,user,t.grant_id,t.chat_id,t.access_hash,d.message_id,t.text,text,d.random_id,check,t.voice_document_id);
    } catch(error) {
      if (d.dispatch_started && error instanceof ConflictException) throw new ConflictException(pendingSource);
      if (error instanceof HttpException) throw error;
      throw new BadGatewayException("Telegram delivery was not confirmed; retry with the same reply");
    }
    await this.db.$executeRaw`UPDATE telegram_reply_drafts SET sent=true WHERE id=${draftId}::uuid AND dispatch_started AND text=${text}`;
    return {status:"sent"};
  }
}
