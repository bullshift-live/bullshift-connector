import { BadRequestException, ConflictException, Injectable, Logger, UnauthorizedException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { DatabaseService } from "../database/database.service";
import { stringField } from "../common/validation";
import { observeStage } from "../common/metrics";
import { operationLogFields } from "../common/operation-context";
import { DEFAULT_HINT_COOLDOWN_SECONDS, isHintCooldownSeconds } from "../meetings/hint-cooldown";
import { isHintFrequency } from "../meetings/hint-frequency";
import type { Preferences, Principal, VerifiedIdentity } from "./auth.types";

type UserRow = { id: string; email: string | null; name: string; preferences: Prisma.JsonValue };
const defaultPreferences: Preferences = {
  language: "ru", hint_frequency: "rare", hint_cooldown_seconds: DEFAULT_HINT_COOLDOWN_SECONDS,
  hint_types: ["fact_check", "question", "goal", "tactic", "progress"], retain_transcript: true,
};

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  private completePreferences(value: Prisma.JsonValue): Preferences {
    const raw = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    const language = raw.language;
    const frequency = raw.hint_frequency;
    const cooldown = raw.hint_cooldown_seconds;
    const hints = raw.hint_types;
    const validHints = Array.isArray(hints) && hints.every((hint): hint is string =>
      typeof hint === "string" && defaultPreferences.hint_types.includes(hint));
    const validFrequency = isHintFrequency(frequency);
    const validLanguage = language === "ru" || language === "en";
    if (!validLanguage || !validFrequency || !isHintCooldownSeconds(cooldown) || !validHints || typeof raw.retain_transcript !== "boolean") {
      observeStage("account_preference_defaults", "ok");
      this.logger.debug({event:"account_preference_defaults", outcome:"ok", ...operationLogFields()});
    }
    return {
      ...raw,
      language: validLanguage ? language : defaultPreferences.language,
      hint_frequency: validFrequency ? frequency : defaultPreferences.hint_frequency,
      hint_cooldown_seconds: isHintCooldownSeconds(cooldown) ? cooldown : DEFAULT_HINT_COOLDOWN_SECONDS,
      hint_types: validHints ? hints : [...defaultPreferences.hint_types],
      retain_transcript: typeof raw.retain_transcript === "boolean" ? raw.retain_transcript : defaultPreferences.retain_transcript,
    };
  }

  constructor(private readonly database: DatabaseService) {}

  async authenticateIdentity(identity: VerifiedIdentity, linkUserId?: string) {
    const userId = await this.bindIdentity(identity, linkUserId);
    return this.issueSessionForUser(userId);
  }

  async linkIdentity(userId: string, identity: VerifiedIdentity) {
    await this.bindIdentity(identity, userId);
    return this.me(userId);
  }

  async linkIdentityInTransaction(tx: Prisma.TransactionClient, userId: string, identity: VerifiedIdentity) {
    await this.bindIdentity(identity, userId, tx);
  }

  private async bindIdentity(identity: VerifiedIdentity, linkUserId?: string, tx?: Prisma.TransactionClient): Promise<string> {
    if (!["telegram", "google"].includes(identity.provider)) throw new BadRequestException("Unknown provider");
    const provider = identity.provider;
    const subject = stringField(identity.subject, "subject", 256);
    const name = stringField(identity.name, "name", 120);
    const bind = async (tx: Prisma.TransactionClient) => {
      const match = await tx.authIdentity.findUnique({ where: { provider_subject: { provider, subject } } });
      if (match && linkUserId && match.userId !== linkUserId)
        throw new ConflictException("This provider account is already linked to another user");
      if (match) return match.userId;

      const userId = linkUserId || randomUUID();
      if (linkUserId) {
        if (!await tx.appUser.findUnique({ where: { id: linkUserId }, select: { id: true } }))
          throw new UnauthorizedException("Account not found");
        if (await tx.authIdentity.findUnique({ where: { userId_provider: { userId: linkUserId, provider } } }))
          throw new ConflictException("Another account of this provider is already linked to the user");
      } else {
        const preferences = { ...defaultPreferences, ...(identity.language ? { language: identity.language } : {}) };
        await tx.appUser.create({ data: { id: userId, email: identity.email || null, name, preferences } });
      }
      await tx.authIdentity.create({ data: { provider, subject, userId, email: identity.email || null, name } });
      if (identity.email) {
        const existing = await tx.appUser.findUnique({ where: { id: userId }, select: { email: true } });
        if (existing && existing.email === null) await tx.appUser.update({ where: { id: userId }, data: { email: identity.email } });
      }
      return userId;
    };
    if (tx) return bind(tx);
    try {
      return await this.database.$transaction(bind);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const winner = await this.database.authIdentity.findUnique({ where: { provider_subject: { provider, subject } } });
        if (winner && (!linkUserId || winner.userId === linkUserId)) return winner.userId;
        throw new ConflictException("Provider account is already linked to a user");
      }
      throw error;
    }
  }

  async resolve(authorization: unknown): Promise<Principal> {
    if (typeof authorization !== "string") throw new UnauthorizedException("Account bearer token required");
    const match = /^Bearer (usr_[A-Za-z0-9_-]{43})$/.exec(authorization);
    if (!match) throw new UnauthorizedException("Invalid bearer token");
    const tokenHash = createHash("sha256").update(match[1]).digest("hex");
    const session = await this.database.appSession.findFirst({ where: { tokenHash, expiresAt: { gt: new Date() } }, select: { id: true, userId: true } });
    if (!session) throw new UnauthorizedException("Session expired or revoked");
    return { userId: session.userId, sessionId: session.id, kind: "user" };
  }

  async me(userId: string) {
    const user = await this.database.appUser.findUnique({ where: { id: userId }, include: { identities: { orderBy: { provider: "asc" } } } });
    if (!user) throw new UnauthorizedException();
    return { ...this.publicUser(user), identities: user.identities.map(({ provider, subject, email }) => ({ provider, subject, email })) };
  }

  async issueSessionForUser(userId: string) {
    const token = `usr_${randomBytes(32).toString("base64url")}`;
    const session = await this.database.appSession.create({ data: { id: randomUUID(), userId, tokenHash: createHash("sha256").update(token).digest("hex") } });
    return { access_token: token, token_type: "Bearer", expires_at: session.expiresAt, user: await this.me(userId) };
  }

  private publicUser(user: UserRow) {
    return { id: user.id, email: user.email, name: user.name, preferences: this.completePreferences(user.preferences) };
  }
}
