import { Counter, Histogram, Registry } from "prom-client";

export type Stage = "account_preference_defaults" | "telegram_api_admission" | "telegram_credential_read" | "telegram_integration_read";
export type StageOutcome = "cancelled" | "ok" | "retry" | "skipped" | "error" | "timeout";

export const backendRegistry = new Registry();
const attempts = new Counter({
  name: "voice_backend_stage_attempts_total",
  help: "Completed backend stage attempts by outcome",
  labelNames: ["stage", "outcome"] as const,
  registers: [backendRegistry],
});
const duration = new Histogram({
  name: "voice_backend_stage_duration_seconds",
  help: "Elapsed time per backend stage attempt",
  labelNames: ["stage"] as const,
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600],
  registers: [backendRegistry],
});

export function observeStage(stage: Stage, outcome: StageOutcome, elapsedMs?: number) {
  attempts.inc({stage, outcome});
  if (elapsedMs !== undefined && Number.isFinite(elapsedMs)) duration.observe({stage}, Math.max(0, elapsedMs) / 1000);
}

export const gmailDispatchDuration = new Histogram({
  name: "gmail_dispatch_wait_seconds", help: "Elapsed time during Gmail dispatch by phase",
  labelNames: ["phase"] as const, registers: [backendRegistry], buckets: [0.005,0.025,0.1,0.5,2,5,15,20],
});
