import { Counter, Gauge, Histogram } from "prom-client";
import { defer, finalize, tap, timer } from "rxjs";
import { backendRegistry } from "../common/metrics";

type Provider = "gmail" | "telegram";
const options = {labelNames: ["provider"] as const, registers: [backendRegistry]};
const active = new Gauge({...options, name:"glasses_notification_streams", help:"Currently subscribed notification streams"});
const ticks = new Counter({...options, name:"glasses_notification_ticks_total", help:"Scheduled notification poll ticks"});
const reads = new Histogram({...options, name:"glasses_notification_snapshot_seconds", help:"Elapsed shared snapshot reads",
  buckets:[0.005,0.025,0.1,0.5,2,5,15]});

const alertAge = new Histogram({...options, name:"glasses_notification_alert_age_seconds", help:"Message age when a live alert is emitted",
  buckets:[0.5,1,2,5,15,60,300]});

export function observeLiveAlert(provider: Provider, sentAt: number) {
  alertAge.observe({provider}, Math.max(0, Date.now() - sentAt) / 1000);
}

export function notificationTicks(provider: Provider) {
  return defer(() => {
    active.inc({provider});
    return timer(0,2000).pipe(tap(() => ticks.inc({provider})), finalize(() => active.dec({provider})));
  });
}

export async function snapshotRead<T>(provider: Provider, read: () => Promise<T>) {
  const end = reads.startTimer({provider});
  try { return await read(); } finally { end(); }
}
