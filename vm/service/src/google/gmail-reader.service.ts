import { Prisma } from "@prisma/client";
import { type BilingualText } from "../display-translations/bilingual-text";
import { displayVariants, fieldTranslations } from "../display-translations/field-variants";
import { gmailDispatchDuration } from "../common/metrics";
import { BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { DatabaseService } from "../database/database.service";
import { GlassesPreferencesService } from "../notifications/glasses-preferences.service";
import { GmailApi, GmailRequestError } from "./gmail-api.service";
import { bodyText, currentText, eligible, header, isAnswered, loadTextParts, recipient, wireReply, type GmailMail } from "./gmail-content";
import { gmailCard } from "./gmail-sync.service";

function summaryInput(mail: GmailMail) {
  return {subject: header(mail.payload, "Subject"), body: currentText(mail).slice(0, 24000)};
}

type SavedGmailSummary = {digest:string; original:string; language:string; translations:Partial<BilingualText>};

function contentDigest(input:ReturnType<typeof summaryInput>) {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

function savedSummary(value:Prisma.JsonValue, digest:string):SavedGmailSummary | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value) || value.digest !== digest || typeof value.original !== "string" ||
      typeof value.language !== "string" || !value.original.trim()) return;
  return {digest,original:value.original,language:value.language,translations:fieldTranslations(value.original,value.translations) ?? {}};
}

function summaryFor(saved:SavedGmailSummary, language:string) {
  if (saved.language === language) return saved.original;
  const locale = language.split("-")[0];
  return locale === "ru" || locale === "en" ? saved.translations[locale] : undefined;
}

@Injectable()
export class GmailReader {
  // Bounded per process. Only reuse the body after Gmail confirms the same thread history.
  private readonly threads = new Map<string, { historyId: string; messages: GmailMail[]; expires: number }>();

  constructor(private readonly db:DatabaseService,private readonly api:GmailApi,private readonly prefs:GlassesPreferencesService) {}

  private async source(userId:string,id:string,withBody=false) {
    const row = await this.db.gmailMessage.findFirst({where:{id,handled:false,mailbox:{userId,revoked:false}},include:{mailbox:true}});
    const prefs = await this.prefs.get(userId);
    if (!row || !eligible(row.labels,prefs)) throw new NotFoundException("Message unavailable");
    const key = JSON.stringify([userId,row.mailboxId,row.thread]);
    const path = "threads/" + encodeURIComponent(row.thread);
    const cached = this.threads.get(key);
    let messages:GmailMail[];
    let historyId:string | undefined;
    try {
      if (cached && cached.expires > Date.now()) {
        historyId = (await this.api.request<{historyId?:string}>(row.mailbox,path,{format:"minimal",fields:"historyId"})).historyId;
      }
      if (cached && historyId === cached.historyId) {
        messages = structuredClone(cached.messages);
      } else {
        this.threads.delete(key);
        const thread = await this.api.request<{historyId?:string;messages:GmailMail[]}>(row.mailbox,path,{format:"full"});
        messages = thread.messages;
        historyId = thread.historyId;
        if (historyId && Buffer.byteLength(JSON.stringify(messages)) <= 256 * 1024) {
          if (this.threads.size >= 64) this.threads.delete(this.threads.keys().next().value!);
          this.threads.set(key,{historyId,messages:structuredClone(messages),expires:Date.now()+300000});
        }
      }
    } catch (err) {
      if (err instanceof GmailRequestError && err.status === 404) {
        await this.discardSummary(row.id,row.summaryTranslations);
        throw new NotFoundException("Message unavailable");
      }
      throw new ServiceUnavailableException("Gmail unavailable");
    }
    const mail = messages.find(m => m.id === row.source && m.threadId === row.thread);
    if (!mail || !eligible(mail.labelIds ?? [],{gmailFilter:"all",gmailLabelIds:[]}) || isAnswered(mail,messages)) {
      await this.discardSummary(row.id,row.summaryTranslations);
      throw new NotFoundException("Message unavailable");
    }
    if (!eligible(mail.labelIds ?? [],prefs)) throw new NotFoundException("Message unavailable");
    if (withBody) await loadTextParts(mail,async attachmentId => {
      const part = await this.api.request<{data:string}>(row.mailbox,"messages/"+encodeURIComponent(mail.id)+"/attachments/"+encodeURIComponent(attachmentId));
      return part.data;
    });
    if (!await this.db.gmailMessage.count({where:{id,handled:false,mailbox:{id:row.mailboxId,userId,revoked:false}}})) throw new NotFoundException("Message unavailable");
    const revision = historyId ?? createHash("sha256").update(JSON.stringify(messages.map(m =>
      [m.id, m.labelIds?.slice().sort(), m.internalDate, recipient(m)]))).digest("hex");
    return {row,messages,mail,to:recipient(mail),revision};
  }

  async read(userId:string,id:string) {
    const {row,mail,to} = await this.source(userId,id,true);
    return {...gmailCard(row),body:bodyText(mail),recipient:to};
  }

  async dismiss(userId:string,id:string) {
    const changed = await this.db.gmailMessage.updateMany({where:{id,mailbox:{userId,revoked:false}},data:{handled:true}});
    if (!changed.count) throw new NotFoundException("Message unavailable");
    return {dismissed:true};
  }

