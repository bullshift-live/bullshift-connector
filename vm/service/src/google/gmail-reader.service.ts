import { Prisma } from "@prisma/client";
import { type BilingualText } from "../display-translations/bilingual-text";
import { fieldTranslations } from "../display-translations/field-variants";
import { BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { DatabaseService } from "../database/database.service";
import { GlassesPreferencesService } from "../notifications/glasses-preferences.service";
import { GmailApi, GmailRequestError } from "./gmail-api.service";
import { bodyText, currentText, eligible, header, isAnswered, loadTextParts, recipient, type GmailMail } from "./gmail-content";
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

  private async source(userId:string,id:string) {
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
    await loadTextParts(mail,async attachmentId => {
      const part = await this.api.request<{data:string}>(row.mailbox,"messages/"+encodeURIComponent(mail.id)+"/attachments/"+encodeURIComponent(attachmentId));
      return part.data;
    });
    if (!await this.db.gmailMessage.count({where:{id,handled:false,mailbox:{id:row.mailboxId,userId,revoked:false}}})) throw new NotFoundException("Message unavailable");
    return {row,mail};
  }

  async read(userId:string,id:string) {
    const {row,mail} = await this.source(userId,id);
    return {...gmailCard(row),body:bodyText(mail),recipient:recipient(mail)};
  }

  async dismiss(userId:string,id:string) {
    const changed = await this.db.gmailMessage.updateMany({where:{id,mailbox:{userId,revoked:false}},data:{handled:true}});
    if (!changed.count) throw new NotFoundException("Message unavailable");
    return {dismissed:true};
  }

  async summary(userId:string,id:string,language:string):Promise<{summary:string;translations:Partial<BilingualText>}> {
    if (!/^[a-z]{2,3}(?:-[A-Za-z]{2,8})?$/.test(language)) throw new BadRequestException("Invalid interface language");
    const {mail,row} = await this.source(userId,id);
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
}
