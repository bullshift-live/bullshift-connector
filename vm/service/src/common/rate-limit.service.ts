import { createHash } from "node:crypto";
import { DatabaseService } from "../database/database.service";
import { HttpException, Injectable } from "@nestjs/common";

type BudgetOptions = { reportRetryAfter?: boolean; cost?: number };
type Bucket = { count: number; until: number; windowMs: number };

@Injectable()
export class RateLimitService {
  private readonly buckets = new Map<string, Bucket>();
  // Within a fixed-duration window insertion order is also expiration order.
  private readonly windows = new Map<number, Map<string, Bucket>>();

  private nextCleanup = 0;

  constructor(private readonly db?: DatabaseService) {}

  async checkShared(key: string, limit: number, windowMs: number, options: BudgetOptions = {}) {
    // Shed repeated attempts before acquiring a database connection.
    const cost = options.cost ?? 1;
    this.check(key, limit, windowMs, options);
    if (!this.db) throw new Error("Shared request budgets require a database");
    if (Date.now() >= this.nextCleanup) {
      this.nextCleanup = Date.now() + 10_000;
      await this.db.$executeRaw`DELETE FROM request_budgets WHERE key_hash IN
        (SELECT key_hash FROM request_budgets WHERE expires_at <= now() ORDER BY expires_at LIMIT 1000 FOR UPDATE SKIP LOCKED)`;
    }
    const hash = createHash("sha256").update(key).digest("hex");
    const rows = await this.db.$queryRaw<{ used: number }[]>`
      INSERT INTO request_budgets(key_hash, used, expires_at)
      VALUES (${hash}, ${cost}, now() + ${windowMs} * interval '1 millisecond')
      ON CONFLICT (key_hash) DO UPDATE SET
        used = CASE WHEN request_budgets.expires_at <= now() THEN excluded.used ELSE request_budgets.used + excluded.used END,
        expires_at = CASE WHEN request_budgets.expires_at <= now() THEN excluded.expires_at ELSE request_budgets.expires_at END
      WHERE request_budgets.expires_at <= now() OR request_budgets.used + excluded.used <= ${limit}
      RETURNING used`;
    if (!rows.length) {
      if (!options.reportRetryAfter) throw new HttpException("Too many requests. Try again later.", 429);
      const [bucket] = await this.db.$queryRaw<{ seconds: number }[]>`
        SELECT CASE WHEN used + ${cost} <= ${limit} THEN 1 ELSE
          GREATEST(1, ceil(extract(epoch FROM expires_at - clock_timestamp()))::int) END AS seconds
        FROM request_budgets WHERE key_hash = ${hash}`;
      throw this.exceeded(bucket?.seconds ?? 1);
    }
  }

  check(key: string, limit: number, windowMs: number, options: BudgetOptions = {}) {
    const now = Date.now();
    const cost = options.cost ?? 1;
    let bucket = this.buckets.get(key);
    if (!bucket || bucket.until <= now) {
      if (bucket) this.remove(key, bucket);
      // Reclaim one expired entry per configured window on admission. Hot keys
      // (including audio frames) never traverse other users' buckets.
      for (const group of this.windows.values()) {
        const first = group.entries().next().value;
        if (first && first[1].until <= now) this.remove(first[0], first[1]);
      }
      if (this.buckets.size >= 10000) {
        if (!options.reportRetryAfter) throw new HttpException("Too many requests", 429);
        const firstExpiry = Math.min(...Array.from(this.windows.values(), group => group.values().next().value!.until));
        throw this.exceeded(Math.max(1, Math.ceil((firstExpiry - now) / 1000)));
      }
      const group = this.windows.get(windowMs) ?? new Map<string, Bucket>();
      bucket = { count: 0, until: now + windowMs, windowMs };
      group.set(key, bucket);
      this.windows.set(windowMs, group);
      this.buckets.set(key, bucket);
    }
    if (bucket.count + cost > limit) {
      if (options.reportRetryAfter) throw this.exceeded(Math.max(1, Math.ceil((bucket.until - now) / 1000)));
      throw new HttpException("Too many requests. Try again later.", 429);
    }
    bucket.count += cost;
  }

  private exceeded(seconds: number) {
    return new HttpException({ message: "Too many requests. Try again later.", retry_after_seconds: seconds }, 429);
  }

  private remove(key: string, bucket: Bucket) {
    const group = this.windows.get(bucket.windowMs)!;
    group.delete(key);
    if (!group.size) this.windows.delete(bucket.windowMs);
    this.buckets.delete(key);
  }
}
