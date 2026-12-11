import { Body, Controller, Get, Header, Param, Post, Req, UseGuards } from "@nestjs/common";
import { AuthGuard } from "../auth/auth.guard";
import { AuthService } from "../auth/auth.service";
import type { PrincipalRequest } from "../auth/auth.types";
import { RateLimitService } from "../common/rate-limit.service";
import { record, stringField, uuidField } from "../common/validation";
import { GmailApi } from "./gmail-api.service";
import { GmailReader } from "./gmail-reader.service";
import { GmailSync } from "./gmail-sync.service";

@Controller("api/integrations/google/gmail")
@UseGuards(AuthGuard)
export class GmailLabelsController {
  constructor(private readonly api:GmailApi) {}
  @Get("labels") @Header("Cache-Control","no-store")
  labels(@Req() req:PrincipalRequest) {return this.api.labels(req.auth.userId);}
}

@Controller("api/glasses/gmail-notifications")
@UseGuards(AuthGuard)
export class GmailController {
  constructor(private readonly sync:GmailSync,private readonly reader:GmailReader,private readonly auth:AuthService,
    private readonly limits:RateLimitService) {}

  @Get() @Header("Cache-Control","no-store")
  async list(@Req() req:PrincipalRequest) {
    const result = await this.sync.inbox(req.auth.userId,new Date(0));
    return {...result,items:result.items.map(item => ({...item,alert:false}))};
  }

  @Get(":id") @Header("Cache-Control","no-store")
  async read(@Req() req:PrincipalRequest,@Param("id") id:string) {
    const result = await this.reader.read(req.auth.userId,uuidField(id,"id"));
    await this.auth.resolve(req.headers.authorization);
    return result;
  }

  @Post(":id/summary") @Header("Cache-Control","no-store")
  async summary(@Req() req:PrincipalRequest,@Param("id") id:string,@Body() raw:unknown) {
    await this.limits.checkShared("gmail-summary:"+req.auth.userId,15,60000);
    const result = await this.reader.summary(req.auth.userId,uuidField(id,"id"),stringField(record(raw).language,"language",16));
    await this.auth.resolve(req.headers.authorization);
    return result;
  }

  @Post(":id/options") @Header("Cache-Control","no-store")
  async options(@Req() req:PrincipalRequest,@Param("id") id:string) {
    await this.limits.checkShared("gmail-options:"+req.auth.userId,12,60000);
    const result = await this.reader.options(req.auth.userId,uuidField(id,"id"));
    await this.auth.resolve(req.headers.authorization);
    return result;
  }

  @Post(":id/reply") @Header("Cache-Control","no-store")
  async reply(@Req() req:PrincipalRequest,@Param("id") id:string,@Body() raw:unknown) {
    await this.limits.checkShared("gmail-send:"+req.auth.userId,20,60000);
    const body = record(raw);
    return this.reader.reply(req.auth.userId,uuidField(id,"id"),uuidField(body.draft_id,"draft_id"),stringField(body.text,"text",500));
  }

  @Post(":id/dismiss")
  dismiss(@Req() req:PrincipalRequest,@Param("id") id:string) {return this.reader.dismiss(req.auth.userId,uuidField(id,"id"));}
}
