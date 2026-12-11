import { posix } from "node:path";
import { Api, utils } from "teleproto";
import { KNOWLEDGE_BYTES } from "../knowledge/knowledge-file";

export type PortraitAttachment = { id: string; name: string; mime: string; size: number };
const formats: Record<string,string> = {
  ".jpg":"image/jpeg", ".jpeg":"image/jpeg", ".png":"image/png", ".webp":"image/webp",
  ".txt":"text/plain", ".md":"text/markdown", ".markdown":"text/markdown", ".pdf":"application/pdf",
  ".docx":"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

export function portraitAttachment(row: Api.Message): PortraitAttachment | undefined {
  const media = row.media;
  if (row.noforwards || row.ttlPeriod || row.viaBotId || ("viaBusinessBotId" in row && row.viaBusinessBotId)) return;
  if (!(media instanceof Api.MessageMediaDocument || media instanceof Api.MessageMediaPhoto) || media.ttlSeconds) return;
  if (media instanceof Api.MessageMediaPhoto && media.photo instanceof Api.Photo && media.photo.sizes.length) {
    const size = Number(utils.getFileInfo(media).size);
    if (size > 0 && size <= KNOWLEDGE_BYTES) return { id:String(media.photo.id), name:"photo.jpg", mime:"image/jpeg", size };
  }
  if (!(media instanceof Api.MessageMediaDocument && media.document instanceof Api.Document)) return;
  const doc = media.document;
  if (doc.attributes.some(attr => attr instanceof Api.DocumentAttributeSticker || attr instanceof Api.DocumentAttributeAnimated)) return;
  const size = Number(doc.size);
  if (!Number.isSafeInteger(size) || size <= 0 || size > KNOWLEDGE_BYTES) return;
  const declared = doc.mimeType.toLowerCase();
  const defaultExt = Object.keys(formats).find(ext => formats[ext] === declared);
  const filename = doc.attributes.find(attr => attr instanceof Api.DocumentAttributeFilename)?.fileName;
  const name = posix.basename((filename || (defaultExt ? "file" + defaultExt : "")).replaceAll("\\","/")).trim();
  if (!name || name.length > 255 || /[\p{Cc}]/u.test(name)) return;
  const mime = formats[posix.extname(name).toLowerCase()];
  if (!mime || !(declared === mime || declared === "application/octet-stream" ||
      (mime === "text/markdown" && ["text/plain","text/x-markdown"].includes(declared)))) return;
  return { id:String(doc.id), name, mime, size };
}
