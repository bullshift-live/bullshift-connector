import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, symlink, chmod, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { X509Certificate } from 'node:crypto';
import { generate } from 'selfsigned';
import { readLocalDesktop, publishLocalCertificate } from '../setup/local-peer.mjs';

test('local handoff publishes only the public key and binds the comparison to both identities', async t => {
  const root = await mkdtemp(join(tmpdir(), 'bullshift-pairing-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const connector = await generate([{ name: 'commonName', value: 'localhost' }], { keyType: 'ec' });
  const makeDesktop = () => generate([{ name: 'commonName', value: 'localhost' }], {
    keyType: 'ec', extensions: [{ name: 'basicConstraints', cA: false }, { name: 'extKeyUsage', clientAuth: true }],
  });
  const desktop = await makeDesktop();
  const next = await makeDesktop();
  const folder = join(root, 'Bullshift Pairing');
  await publishLocalCertificate(root, connector.cert);
  assert.equal(await readFile(join(folder, 'connector.pem'), 'utf8'), new X509Certificate(connector.cert).toString());
  const path = join(folder, 'desktop.pem');
  await writeFile(path, desktop.cert, { mode: 0o600 });
  const first = await readLocalDesktop(root, connector.cert);
  assert.equal(first.peer, new X509Certificate(desktop.cert).toString());
  assert.match(first.comparison, /^(?:[A-F0-9]{4} ){3}[A-F0-9]{4}$/);
  assert.notEqual((await readLocalDesktop(root, next.cert)).comparison, first.comparison);
  await writeFile(path, next.cert);
  assert.notEqual((await readLocalDesktop(root, connector.cert)).comparison, first.comparison);
  if (process.platform !== 'win32') {
    await chmod(path, 0o666);
    await assert.rejects(readLocalDesktop(root, connector.cert));
    await rm(path);
    await symlink(join(folder, 'connector.pem'), path);
    await assert.rejects(readLocalDesktop(root, connector.cert));
    const other = join(root, 'other');
    await mkdir(other);
    await symlink(folder, join(other, 'Bullshift Pairing'));
    await assert.rejects(publishLocalCertificate(other, connector.cert));
  }
});
