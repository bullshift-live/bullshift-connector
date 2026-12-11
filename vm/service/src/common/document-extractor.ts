import { BadRequestException, ServiceUnavailableException } from "@nestjs/common";
import { execFile } from "node:child_process";
import { resolve } from "node:path";

let activeParsers = 0;
export function extractBinary(extension: string, buffer: Buffer, signal?: AbortSignal): Promise<string> {
  if (activeParsers >= 3) throw new ServiceUnavailableException("Document parsers are busy. Try again shortly.");
  activeParsers++;
  return new Promise<string>((done, fail) => {
    const child = execFile("python3", ["-I", resolve(__dirname, "../../scripts/extract-knowledge.py"), extension], {
      signal, env: { PATH: process.env.PATH, LANG: "C.UTF-8" }, timeout: 12_000, killSignal: "SIGKILL", maxBuffer: 20 * 1024 * 1024,
    }, (error, output) => {
      if (error) fail(new BadRequestException("Unable to extract this document within the processing limits"));
      else done(output);
    });
    child.stdin!.on("error", () => { /* Child exit callback reports the parse failure. */ });
    child.stdin!.end(buffer);
  }).finally(() => { activeParsers--; });
}
