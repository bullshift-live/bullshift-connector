import { Global, Module } from "@nestjs/common";
import { GlassesPreferencesService } from "./glasses-preferences.service";

@Global()
@Module({providers: [GlassesPreferencesService], exports: [GlassesPreferencesService]})
export class GlassesPreferencesModule {}
