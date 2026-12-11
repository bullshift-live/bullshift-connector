import { setTimeout as delay } from "node:timers/promises";
import { PostgresTelegramApiAdmission, type TelegramApiAdmission } from "./telegram-api-admission";
import { Logger } from "@nestjs/common";
import { observeStage } from "../common/metrics";
import { operationLogFields } from "../common/operation-context";
import type { DatabaseService } from "../database/database.service";

const queues = new WeakMap<DatabaseService, TelegramApiQueue>();
const logger = new Logger("TelegramApiQueue");

export class TelegramApiQueue {
  private tail = Promise.resolve();
  private waiting = 0;

  constructor(private readonly admission: TelegramApiAdmission) {}

  // Serialize admission only. Slow network responses can finish independently.
  run<T>(send: () => T | Promise<T>, cancelled?: () => boolean): Promise<T> {
    const start = performance.now();
    const depth = ++this.waiting;
    const admitted = this.tail.then(async () => {
      try {
        while (!cancelled?.()) {
          const waitMs = await this.admission.tryAcquire();
          if (waitMs === 0) return !cancelled?.();
          await delay(waitMs);
        }
        return false;
      } finally {
        this.waiting--;
      }
    });
    const result = admitted.then(active => {
      const elapsed_ms = Math.round(performance.now() - start);
      const outcome = active ? "ok" : "skipped";
      observeStage("telegram_api_admission",outcome,elapsed_ms);
      if (depth > 1) logger.debug({event:"telegram_api_admission",outcome,elapsed_ms,queue_depth:depth,...operationLogFields()});
      if (!active) throw new Error("Telegram request cancelled before dispatch");
      return send();
    }, error => {
      const elapsed_ms = Math.round(performance.now() - start);
      observeStage("telegram_api_admission","error",elapsed_ms);
      logger.warn({event:"telegram_api_admission",outcome:"error",elapsed_ms,queue_depth:depth,...operationLogFields()});
      throw error;
    });
    this.tail = admitted.then(() => {}, () => {});
    return result;
  }
}

export function telegramApiQueue(db: DatabaseService) {
  let queue = queues.get(db);
  if (!queue) { queue = new TelegramApiQueue(new PostgresTelegramApiAdmission(db)); queues.set(db,queue); }
  return queue;
}
