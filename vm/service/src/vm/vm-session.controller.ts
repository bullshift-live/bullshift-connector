import { Body, Controller, Header, Post } from "@nestjs/common";
import { AuthService } from "../auth/auth.service";
import { record, uuidField } from "../common/validation";
import { DatabaseService } from "../database/database.service";

@Controller("api/vm")
export class VmSessionController {
  constructor(private readonly db: DatabaseService, private readonly auth: AuthService) {}

  @Post("session")
  @Header("Cache-Control", "no-store")
  async session(@Body() input: unknown) {
    const id = uuidField(record(input).user_id, "user_id");
    await this.db.appUser.upsert({ where: { id }, create: { id, name: "Desktop workspace" }, update: {} });
    const { access_token, expires_at } = await this.auth.issueSessionForUser(id);
    return { access_token, expires_at };
  }
}
