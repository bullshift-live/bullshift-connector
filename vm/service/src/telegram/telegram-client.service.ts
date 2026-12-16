import { readDialogPage, recalledDialogs, toDialog, type DialogEntry } from "./telegram-dialogs";
import { TelegramLiveInbox } from "./telegram-live-inbox";
import { replyFailure, telegramCooldown } from "./reply-diagnostics";
import { TelegramLiveConnections, type LiveTransport } from "./telegram-live-connections";
import { TelegramReadQueue } from "./telegram-read-queue";
import { paceTelegramClient } from "./teleproto-pacing";
import { Logger, Optional } from "@nestjs/common";
import { observeStage, type StageOutcome } from "../common/metrics";
import type { ContactPage, DialogPage } from "./telegram-session.store";
import { telegramReadDelay } from "./telegram-read-retry";
import bigInt from "big-integer";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  OnModuleDestroy,
  ServiceUnavailableException,
} from "@nestjs/common";
import { AsyncLocalStorage } from "node:async_hooks";
import { Api, TelegramClient, utils } from "teleproto";
import { Raw } from "teleproto/events/Raw";
import { exportQr } from "./qr-login";
import { StringSession } from "teleproto/sessions";
import { TelegramSessionStore, type TelegramUserInfo } from "./telegram-session.store";

import { invitationVoiceDocument, readContextPage, loadPeer, storePeer, type Peer, type ContextCursor } from "./telegram-context-page";

type ActiveTelegramSession = {
  client: TelegramClient<StringSession>;
  user: TelegramUserInfo;
  entities: Map<string, unknown>;
};

@Injectable()
export class TelegramClientService implements OnModuleDestroy {
  private readonly logger = new Logger(TelegramClientService.name);
  private readonly operations = new AsyncLocalStorage<{
    sessionId: string; useSelector: boolean; live?:LiveTransport; active?: ActiveTelegramSession; token?: string; timer?: NodeJS.Timeout;
  }>();
  private readonly selectors = new Map<string, Map<string, unknown>>();
  private readonly apiId = Number(process.env.TELEGRAM_API_ID ?? 0);
  private readonly apiHash = process.env.TELEGRAM_API_HASH?.trim() ?? "";
  private get configured() {
    return (
      Number.isSafeInteger(this.apiId) &&
      this.apiId > 0 &&
      !!this.apiHash &&
      this.sessionStore.isConfigured()
    );
  }

  constructor(private readonly sessionStore: TelegramSessionStore,
    @Optional() private readonly readQueue: TelegramReadQueue = sessionStore,
    @Optional() private readonly liveConnections?:TelegramLiveConnections,
    @Optional() private readonly inbox?:TelegramLiveInbox) {}

  async status(sessionId?: string) {
    if (!sessionId)
      return { configured: this.configured, authorized: false };
    const stored = await this.sessionStore.getById(sessionId);
    return {
      configured: this.configured,
      connected: Boolean(stored && await this.sessionStore.hasConnection(sessionId)),
      authorized: Boolean(stored),
      ...(stored ? { user: stored.user } : {}),
    };
  }

  async sendCode(phone: string, ownerId?: string, generation?: number): Promise<{ challengeId: string; delivery: string }> {
    this.assertConfigured();
    const normalizedPhone = phone.trim();
    if (!/^\+[1-9]\d{5,14}$/.test(normalizedPhone))
      throw new Error("Enter a phone number in international format, e.g. +79991234567");

    const client = paceTelegramClient(new TelegramClient(new StringSession(""), this.apiId, this.apiHash, {
      connectionRetries: 3,
    }), this.sessionStore.apiQueue);
    try {
      await client.connect();
      const sent = await client.sendCode(
        { apiId: this.apiId, apiHash: this.apiHash },
        normalizedPhone
      );
      const challengeId = await this.sessionStore.startChallenge({
        phone:normalizedPhone, phoneCodeHash:sent.phoneCodeHash, session:client.session.save(),
      }, ownerId, generation);
      return {
        challengeId,
        delivery: sent.isCodeViaApp ? "telegram_app" : sent.emailCodeSent ? "email" : "sms",
      };
    } catch (error) {
      throw new Error(this.errorMessage(error));
    } finally {
      await client.destroy();
    }
  }

