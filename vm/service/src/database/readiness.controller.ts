import { Controller, Get, Header, ServiceUnavailableException } from "@nestjs/common";
import { DatabaseService } from "./database.service";

@Controller("api/ready")
export class ReadinessController {
  constructor(private readonly db: DatabaseService) {}

  @Get()
  @Header("Cache-Control", "no-store")
  async ready() {
    try {
      await this.db.$transaction(tx => tx.$queryRaw`SELECT 1`, {maxWait: 1000, timeout: 1000});
      return {status: "ready"};
    } catch {
      throw new ServiceUnavailableException("Database unavailable");
    }
  }
}
