import { GmailKnowledgeWorker } from "./gmail-knowledge.worker";
import { GmailController, GmailLabelsController } from "./gmail.controller";
import { GmailApi } from "./gmail-api.service";
import { GmailSync } from "./gmail-sync.service";
import { GmailReader } from "./gmail-reader.service";
import { CalendarLiveWorker } from "./calendar-live.worker";
import { Module } from "@nestjs/common";
import { GoogleCalendarPublishController } from "./google-calendar-publish.controller";
import { GoogleCalendarPublishService } from "./google-calendar-publish.service";
import { GoogleCalendarService } from "./google-calendar.service";
import { GoogleController } from "./google.controller";
import { GoogleOAuthService } from "./google-oauth.service";
import { GoogleProviderService } from "./google-provider.service";

@Module({
  controllers: [GmailController, GmailLabelsController, GoogleController, GoogleCalendarPublishController],
  providers: [GmailKnowledgeWorker, GmailApi, GmailSync, GmailReader, CalendarLiveWorker, GoogleOAuthService, GoogleProviderService, GoogleCalendarService, GoogleCalendarPublishService],
  exports: [GoogleProviderService, GoogleOAuthService, GoogleCalendarService],
})
export class GoogleModule {}