  private qrClient(session = "") {
    return paceTelegramClient(new TelegramClient(new StringSession(session), this.apiId, this.apiHash, {
      connectionRetries: 1, requestRetries: 1, autoReconnect: false, floodSleepThreshold: 0, timeout: 10,
    }), this.sessionStore.apiQueue);
  }

  async startQr(ownerId: string, generation: number) {
    this.assertConfigured();
    const client = this.qrClient();
    const deadline = setTimeout(() => { void client.destroy().catch(() => {}); }, 30_000);
    try {
      await client.connect();
      const result = await exportQr(client, this.apiId, this.apiHash);
      if (result.status !== "pending") throw new Error("Expected a fresh QR code");
      const challengeId = await this.sessionStore.startChallenge({
        session: client.session.save(), qrExpiresAt: result.expires_at,
      }, ownerId, generation);
      return {...result, challenge_id: challengeId};
    } finally {
      clearTimeout(deadline);
      await client.destroy();
    }
  }

  async pollQr(id: string, ownerId: string, signal: AbortSignal) {
    const login = await this.sessionStore.claimChallenge(id, ownerId);
    let client: TelegramClient<StringSession> | undefined;
    let deadline: NodeJS.Timeout | undefined;
    let expiry: NodeJS.Timeout | undefined;
    let wake!: () => void;
    const accepted = new Promise<void>(resolve => { wake = resolve; });
    try {
      if (!("qrExpiresAt" in login)) throw new BadRequestException("QR login required");
      if (login.passwordRequired) return {status: "password_required"};
      client = this.qrClient(login.session);
      const transport = client;
      deadline = setTimeout(() => { wake(); void transport.destroy().catch(() => {}); }, 90_000);
      client.addEventHandler(wake, new Raw({types: [Api.UpdateLoginToken]}));
      signal.addEventListener("abort", wake, {once: true});
      if (signal.aborted) throw new BadRequestException();
      await client.connect();
      expiry = setTimeout(wake, Math.min(30_000, Math.max(0, login.qrExpiresAt - Date.now())));
      if (!signal.aborted) await accepted;
      if (signal.aborted) throw new BadRequestException();
      const result = await client.checkAuthorization() ? {status: "authorized"} as const :
        await exportQr(client, this.apiId, this.apiHash, signal);
      if (signal.aborted) throw new BadRequestException();
      const session = client.session.save();
      if (result.status === "authorized") {
        const user = this.toUser(await client.getMe());
        await client.destroy();
        client = undefined;
        await this.sessionStore.create(session, user, ownerId, login.generation, login.claim);
      } else {
        await this.sessionStore.updateQrChallenge(login.claim, {session,
          qrExpiresAt: result.status === "pending" ? result.expires_at : 0}, result.status === "password_required");
      }
      return result;
    } finally {
      clearTimeout(expiry);
      clearTimeout(deadline);
      signal.removeEventListener("abort", wake);
      try { await client?.destroy(); }
      finally { await this.sessionStore.releaseChallenge(login.claim); }
    }
  }