  async summary(userId:string,id:string,language:string):Promise<{summary:string;translations:Partial<BilingualText>}> {
    if (!/^[a-z]{2,3}(?:-[A-Za-z]{2,8})?$/.test(language)) throw new BadRequestException("Invalid interface language");
    const {mail,row} = await this.source(userId,id,true);
    const input = summaryInput(mail), digest=contentDigest(input);
    const cached=savedSummary(row.summaryTranslations,digest);
    if (!cached) await this.discardSummary(id,row.summaryTranslations);
    const hit=cached && summaryFor(cached,language);
    if (cached && hit) return {summary:hit,translations:cached.translations};

    throw new ServiceUnavailableException("Gmail assistant is unavailable in the connector VM");
  }

  private async discardSummary(id:string,previous:Prisma.JsonValue) {
    if (!previous) return;
    await this.db.gmailMessage.updateMany({where:{id,summaryTranslations:{equals:previous}},data:{summaryTranslations:Prisma.DbNull}});
  }

  async options(userId:string,id:string) {
    const {to,revision} = await this.source(userId,id);
    if (!to) throw new ConflictException("No valid reply address");
    const existing = await this.db.gmailDraft.findFirst({where:{messageId:id}});
    if (existing?.state === "ready" && existing.revision === revision && existing.recipient === to) {
      return this.draftView(existing,to);
    }
    throw new ServiceUnavailableException("Gmail assistant is unavailable in the connector VM");
  }

  private draftView(draft:{id:string;options:string[];displayTranslations:unknown},recipient:string) {
    const variants=displayVariants(draft.options,draft.displayTranslations);
    return {draft_id:draft.id,options:draft.options,recipient,...(variants.length > 0 && {display_translations:variants})};
  }

  async reply(userId:string,id:string,draftId:string,text:string) {
    const draft = await this.db.gmailDraft.findFirst({where:{id:draftId,messageId:id,message:{mailbox:{userId,revoked:false}}},
      include:{message:{include:{mailbox:true}}}});
    if (!draft || !draft.options.includes(text) || (draft.selected && draft.selected !== text)) throw new BadRequestException("Unknown reply choice");
    if (draft.state === "sent") return {status:"sent"};
    const box = draft.message.mailbox;
    if (draft.state === "sending") {
      // A timeout may occur after Gmail accepts the email. Only positive evidence resolves an uncertain dispatch.
      const found = await this.api.request<{messages?:{threadId:string}[]}>(box,"messages",{q:"in:sent rfc822msgid:"+draft.id+"@bullshift.invalid"});
      if (!found.messages?.some(m => m.threadId === draft.thread)) return {status:"ambiguous"};
      return this.sent(id,draft.id);
    }
    const {mail,to,revision} = await this.source(userId,id);
    if (draft.revision !== revision || draft.recipient !== to || draft.thread !== mail.threadId) throw new ConflictException("Reply destination changed");
    let raw:string;
    try {raw = wireReply(mail,to,draftId,text);} catch {throw new ConflictException("Missing valid email reply headers");}

    const dispatchToken = await this.api.access(box);
    const claimed = await this.db.$transaction(async tx => {
      // Serialize different drafts for the same source, including concurrent device taps.
      await tx.$queryRaw`SELECT id FROM "GmailMessage" WHERE id=${id}::uuid FOR UPDATE`;
      if (await tx.gmailDraft.count({where:{messageId:id,state:{in:["sent","sending"]}}})) return false;
      return !!(await tx.gmailDraft.updateMany({where:{id:draftId,state:"ready",message:{handled:false,mailbox:{userId,revoked:false}}},
        data:{state:"sending",selected:text}})).count;
    });
    if (!claimed) throw new ConflictException("Reply already in progress");
    // The sending marker is durable before dispatch. A process crash can never automatically repeat the send.
    const startWait = performance.now();
    try {
      return await this.db.$transaction(async tx => {
        gmailDispatchDuration.observe({phase:"pool"},(performance.now()-startWait)/1000);
        const startLock = performance.now();
        const active = await tx.$queryRaw<{id:string}[]>`SELECT id FROM "GmailMailbox" WHERE id=${box.id}::uuid AND NOT revoked FOR SHARE`;
        gmailDispatchDuration.observe({phase:"mailbox_lock"},(performance.now()-startLock)/1000);
        if (!active.length) throw new NotFoundException("Disconnected");
        const end = gmailDispatchDuration.startTimer({phase:"provider"});
        try { await this.api.request(box,"messages/send",{},{threadId:draft.thread,raw},dispatchToken); } finally { end(); }
        await tx.gmailDraft.update({where:{id:draftId},data:{state:"sent"}});
        await tx.gmailMessage.update({where:{id},data:{handled:true}});
        return {status:"sent"};
      },{timeout:20000});
    } catch (err) {
      if (err instanceof GmailRequestError && [400,401,403,404,429].includes(err.status)) {
        await this.db.gmailDraft.updateMany({where:{id:draftId,state:"sending"},data:{state:"ready",selected:null}});
        throw new ServiceUnavailableException("Gmail rejected the reply");
      }
      return {status:"ambiguous"};
    }
  }

  private async sent(id:string,draftId:string) {
    await this.db.$transaction([
      this.db.gmailDraft.update({where:{id:draftId},data:{state:"sent"}}),
      this.db.gmailMessage.update({where:{id},data:{handled:true}})
    ]);
    return {status:"sent"};
  }
}
