import { Module } from "@nestjs/common";
import { McpModule } from "../mcp/mcp.module";
import { KnowledgeImportController } from "./knowledge-import.controller";
import { KnowledgeImportService } from "./knowledge-import.service";
import { KnowledgeGbrainService } from "./knowledge-gbrain.service";

@Module({
  imports: [McpModule],
  controllers: [KnowledgeImportController],
  providers: [KnowledgeImportService, KnowledgeGbrainService],
  exports: [KnowledgeGbrainService, KnowledgeImportService],
})
export class KnowledgeImportModule {}
