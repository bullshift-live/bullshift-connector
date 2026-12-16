import { Module } from "@nestjs/common";
import { McpController, MeetingMcpSourcesController } from "./mcp.controller";
import { McpService } from "./mcp.service";

@Module({ controllers: [McpController, MeetingMcpSourcesController], providers: [McpService], exports: [McpService] })
export class McpModule {}
