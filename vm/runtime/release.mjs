import assert from "node:assert/strict"
import { createHash, verify } from "node:crypto"
import { execFileSync } from "node:child_process"
import { createReadStream, statSync, existsSync, readFileSync, writeFileSync } from "node:fs"

export const hosts = ["linux-x64", "darwin-arm64", "darwin-x64", "win32-x64"]

async function digest(path) {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest("hex")
}

export async function verifyPackage(archive, source, metadata) {
  const { bytes, sha256, unpacked, tree } = metadata
  assert.equal(bytes, statSync(archive).size)
  assert.ok(bytes > 0 && bytes <= 256 * 1024 ** 2)
  assert.ok(Number.isSafeInteger(unpacked) && unpacked > 0 && unpacked <= 768 * 1024 ** 2)
  assert.match(tree, /^[0-9a-f]{64}$/)
  assert.ok(statSync(source).size > 0)
  assert.equal(sha256, await digest(archive))
  const sourceSha256 = await digest(source)
  if (metadata.sourceSha256 !== undefined) assert.equal(sourceSha256, metadata.sourceSha256)
  return { bytes, sha256, unpacked, tree, sourceSha256 }
}

export function previousTargets(manifest, tag, publicKey) {
  const { version, targets, signature } = manifest
  assert.match(tag, /^runtime-v1\.\d+\.\d+$/)
  assert.equal(tag, "runtime-v" + version)
  assert.ok(verify(null, Buffer.from(JSON.stringify({ version, targets })), publicKey, Buffer.from(signature, "base64")))
  return targets
}

export function restore(tag, commit, built) {
  const repo = process.env.GITHUB_REPOSITORY
  const gh = (...args) => execFileSync("gh", ["release", ...args, "--repo", repo], { encoding: "utf8" })
  const info = JSON.parse(gh("view", tag, "--json", "targetCommitish"))
  assert.equal(info.targetCommitish, commit)
  gh("download", tag, "-p", "runtime.json", "-D", "prior")
  const targets = previousTargets(JSON.parse(readFileSync("prior/runtime.json", "utf8")), tag,
    readFileSync(new URL("public.pem", import.meta.url)))
  for (const host of hosts) {
    if (built.includes(host)) continue
    const metadata = targets[host]
    const path = `out/${host}.json`
    assert.ok(!existsSync(path))
    const source = `source-${host}.tar`
    assert.match(metadata.sourceSha256, /^[a-f0-9]{64}$/)
    gh("download", tag, "-p", `runtime-${host}.tar.gz`, "-p", source, "-D", "out")
    writeFileSync(path, JSON.stringify(metadata))
  }
}
