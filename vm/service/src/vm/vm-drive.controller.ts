import { BadRequestException, Body, ConflictException, Controller, Delete, Get, Header, Post, Req, Res, ServiceUnavailableException, UseGuards } from "@nestjs/common";
import type { Response } from "express";
import { AuthGuard } from "../auth/auth.guard";
import type { PrincipalRequest } from "../auth/auth.types";
import { RateLimitService } from "../common/rate-limit.service";
import { record } from "../common/validation";
import { DatabaseService } from "../database/database.service";
import { downloadInstalledDriveFile } from "../google/google-drive-provider";
import { GoogleOAuthService } from "../google/google-oauth.service";
import { GoogleProviderService } from "../google/google-provider.service";
import { GoogleTokenCipher } from "../google/google-token-cipher";
import { googleBrowser, googleFlowResponse } from "../google/google.controller";
import { KNOWLEDGE_BYTES } from "../knowledge/knowledge-file";
import { KnowledgeImportService } from "../knowledge/knowledge-import.service";

@Controller("api/vm/drive")
@UseGuards(AuthGuard)
export class VmDriveController {
  private readonly cipher = new GoogleTokenCipher();
  constructor(private readonly db: DatabaseService, private readonly google: GoogleProviderService,
    private readonly oauth: GoogleOAuthService, private readonly imports: KnowledgeImportService, private readonly limits: RateLimitService) {}

  @Get()
  @Header("Cache-Control", "no-store")
  async status(@Req() req: PrincipalRequest) {
    const grant = await this.db.vmDriveGrant.findUnique({ where: { userId: req.auth.userId }, select: { email: true } });
    let configured = true;
    try { this.google.configuration(); this.cipher.assertConfigured(); } catch { configured = false; }
    return { configured, connected: !!grant, email: grant?.email ?? null };
  }

  @Post("connect")
  @Header("Cache-Control", "no-store")
  async connect(@Req() req: PrincipalRequest, @Res({ passthrough: true }) res: Response) {
    await this.limits.checkShared("vm-drive-connect:" + req.auth.userId, 10, 60000);
    return googleFlowResponse(await this.oauth.start("drive", req.auth, googleBrowser(req)), res);
  }

  @Delete()
  async disconnect(@Req() req: PrincipalRequest) {
    const userId = req.auth.userId;
    await this.db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM app_users WHERE id=${userId}::uuid FOR UPDATE`;
      await tx.googleOAuthFlow.deleteMany({ where: { userId, purpose: "drive" } });
      await tx.vmDriveGrant.deleteMany({ where: { userId } });
    });
    return { connected: false };
  }

  @Post("import")
  @Header("Cache-Control", "no-store")
  async importFile(@Req() req: PrincipalRequest, @Body() input: unknown) {
    const {file_id, resource_key, ...extra} = record(input);
    const safeId = /^[a-zA-Z0-9_-]{1,256}$/;
    if (Object.keys(extra).length || typeof file_id !== "string" || !safeId.test(file_id) ||
        (resource_key !== undefined && (typeof resource_key !== "string" || !safeId.test(resource_key)))) {
      throw new BadRequestException("Select one Drive file");
    }
    const userId = req.auth.userId;
    await this.limits.checkShared("vm-drive-import:" + userId, 15, 60000);
    const grant = await this.db.vmDriveGrant.findUnique({ where: { userId } });
    if (!grant) throw new ConflictException("Connect Google Drive first");
    const access = await this.google.refreshCalendarAccess(this.cipher.decrypt(grant.refreshToken), "drive");
    if (access.status === "reauthorization_required") {
      await this.db.vmDriveGrant.deleteMany({ where: { userId, refreshToken: grant.refreshToken } });
      throw new ConflictException("Reconnect Google Drive");
    }
    if (access.status !== "ready") throw new ServiceUnavailableException("Google Drive is unavailable");
    return this.imports.selectedDriveDocument(userId, file_id, grant.googleSub,
      () => downloadInstalledDriveFile(file_id, resource_key, access.value, AbortSignal.timeout(20000), KNOWLEDGE_BYTES), grant.refreshToken);
  }
}
