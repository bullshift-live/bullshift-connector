import { CanActivate, ExecutionContext, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { timingSafeEqual } from "node:crypto";

// Nest resolves the HTTP method and path to a handler before this check. New cloud
// routes must be explicitly selected before the guest bridge can invoke them.
const guestHandlers: Record<string, readonly string[]> = {
  ReadinessController: ["ready"],
  VmSessionController: ["session"],
  VmHintsController: ["list", "search", "context", "memory", "save", "history"],
  VmMemoryController: ["list", "history", "save"],
  VmDriveController: ["status", "connect", "disconnect", "importFile"],
  GoogleController: ["link", "startMailbox", "gmailStatus", "updateMailboxKnowledge", "disconnectMailbox",
    "calendar", "calendarWrite", "callback", "result", "status", "live", "events", "selectCalendarEvent", "disconnect"],
  GoogleCalendarPublishController: ["publish"],
  GmailLabelsController: ["labels"],
  GmailController: ["list", "read", "dismiss", "summary"],
  AccountTelegramController: ["status", "send", "startQr", "pollQr", "cancelQr", "verify", "dialogs", "selected", "save", "disconnect"],
  TelegramReplyController: ["list", "draft", "status", "send"],
  NotionController: ["status", "start", "callback", "complete", "disconnect"],
  McpController: ["create", "list", "get", "remove", "callback"],
  MeetingMcpSourcesController: ["list", "replace"],
  KnowledgeImportController: ["search", "page", "upload"],
  KnowledgeController: ["list", "detail", "toggle", "selection", "replace", "create"],
};

export class VmAccessGuard implements CanActivate {
  private readonly secret: Buffer;

  constructor(token: string | undefined) {
    if (!token || !/^[a-f0-9]{64}$/.test(token)) throw new Error("VM_BRIDGE_TOKEN must be 32 random bytes encoded as lowercase hex");
    this.secret = Buffer.from(token, "hex");
  }

  canActivate(context: ExecutionContext) {
    const header = context.switchToHttp().getRequest().headers["x-bullshift-bridge"];
    if (typeof header !== "string" || !/^[a-f0-9]{64}$/.test(header) || !timingSafeEqual(this.secret, Buffer.from(header, "hex"))) {
      throw new UnauthorizedException("Private VM bridge required");
    }
    if (!guestHandlers[context.getClass().name]?.includes(context.getHandler().name)) throw new NotFoundException();
    return true;
  }
}
