import { Body, Controller, Get, Header, HttpCode, Post, Query, Req, UseGuards } from "@nestjs/common";
import { AuthGuard } from "../auth/auth.guard";
import type { PrincipalRequest } from "../auth/auth.types";
import { RateLimitService } from "../common/rate-limit.service";
import { KnowledgeGbrainService } from "./knowledge-gbrain.service";
import { KnowledgeImportService } from "./knowledge-import.service";

@Controller("api/knowledge")
@UseGuards(AuthGuard)
export class KnowledgeImportController {
  constructor(private readonly imports: KnowledgeImportService, private readonly gbrain: KnowledgeGbrainService,
    private readonly limits: RateLimitService) {}

  @Post("upload")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  upload(@Req() req: PrincipalRequest, @Body() input: unknown) {
    return this.imports.upload(req.auth.userId, input);
  }

  @Get("gbrain/search")
  @Header("Cache-Control", "no-store")
  search(@Req() req: PrincipalRequest, @Query("connection_id") connection: unknown, @Query("q") query: unknown) {
    this.limits.check(`knowledge-search:${req.auth.userId}`, 45, 60_000);
    return this.gbrain.search(req.auth.userId, connection, query);
  }

  @Post("gbrain")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  page(@Req() req: PrincipalRequest, @Body() input: unknown) {
    this.limits.check(`knowledge-import:${req.auth.userId}`, 15, 60_000);
    return this.imports.importPage(req.auth.userId, input);
  }
}
