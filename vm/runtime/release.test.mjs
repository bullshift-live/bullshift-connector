import { generateKeyPairSync, sign } from "node:crypto"
import { test } from "node:test"
import assert from "node:assert/strict"
import { previousTargets, verifyPackage } from "./release.mjs"
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"

test("only the requested signed release can contribute previous packages", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519")
  const manifest = { version: "1.2.3", targets: { "linux-x64": { bytes: 42 } } }
  manifest.signature = sign(null, Buffer.from(JSON.stringify(manifest)), privateKey).toString("base64")
  assert.equal(previousTargets(manifest, "runtime-v1.2.3", publicKey), manifest.targets)
  assert.throws(() => previousTargets(manifest, "runtime-v1.2.4", publicKey))
  manifest.targets["linux-x64"].bytes++
  assert.throws(() => previousTargets(manifest, "runtime-v1.2.3", publicKey))
})

test("both archive and corresponding source must match before signing", async t => {
  const dir = mkdtempSync(join(tmpdir(), "sign-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const sha256 = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  const entry = { bytes: 3, sha256, sourceSha256: sha256, tree: sha256, unpacked: 4 }
  const archive = join(dir, "runtime.tar.gz")
  const source = join(dir, "source.tar")
  for (const path of [archive, source]) writeFileSync(path, "abc")
  assert.deepEqual(await verifyPackage(archive, source, entry), entry)
  for (const path of [archive, source]) {
    writeFileSync(path, "bad")
    await assert.rejects(verifyPackage(archive, source, entry))
    writeFileSync(path, "abc")
  }
})
