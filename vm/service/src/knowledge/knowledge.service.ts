import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { type KnowledgeItem } from "@prisma/client";
import { record, uuidField } from "../common/validation";
import { DatabaseService } from "../database/database.service";

const connectionAccess = { select: { status: true, userId: true } } as const;

function notionUrl(origin: string | null) {
  return origin?.startsWith("notion:") ? "https://www.notion.so/" + origin.split(":")[2].replaceAll("-", "") : undefined;
}

function view(item: KnowledgeItem) {
  return {
    ...(item.telegramMessageId != null && {source_kind:"telegram", source_ref:item.telegramGrantId ? `${item.telegramGrantId}:${item.telegramMessageId}` : null}),
    id: item.id, kind: item.kind, title: item.title, enabled: item.enabled, status: item.status,
    person_id: item.personId, condition: item.condition, source_id: item.sourceId,
    date: item.date?.toISOString().slice(0, 10) ?? null, created_at: item.createdAt,
    ...(item.kind === "document" && { origin: item.gmailMailboxId ? "gmail" : notionUrl(item.originKey) ? "notion" : item.originKey?.startsWith("drive:") ? "drive" : "upload" }),
    source_url: notionUrl(item.originKey),
    connection_id: item.connectionId, page_ref: item.pageRef,
  };
}

@Injectable()
export class KnowledgeService {
  constructor(private readonly db: DatabaseService) {}

  async list(userId: string) {
    const items = await this.db.knowledgeItem.findMany({ where: { userId }, include: { _count: { select: { passages: true } } }, orderBy: [{ createdAt: "desc" }, { id: "asc" }] });
    return { items: items.map(item => ({ ...view(item), passage_count: item._count.passages })) };
  }

  private async item(userId: string, rawId: string) {
    const item = await this.db.knowledgeItem.findFirst({ where: { id: uuidField(rawId, "id"), userId } });
    if (!item) throw new NotFoundException("Knowledge item not found");
    return item;
  }

  async detail(userId: string, id: string) {
    const item = await this.item(userId, id);
    const passages = await this.db.knowledgePassage.findMany({ where: { itemId: item.id }, orderBy: { ordinal: "asc" },
      select: { ordinal:true, text:true, location:true, displayTranslations:true }, take: 12 });
    return { ...view(item), passages: passages.map(({displayTranslations, ...passage}) => ({...passage, display_translations:displayTranslations})) };
  }

  async toggle(userId: string, id: string, input: unknown) {
    const { enabled } = record(input);
    if (typeof enabled !== "boolean") throw new BadRequestException("Expected boolean enabled");
    const itemId = uuidField(id, "id");
    return this.db.$transaction(async tx => {
      const items = await tx.knowledgeItem.updateManyAndReturn({ where: { id: itemId, userId }, data: { enabled } });
      if (!items[0]) throw new NotFoundException("Knowledge item not found");
      await tx.meetingBriefing.deleteMany({ where: { meeting: { userId, knowledgeSources: { some: {
        OR: [{ itemId }, { item: { sourceId: itemId } }],
      } } } } });
      return view(items[0]);
    });
  }

  async selection(userId: string, id: string) {
    const meeting = await this.db.meeting.findFirst({ where: { id: uuidField(id, "meeting_id"), userId },
      select: { knowledgeSources: { orderBy: { position: "asc" }, select: { itemId: true } } } });
    if (!meeting) throw new NotFoundException("Meeting not found");
    return { ids: meeting.knowledgeSources.map(row => row.itemId) };
  }

  async replace(userId: string, id: string, input: unknown) {
    const meetingId = uuidField(id, "meeting_id");
    const values = record(input).ids;
    if (!Array.isArray(values) || values.length > 10) throw new BadRequestException("Select up to ten items");
    const ids = values.map(value => uuidField(value, "item_id").toLowerCase());
    if (new Set(ids).size !== ids.length) throw new BadRequestException("Duplicate selection");
    return this.db.$transaction(async tx => {
      const [meeting] = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM meetings
        WHERE id=${meetingId}::uuid AND user_id=${userId}::uuid FOR UPDATE`;
      if (!meeting) throw new NotFoundException("Meeting not found");
      if (meeting.status !== "draft") throw new ConflictException("Meeting is not a draft");
      const available = await tx.knowledgeItem.findMany({ where: { id: { in: ids }, userId }, select: { id: true, kind: true, connection: connectionAccess } });
      if (available.length !== ids.length) throw new NotFoundException("Unknown selection");
      const previous = await tx.meetingKnowledgeSource.findMany({ where: { meetingId }, orderBy: { position: "asc" } });
      const retained = new Set(previous.map(row => row.itemId));
      if (available.some(item => item.kind === "gbrain" && !retained.has(item.id) &&
        (item.connection?.status !== "connected" || item.connection.userId !== userId)))
        throw new BadRequestException("GBrain connection unavailable");
      if (ids.length === previous.length && ids.every((value,i) => previous[i].itemId === value)) return { ids };
      await tx.meetingKnowledgeSource.deleteMany({ where: { meetingId } });
      if (ids.length) await tx.meetingKnowledgeSource.createMany({ data: ids.map((itemId, position) => ({ userId, meetingId, itemId, position })) });
      await tx.meetingBriefing.deleteMany({ where: { meetingId } });
      return { ids };
    });
  }
}
