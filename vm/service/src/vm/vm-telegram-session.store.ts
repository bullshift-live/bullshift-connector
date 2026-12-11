import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { TelegramSessionStore } from "../telegram/telegram-session.store";

@Injectable()
export class VmTelegramSessionStore extends TelegramSessionStore {
  protected override async enrollSelectedDialogs(tx: Prisma.TransactionClient, owner: string, session: string) {
    // The parent transaction holds the account and session locks. Use only peer
    // metadata cached from Telegram and grants accepted by the selection check.
    await tx.$executeRaw`WITH missing AS MATERIALIZED (
      SELECT gen_random_uuid() AS person_id,c.chat_id,left(c.title,120) AS title
      FROM telegram_personal_invitation_cursors c
      JOIN telegram_selected_chats sc USING(session_id,chat_id)
      JOIN telegram_sessions s ON s.id=c.session_id AND s.app_owner_id=${owner}::uuid
      WHERE c.session_id=${session}::uuid AND c.peer->>'kind'='user' AND c.peer->>'id'=c.chat_id
        AND s.telegram_user->>'id'<>c.chat_id AND NOT EXISTS (SELECT FROM people_identities i
          WHERE i.user_id=${owner}::uuid AND i.provider='telegram' AND i.external_id=c.chat_id)
    ), contacts AS (
      INSERT INTO people(id,user_id,name) SELECT person_id,${owner}::uuid,title FROM missing RETURNING id
    ) INSERT INTO people_identities(user_id,provider,external_id,person_id)
      SELECT ${owner}::uuid,'telegram',m.chat_id,c.id FROM contacts c JOIN missing m ON m.person_id=c.id`;
  }
}