  async verifyCode(
    challengeId: string,
    code: string,
    password?: string,
    ownerId?: string,
  ): Promise<
    | { status: "authorized"; sessionId: string; sessionToken: string; user: TelegramUserInfo }
    | { status: "password_required" }
  > {
    this.assertConfigured();
    const login = await this.sessionStore.claimChallenge(challengeId, ownerId);
    let client: TelegramClient<StringSession> | undefined;
    let timeout: NodeJS.Timeout | undefined;
    let completed = false;
    try {
      if ("qrExpiresAt" in login && !login.passwordRequired) throw new BadRequestException("Scan the QR first");
      if (login.passwordRequired && !password) return { status: "password_required" };
      client = paceTelegramClient(new TelegramClient(new StringSession(login.session), this.apiId, this.apiHash, {
        connectionRetries:1, requestRetries:1, autoReconnect:false, floodSleepThreshold:0,
      }), this.sessionStore.apiQueue);
      // Always stop using the Telegram auth key before another replica can take the lease.
      const transport = client;
      timeout = setTimeout(() => { void transport.destroy().catch(() => {}); },90_000);
      timeout.unref();
      await client.connect();
      // A killed replica might already have signed in with this auth key before saving the local session.
      if (!await client.checkAuthorization()) {
        if (!login.passwordRequired && "phone" in login) {
          if (!/^\d{4,8}$/.test(code.trim())) throw new Error("Invalid Telegram code");
          try {
            const authorized = await client.invoke(new Api.auth.SignIn({
              phoneNumber:login.phone, phoneCodeHash:login.phoneCodeHash, phoneCode:code.trim(),
            }));
            if (authorized instanceof Api.auth.AuthorizationSignUpRequired) throw new Error("No Telegram account on this number");
          } catch (error) {
            if (this.errorCode(error) !== "SESSION_PASSWORD_NEEDED") throw error;
            await this.sessionStore.requireChallengePassword(login.claim);
            login.passwordRequired = true;
          }
        }
        if (login.passwordRequired) {
          if (!password) return { status:"password_required" };
          await client.signInWithPassword({ apiId:this.apiId, apiHash:this.apiHash }, {
            password:async () => password, onError:async () => true,
          });
        }
      }
      const user = this.toUser(await client.getMe());
      const serialized = client.session.save();
      // Close this authorization transport before workers can see the new durable auth key.
      await client.destroy();
      client = undefined;
      clearTimeout(timeout);
      const created = await this.sessionStore.create(serialized, user, ownerId, login.generation, login.claim);
      completed = true;
      return {status:"authorized",sessionId:created.sessionId,sessionToken:created.token,user};
    } finally {
      clearTimeout(timeout);
      try { await client?.destroy(); }
      finally { if (!completed) await this.sessionStore.releaseChallenge(login.claim); }
    }
  }

  async disconnect(sessionId: string): Promise<void> {
    return this.withSession(sessionId, async () => {
      const { client } = await this.authorizedSession(sessionId);
      if (!await client.logOut()) throw new Error("Telegram did not confirm sign-out");
      const revoked = await this.sessionStore.revokeById(sessionId);
      if (!revoked) throw new Error("Telegram signed out, but the local session was not removed");
    });
  }

  async listDialogs(sessionId: string, limit = 100) {
    return this.withSession(sessionId, async () => {
      const active = await this.authorizedSession(sessionId);
      const dialogs = await active.client.getDialogs({ limit: this.clamp(limit, 1, 200) });
      const entries = dialogs.map((dialog) => toDialog(dialog));
      this.rememberEntities(active, entries);
      await this.sessionStore.rememberDialogs(sessionId, dialogs.map((dialog,index) => {
        const {entity: _entity,...view} = entries[index];
        return {...view,peer:storePeer(dialog.inputEntity),offsetId:dialog.dialog.topMessage,offsetDate:dialog.date || 0};
      }));
      return entries.map(({ entity: _entity, ...dialog }) => dialog);
    });
  }

  async accountDialogsPage(userId: string, sessionId: string, cursor: string) {
    if (cursor !== "start" && !/^-?[1-9]\d{0,19}$/.test(cursor)) throw new BadRequestException("Invalid dialog cursor");
    const cached = await this.readQueue.deferredRead<DialogPage>(userId,sessionId,cursor);
    if (cached) return cached.value ?? {status:"queued" as const,dialogs:[],next_cursor:cursor};
    try {
      return await this.listDialogsPage(sessionId,cursor);
    } catch (error) {
      const wait = telegramReadDelay(error);
      if (wait === undefined || !this.configured) throw error;
      if (cursor !== "start" && !(await this.sessionStore.recalledDialogs(sessionId,[cursor])).length)
        throw new BadRequestException("Chat page expired. Reopen the chat list.");
      await this.readQueue.queueDialogRead(userId,sessionId,cursor,wait);
      return { status:"queued" as const,dialogs:[],next_cursor:cursor };
    }
  }

  async accountContacts(userId:string, sessionId:string) {
    const key="contacts";
    const queued={status:"queued" as const,contacts:[]};
    const cached=await this.readQueue.deferredRead<ContactPage>(userId,sessionId,key);
    if (cached) return cached.value ?? queued;
    try { return {contacts:await this.listPersonalContacts(sessionId)}; }
    catch (error) {
      const wait=telegramReadDelay(error);
      if (wait === undefined || !this.configured) throw error;
      await this.readQueue.queueDialogRead(userId,sessionId,key,wait);
      return queued;
    }
  }

