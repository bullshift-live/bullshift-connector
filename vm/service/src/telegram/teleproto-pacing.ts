// Initialize teleproto's TL registry before loading its network submodule.
import "teleproto";
import { Session as TransportSession } from "teleproto/network";
import type { TelegramClient } from "teleproto";
import type { TelegramApiQueue } from "./telegram-api-queue";

const clients = new WeakMap<TelegramClient, TelegramApiQueue>();
let transportInstalled = false;

// teleproto submits RPC retries and media parts directly to its transport session.
// High-level invoke() alone misses those requests. Control packets (ACK, ping)
// use the SDK's separate service queue. Only application-owned clients are paced.
export function paceTelegramClient<T extends TelegramClient>(client: T, queue: TelegramApiQueue): T {
  if (!transportInstalled) {
    const submit = TransportSession.prototype.addStateToQueue;
    TransportSession.prototype.addStateToQueue = function(state) {
      const owner = clients.get(this["opts"].client);
      if (!owner) return submit.call(this,state);
      void owner.run(() => submit.call(this,state), () => state.cancelled || this.userDisconnected)
        .catch(error => { if (!state.cancelled) state.reject(error); });
    };
    transportInstalled = true;
  }
  clients.set(client,queue);
  return client;
}
