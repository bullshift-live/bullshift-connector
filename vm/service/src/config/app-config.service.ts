import { corsPolicy } from "./cors-policy";
import { Injectable } from "@nestjs/common";

function positiveInt(name: string, fallback: number, maximum = Number.MAX_SAFE_INTEGER, minimum = 1): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1)
    throw new Error(`${name} must be a positive integer`);
  if (value > maximum) throw new Error(`${name} must be at most ${maximum}`);
  if (value < minimum) throw new Error(`${name} must be at least ${minimum}`);
  return value;
}

@Injectable()
export class AppConfigService {
  readonly corsOrigins = corsPolicy(process.env).browserOrigins;
  readonly telegramInvitationMode = "rules";
  readonly telegramContextPollMs = positiveInt("TELEGRAM_CONTEXT_POLL_MS", 5000, 600000, 100);
  readonly telegramContextHeadMs = positiveInt("TELEGRAM_CONTEXT_HEAD_MS", 10000, 86400000, 1000);
  readonly telegramContextRefreshMs = positiveInt("TELEGRAM_CONTEXT_REFRESH_MS", 300000, 86400000, 1000);
  readonly telegramContextPageSize = positiveInt("TELEGRAM_CONTEXT_PAGE_SIZE", 100, 100);
  readonly telegramContextLeaseMs = positiveInt("TELEGRAM_CONTEXT_LEASE_MS", 120000, 900000, 1000);
  readonly telegramContextConcurrency = positiveInt("TELEGRAM_CONTEXT_CONCURRENCY", 2, 100);
}