  async retryNextDialogPage(deniedUserIds: string[] = []) {
    const job = await this.readQueue.claimDialogRead(deniedUserIds);
    if (!job) return;
    const started = Date.now();
    let outcome: StageOutcome = "error";
    try {
      if (!await this.sessionStore.readSessionActive(job.user_id,job.session_id)) {
        await this.readQueue.finishDialogRead(job);
        outcome = "skipped";
        return;
      }
      const page = job.cursor === "contacts" ? {contacts:await this.listPersonalContacts(job.session_id)} :
        await this.listDialogsPage(job.session_id,job.cursor);
      await this.readQueue.finishDialogRead(job,page);
      outcome = "ok";
    } catch (error) {
      const delay = telegramReadDelay(error,job.attempts);
      await this.readQueue.finishDialogRead(job,undefined,delay);
      outcome = delay === undefined ? "error" : "retry";
    } finally {
      const elapsed_ms = Date.now() - started;
      observeStage("telegram_integration_read",outcome,elapsed_ms);
      this.logger.log({event:"telegram_integration_read",outcome,elapsed_ms,operation_id:job.claim});
    }
  }

  async listDialogsPage(sessionId: string, cursor?: string) {
    return this.withSession(sessionId, async () => {
      const { client } = await this.authorizedSession(sessionId);
      const page = await readDialogPage(this.sessionStore, sessionId, client, cursor);
      return { dialogs: page.dialogs.map(({ peer, offsetId, offsetDate, ...dialog }) => dialog), next_cursor: page.next };
    });
  }

  selectedDialogs(sessionId: string) {
    return this.sessionStore.selectedDialogSummaries(sessionId);
  }

  async updateSelectedDialogs(sessionId: string, ids: string[], expectedIds?: string[], ownerId?: string) {
    const previouslySelected = new Set(await this.sessionStore.getSelectedChatIds(sessionId));
    const seen = await recalledDialogs(this.sessionStore, sessionId, ids);
    const unverified = ids.filter((id) => !previouslySelected.has(id) && !seen.has(id));
    if (unverified.length) {
      // Existing clients select from the original, unpaginated 200-dialog endpoint.
      try {
        await this.listDialogs(sessionId, 200);
      } catch (error) {
        const wait = telegramReadDelay(error);
        if (!ownerId || wait === undefined || !this.configured) throw error;
        await this.readQueue.queueDialogRead(ownerId,sessionId,"start",wait);
        throw new ConflictException("Refreshing available Telegram chats in the background. Reopen the chat list before saving.");
      }
      for (const [id,row] of await recalledDialogs(this.sessionStore, sessionId,unverified)) seen.set(id,row);
      if (unverified.some((id) => !seen.has(id))) throw new BadRequestException("Open the dialog list before selecting this chat.");
    }
    const personal = ownerId ? { ownerId, dialogs: ids.flatMap(id => {
      const dialog = seen.get(id);
      return dialog ? [{ id, title: dialog.title, highId: dialog.offsetId, peer: storePeer(dialog.peer) }] : [];
    }) } : undefined;
    await this.sessionStore.setSelectedChatIds(sessionId, ids, expectedIds, personal);
    return this.selectedDialogs(sessionId);
  }

  private async personalContacts(client: TelegramClient<StringSession>) {
    return (await client.getContacts()).filter((user) =>
      user instanceof Api.User && user.contact && !user.self && !user.deleted && !user.bot);
  }

  async listPersonalContacts(sessionId: string) {
    return this.withSession(sessionId, async () => {
      const { client } = await this.authorizedSession(sessionId);
      return (await this.personalContacts(client)).map(user => ({
        id: user.id.toString(),
        name: [user.firstName, user.lastName].filter(Boolean).join(" ") || user.username || user.id.toString(),
      }));
    });
  }

  get liveTokens() { return this.liveConnections?.ownedTokens ?? []; }

  get contextSyncConfigured() { return this.configured; }

