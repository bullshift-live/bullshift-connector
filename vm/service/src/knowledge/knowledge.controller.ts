import { Body, Controller, Get, Param, Patch, Post, Put, Query, Req, UseGuards } from "@nestjs/common";
import { AuthGuard } from "../auth/auth.guard";
import type { PrincipalRequest } from "../auth/auth.types";
import { KnowledgeService } from "./knowledge.service";

@Controller("api")
@UseGuards(AuthGuard)
export class KnowledgeController {
  constructor(private readonly knowledge: KnowledgeService) {}

  @Get("knowledge")
  list(@Req() req: PrincipalRequest, @Query("cursor") cursor: unknown) {
    return this.knowledge.list(req.auth.userId, cursor);
  }

  @Post("knowledge")
  create(@Req() req: PrincipalRequest, @Body() input: unknown) {
    return this.knowledge.create(req.auth.userId, input);
  }

  @Get("knowledge/:id")
  detail(@Req() req: PrincipalRequest, @Param("id") id: string) {
    return this.knowledge.detail(req.auth.userId, id);
  }

  @Patch("knowledge/:id")
  toggle(@Req() req: PrincipalRequest, @Param("id") id: string, @Body() body: unknown) {
    return this.knowledge.toggle(req.auth.userId, id, body);
  }

  @Get("meetings/:id/knowledge-sources")
  selection(@Req() req: PrincipalRequest, @Param("id") id: string) {
    return this.knowledge.selection(req.auth.userId, id);
  }

  @Put("meetings/:id/knowledge-sources")
  replace(@Req() req: PrincipalRequest, @Param("id") id: string, @Body() body: unknown) {
    return this.knowledge.replace(req.auth.userId, id, body);
  }
}
