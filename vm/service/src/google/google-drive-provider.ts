import {
  ForbiddenException, HttpException, NotFoundException, PayloadTooLargeException,
  ServiceUnavailableException, UnsupportedMediaTypeException,
} from "@nestjs/common";

const GOOGLE_DOC = "application/vnd.google-apps.document";
const MIME: Record<string, string> = {
  "text/plain": ".txt", "text/markdown": ".md", "text/x-markdown": ".md",
  "application/pdf": ".pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
};

async function readGoogle(url: URL, options: RequestInit, limit: number): Promise<Buffer> {
  try {
    const response = await fetch(url, { ...options, redirect: "error", cache: "no-store" });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403) {
        throw new ForbiddenException("Google access expired or was denied. Choose the file again.");
      }
      if (response.status === 404) throw new NotFoundException("Google Drive file is unavailable");
      throw new ServiceUnavailableException("Google Drive is unavailable");
    }
    if (Number(response.headers.get("content-length")) > limit) {
      await response.body?.cancel();
      throw new PayloadTooLargeException("Google Drive response exceeds the size limit");
    }
    if (!response.body) throw new ServiceUnavailableException("Google Drive returned an empty response");
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > limit) {
          await reader.cancel();
          throw new PayloadTooLargeException("Google Drive response exceeds the size limit");
        }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    return Buffer.concat(chunks, bytes);
  } catch (error) {
    if (error instanceof HttpException) throw error;
    throw new ServiceUnavailableException("Google Drive request failed");
  }
}

function json(bytes: Buffer): Record<string, unknown> {
  try {
    const result: unknown = JSON.parse(bytes.toString("utf8"));
    if (result && typeof result === "object" && !Array.isArray(result)) return result as Record<string, unknown>;
  } catch { /* Report a generic error without Google's response. */ }
  throw new ServiceUnavailableException("Invalid response from Google");
}

export async function downloadInstalledDriveFile(id: string, key: string | undefined, token: string, signal: AbortSignal, maxBytes: number) {
  const url = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}`);
  const headers = { Authorization: `Bearer ${token}`, ...(key && { "X-Goog-Drive-Resource-Keys": `${id}/${key}` }) };
  url.searchParams.set("supportsAllDrives", "true");
  url.searchParams.set("fields", "id,name,mimeType,size,trashed,capabilities(canDownload)");
  const meta = json(await readGoogle(url, { headers, signal }, 16 * 1024));
  if (meta.id !== id || meta.trashed === true) throw new NotFoundException("Selected Drive file is unavailable");
  if (!meta.capabilities || (meta.capabilities as Record<string, unknown>).canDownload !== true) {
    throw new ForbiddenException("Downloading this Drive file is disabled");
  }
  const exporting = meta.mimeType === GOOGLE_DOC;
  const mime = exporting ? "text/plain" : meta.mimeType;
  if (typeof mime !== "string" || !Object.hasOwn(MIME, mime)) throw new UnsupportedMediaTypeException("Choose Google Docs, TXT, Markdown, PDF or DOCX");
  if (!exporting && Number(meta.size) > maxBytes) throw new PayloadTooLargeException("Drive file exceeds the size limit");
  const name = (typeof meta.name === "string" ? meta.name : "").replace(/[\\/\u0000-\u001f\u007f-\u009f]/g, " ").trim() || "Google Drive";
  const ext = mime === "text/plain" && !exporting && name.toLowerCase().endsWith(".md") ? ".md" : MIME[mime];
  const stem = (name.toLowerCase().endsWith(ext) ? name.slice(0, -ext.length) : name).trim() || "Google Drive";
  url.search = "";
  if (exporting) {
    url.pathname += "/export";
    url.searchParams.set("mimeType", "text/plain");
  } else {
    url.searchParams.set("alt", "media");
    url.searchParams.set("supportsAllDrives", "true");
  }
  const buffer = await readGoogle(url, { headers, signal }, maxBytes);
  return { originalname: stem.slice(0, 255 - ext.length) + ext, mimetype: mime, buffer };
}