  async readBackgroundPage(cursor: ContextCursor, limit: number, signal: AbortSignal) {
    return this.withSession(cursor.session_id, async () => {
      const { client } = await this.authorizedSession(cursor.session_id);
      if (!await this.sessionStore.isContextGrantActive(cursor.user_id, cursor.session_id, cursor.chat_id, cursor.grant_id)) {
        throw new ForbiddenException("Telegram grant was revoked");
      }
      const stop = () => { void client.destroy().catch(() => undefined); };
      signal.throwIfAborted();
      signal.addEventListener("abort", stop, { once: true });
      try {
        const page=await readContextPage(client,cursor,limit);
        const token=this.operations.getStore()?.live?.token ?? this.operations.getStore()?.token;
        if (this.inbox && token && page.accessHash) {
          await this.inbox.acknowledge(cursor.session_id,token,cursor.chat_id,0,page.messages.flatMap(m=>
            m.outgoing && m.actionReplyToId ? [m.actionReplyToId] : []));
          await this.inbox.reconcileRead(client,cursor.session_id,token,cursor.chat_id,
            loadPeer({kind:"user",id:cursor.chat_id,hash:page.accessHash}));
        }
        return page;
      } finally {
        signal.removeEventListener("abort", stop);
      }
    }, false);
  }

  async sendContextualReply(sessionId:string, ownerId:string, grantId:string, chatId:string, accessHash:string,
    messageId:number, original:string, text:string, randomId:bigint, approve:()=>Promise<void>, voiceDocumentId?:string|null, group?:{peer:Peer;senderId:string|null}) {
    let phase = "acquire_connection";
    return this.withSession(sessionId, async () => {
      phase = "verify_grant";
      if (!(group ? await this.sessionStore.isInvitationGrantActive(sessionId,chatId,grantId)
        : await this.sessionStore.isContextGrantActive(ownerId,sessionId,chatId,grantId)))
        throw new ForbiddenException("Telegram chat access changed");
      const {client}=await this.authorizedSession(sessionId, 15_000);
      const peer=group ? loadPeer(group.peer) : new Api.InputPeerUser({userId:bigInt(chatId),accessHash:bigInt(accessHash)});
      if (utils.getPeerId(peer)!==chatId) throw new ConflictException("Telegram dialog changed");
      // Telegram's by-ID lookup can return a different dialog's message for a user peer.
      phase = "read_original";
      const [row]=await client.getMessages(peer,{ids:[messageId]});
      if (!(row instanceof Api.Message) || row.id!==messageId || row.out || row.fwdFrom || row.viaBotId ||
        ("viaBusinessBotId" in row && row.viaBusinessBotId) || utils.getPeerId(row.peerId)!==chatId ||
        (group ? row.post || row.noforwards || row.ttlPeriod || (row.senderId?.toString() ?? null)!==group.senderId
          : row.fromId && utils.getPeerId(row.fromId)!==chatId) ||
        (voiceDocumentId ? Boolean(row.message) || invitationVoiceDocument(row)?.id !== voiceDocumentId
          : row.message?.replaceAll("\u0000","").trim()!==original))
        throw new ConflictException("Incoming Telegram message changed or was deleted");
      phase = "approve";
      await approve();
      phase = "send_rpc";
      // RANDOM_ID_DUPLICATE can mean Telegram is still processing the original request.
      // Mark delivery confirmed only after the RPC succeeds.
      await client.invoke(new Api.messages.SendMessage({peer, replyTo:new Api.InputReplyToMessage({replyToMsgId:messageId}),
        message:text,randomId:bigInt(randomId.toString())}));
    },false,true).catch(error=>{
      const details=replyFailure(error);
      this.logger.warn({event:"telegram_reply_dispatch_failed",grant_id:grantId,message_id:messageId,phase,...details});
      if (details.retry_after_seconds && phase !== "send_rpc") throw telegramCooldown(details.retry_after_seconds);
      throw error;
    });
  }

