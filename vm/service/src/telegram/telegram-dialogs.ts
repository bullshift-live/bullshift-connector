import { BadRequestException } from "@nestjs/common";
import type { Api, TelegramClient } from "teleproto";
import type { StringSession } from "teleproto/sessions";
import { loadPeer, storePeer } from "./telegram-context-page";
import type { TelegramSessionStore } from "./telegram-session.store";

type DialogStore = Pick<TelegramSessionStore, "rememberDialogs" | "recalledDialogs">;

export type DialogEntry = {
  id: string;
  title: string;
  username?: string;
  type: "user" | "group" | "channel" | "chat";
  entity: unknown;
};

export const DIALOG_PAGE_SIZE = 50;

export async function recalledDialogs(store: DialogStore, sessionId: string, ids: string[]) {
  const previews = await store.recalledDialogs(sessionId, ids);
  return new Map(previews.map(row => [row.id,{...row,peer:loadPeer(row.peer)}]));
}

export async function readDialogPage(store: DialogStore, sessionId: string, client: TelegramClient<StringSession>, cursor?: string) {
  const after = cursor && cursor !== "start" ? (await recalledDialogs(store, sessionId,[cursor])).get(cursor) : undefined;
  if (cursor && cursor !== "start" && !after) throw new BadRequestException("Chat page expired. Reopen the chat list.");
  const dialogs = await client.getDialogs({ limit: DIALOG_PAGE_SIZE + 1,
    ...(after && { ignorePinned: true, offsetId: after.offsetId, offsetPeer: after.peer,
      ...(after.offsetDate > 0 && { offsetDate: after.offsetDate }) }),
  });
  const rows = dialogs.slice(0, DIALOG_PAGE_SIZE).map((dialog) => {
    const { entity: _entity, ...view } = toDialog(dialog);
    const row = { ...view, peer: dialog.inputEntity, offsetId: dialog.dialog.topMessage, offsetDate: dialog.date || 0 };
    return row;
  });
  await store.rememberDialogs(sessionId,rows.map(row => ({...row,peer:storePeer(row.peer)})));
  const last = rows.at(-1)?.id;
  const next = dialogs.length > DIALOG_PAGE_SIZE && last !== cursor ? last ?? null : null;
  return { dialogs: rows, next };
}

export function toDialog(dialog: { id?: { toString(): string }; title?: string; name?: string; entity?: unknown; isUser?: boolean; isGroup?: boolean; isChannel?: boolean }): DialogEntry {
  const entity = dialog.entity as { username?: string } | undefined;
  const id = dialog.id?.toString() || "";
  return {
    id,
    title: dialog.title || dialog.name || id,
    ...(entity?.username ? { username: entity.username } : {}),
    type: dialog.isUser ? "user" : dialog.isChannel ? "channel" : dialog.isGroup ? "group" : "chat",
    entity,
  };
}

export function toEntityEntry(entity: Api.TypeUser | Api.TypeChat): DialogEntry {
  const item = entity as unknown as {
    id?: { toString(): string } | number;
    username?: string;
    firstName?: string;
    lastName?: string;
    title?: string;
    className?: string;
  };
  const id = item.id?.toString() || "";
  const title = item.title || [item.firstName, item.lastName].filter(Boolean).join(" ") || item.username || id;
  return {
    id,
    title,
    ...(item.username ? { username: item.username } : {}),
    type: item.username && !item.title ? "user" : item.className?.includes("Channel") ? "channel" : "group",
    entity,
  };
}
