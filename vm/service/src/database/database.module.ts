import { ReadinessController } from "./readiness.controller";
import { Global, Module } from "@nestjs/common";
import { DatabaseService } from "./database.service";

@Global()
@Module({ controllers: [ReadinessController], providers: [DatabaseService], exports: [DatabaseService] })
export class DatabaseModule {}
