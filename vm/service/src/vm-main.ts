import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { VmAccessGuard } from "./vm/vm-access";
import { VmModule } from "./vm/vm.module";

async function bootstrap() {
  const bridge = new VmAccessGuard(process.env.VM_BRIDGE_TOKEN);
  const app = await NestFactory.create<NestExpressApplication>(VmModule);
  app.useGlobalGuards(bridge);
  app.useBodyParser("json", { limit: "384kb" });
  app.enableShutdownHooks();
  await app.listen(8000, "127.0.0.1");
}

void bootstrap();
