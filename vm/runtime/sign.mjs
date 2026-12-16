import { hosts, verifyPackage } from "./release.mjs"
import { sign, verify } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import assert from "node:assert/strict"

const { GITHUB_RUN_NUMBER, GITHUB_RUN_ATTEMPT, SIGNING_KEY } = process.env
const version = `1.${GITHUB_RUN_NUMBER}.${GITHUB_RUN_ATTEMPT}`
assert.match(version, /^1\.\d+\.\d+$/)
const targets = {}
for (const target of hosts) {
  const metadata = JSON.parse(readFileSync(`out/${target}.json`, "utf8"))
  targets[target] = await verifyPackage(`out/runtime-${target}.tar.gz`, `out/source-${target}.tar`, metadata)
}
const payload = Buffer.from(JSON.stringify({ version, targets }))
const signature = sign(null, payload, SIGNING_KEY)
assert.ok(verify(null, payload, readFileSync(new URL("public.pem", import.meta.url)), signature))
writeFileSync("out/runtime.json", JSON.stringify({ version, targets, signature: signature.toString("base64") }, null, 2) + "\n")
