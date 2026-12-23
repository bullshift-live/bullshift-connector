import { Global, Module } from "@nestjs/common";
import { AuthGuard } from "../auth/auth.guard";
import { AuthService } from "../auth/auth.service";
import { RateLimitService } from "../common/rate-limit.service";
import { AppConfigModule } from "../config/app-config.module";
import { DatabaseModule } from "../database/database.module";
import { GoogleModule } from "../google/google.module";
import { KnowledgeImportModule } from "../knowledge/knowledge-import.module";
import { KnowledgeModule } from "../knowledge/knowledge.module";
import { McpModule } from "../mcp/mcp.module";
import { NotionModule } from "../notion/notion.module";
import { GlassesPreferencesModule } from "../notifications/glasses-preferences.module";
import { AccountTelegramController } from "../telegram/account-telegram.controller";
import { TelegramClientService } from "../telegram/telegram-client.service";
import { TelegramContextWorker } from "../telegram/telegram-context-worker";
import { TelegramLiveConnections } from "../telegram/telegram-live-connections";
import { TelegramLiveInbox } from "../telegram/telegram-live-inbox";
import { TelegramReadWorker } from "../telegram/telegram-read.worker";
import { TelegramReplyController } from "../telegram/telegram-reply.controller";
import { TelegramReplyService } from "../telegram/telegram-reply.service";
import { TelegramSessionStore } from "../telegram/telegram-session.store";
import { VmDriveController } from "./vm-drive.controller";
import { VmHintsModule } from "./vm-hints.module";
import { VmMemoryController } from "./vm-memory.controller";
import { VmTelegramSessionStore } from "./vm-telegram-session.store";
import { VmSessionController } from "./vm-session.controller";

@Global()
@Module({
  imports: [DatabaseModule],
  controllers: [VmSessionController],
  providers: [AuthService, AuthGuard, RateLimitService],
  exports: [AuthService, AuthGuard, RateLimitService],
})
class VmAuthModule {}

@Module({
  imports: [AppConfigModule, VmHintsModule, VmAuthModule, GlassesPreferencesModule, GoogleModule, KnowledgeModule, KnowledgeImportModule,
    McpModule, NotionModule],
  controllers: [AccountTelegramController, TelegramReplyController, VmDriveController, VmMemoryController],
  providers: [TelegramReplyService, { provide: TelegramSessionStore, useClass: VmTelegramSessionStore }, TelegramLiveInbox, TelegramLiveConnections,
    TelegramReadWorker, TelegramContextWorker, {
      provide: TelegramClientService,
      inject: [TelegramSessionStore, TelegramLiveConnections, TelegramLiveInbox],
      useFactory: (store: TelegramSessionStore, connections: TelegramLiveConnections, inbox: TelegramLiveInbox) =>
        new TelegramClientService(store, store, connections, inbox),
    }],
})
export class VmModule {}