  private async withSession<T>(sessionId: string, task: () => Promise<T>, useSelector = true, waitForReply = false): Promise<T> {
    if (this.operations.getStore()?.sessionId === sessionId) return task();
    const shared=this.liveConnections?.run(sessionId,live=>this.operations.run({sessionId,useSelector,live},task),waitForReply);
    if (shared) return shared;
    return this.operations.run({ sessionId, useSelector }, async () => {
      const scope = this.operations.getStore()!;
      let floodSeconds = 0;
      try {
        return await task();
      } catch (error) {
        const seconds = Number((error as {seconds?: number})?.seconds);
        if (Number.isSafeInteger(seconds) && seconds > 0) floodSeconds = seconds;
        const invalid = ["AUTH_KEY_UNREGISTERED", "AUTH_KEY_INVALID", "AUTH_KEY_DUPLICATED", "SESSION_REVOKED", "SESSION_EXPIRED"];
        if (scope.token && invalid.includes(this.errorCode(error) ?? "")) await this.sessionStore.revokeById(sessionId);
        throw error;
      } finally {
        clearTimeout(scope.timer);
        try {
          if (scope.active) await scope.active.client.destroy();
        } finally {
          if (scope.token) await this.sessionStore.releaseConnection(sessionId, scope.token, floodSeconds);
        }
      }
    });
  }

  private async authorizedSession(sessionId: string, replyWaitMs?: number): Promise<ActiveTelegramSession> {
    this.assertConfigured();
    const scope = this.operations.getStore();
    if (!scope || scope.sessionId !== sessionId) throw new Error("Telegram connection scope missing");
    if (scope.active) return scope.active;
    if (scope.live) {
      scope.active={...scope.live,entities:scope.useSelector ? this.selectorFor(sessionId) : new Map()};
      return scope.active;
    }
    const stored = await this.sessionStore.getById(sessionId);
    if (!stored) throw new ServiceUnavailableException("Telegram session expired or revoked");
    scope.token = await this.sessionStore.claimConnection(sessionId, replyWaitMs);
    const client = paceTelegramClient(new TelegramClient(new StringSession(stored.telegramSession), this.apiId, this.apiHash, {
      connectionRetries: 1, requestRetries: 1, autoReconnect: false, floodSleepThreshold: 0, catchUp: false,
    }), this.sessionStore.apiQueue);
    scope.active = { client, user: stored.user, entities: new Map() };
    // Close the main MTProto socket before its database lease can be reassigned after a stalled request.
    scope.timer = setTimeout(() => { void client.destroy().catch(() => undefined); }, 90_000);
    scope.timer.unref();
    await client.connect();
    if (scope.useSelector) scope.active.entities=this.selectorFor(sessionId);
    return scope.active;
  }

  private selectorFor(sessionId:string) {
    let selector = this.selectors.get(sessionId);
    if (!selector) selector = new Map();
    this.selectors.delete(sessionId);
    this.selectors.set(sessionId, selector);
    if (this.selectors.size > 64) this.selectors.delete(this.selectors.keys().next().value!);
    return selector;
  }

  private rememberEntities(active: ActiveTelegramSession, entries: DialogEntry[]) {
    for (const { id, entity } of entries) {
      if (entity instanceof Api.User || entity instanceof Api.Chat || entity instanceof Api.Channel) {
        try { active.entities.set(id, utils.getInputPeer(entity)); } catch { /* Telegram can omit access hashes. */ }
      }
    }
    while (active.entities.size > 2000) active.entities.delete(active.entities.keys().next().value!);
  }

  private toUser(user: Api.TypeUser): TelegramUserInfo {
    const item = user as Api.User;
    return {
      id: item.id.toString(),
      ...(item.username ? { username: item.username } : {}),
      ...(item.firstName ? { firstName: item.firstName } : {}),
    };
  }

  private assertConfigured() {
    if (!this.configured)
      throw new ServiceUnavailableException(
        "Set TELEGRAM_API_ID, TELEGRAM_API_HASH and TELEGRAM_SESSION_ENCRYPTION_KEY in .env"
      );
  }

  private clamp(value: number, min: number, max: number) {
    return Math.max(min, Math.min(max, Math.floor(Number.isFinite(value) ? value : min)));
  }

  private errorCode(error: unknown) {
    const value = error as { errorMessage?: string; message?: string } | null;
    return value?.errorMessage || value?.message?.replace(/\s.*/, "");
  }

  private errorMessage(error: unknown) {
    return error instanceof Error ? error.message : "Unknown Telegram error";
  }

  async onModuleDestroy() {
    this.selectors.clear();
  }
}
