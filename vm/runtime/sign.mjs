import { createHash, sign, verify } from "node:crypto"
import { createReadStream, readFileSync, statSync, writeFileSync } from "node:fs"
import assert from "node:assert/strict"

const { GITHUB_RUN_NUMBER, GITHUB_RUN_ATTEMPT, SIGNING_KEY } = process.env
const version = `1.${GITHUB_RUN_NUMBER}.${GITHUB_RUN_ATTEMPT}`
assert.match(version, /^1\.\d+\.\d+$/)
const targets = {}
for (const target of ["linux-x64", "darwin-arm64", "darwin-x64", "win32-x64"]) {
  const { bytes, sha256, unpacked, tree } = JSON.parse(readFileSync(`out/${target}.json`, "utf8"))
  const archive = `out/runtime-${target}.tar.gz`
  assert.equal(bytes, statSync(archive).size)
  assert.ok(bytes > 0 && bytes <= 256 * 1024 ** 2)
  assert.ok(Number.isSafeInteger(unpacked) && unpacked > 0 && unpacked <= 768 * 1024 ** 2)
  assert.match(tree, /^[0-9a-f]{64}$/)
  assert.ok(statSync(`out/source-${target}.tar`).size > 0)
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(archive)) hash.update(chunk)
  assert.equal(sha256, hash.digest("hex"))
  targets[target] = { bytes, sha256, unpacked, tree }
}
const payload = Buffer.from(JSON.stringify({ version, targets }))
const signature = sign(null, payload, SIGNING_KEY)
assert.ok(verify(null, payload, readFileSync(new URL("public.pem", import.meta.url)), signature))
writeFileSync("out/runtime.json", JSON.stringify({ version, targets, signature: signature.toString("base64") }, null, 2) + "\n")
