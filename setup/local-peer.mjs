import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { join } from 'node:path';
import { validatePeer } from './profile.mjs';

function ownerOnly(stat) {
  return typeof process.getuid !== 'function' ||
    (stat.uid === process.getuid() && (stat.mode & 0o077) === 0);
}

async function directory(appData) {
  const path = join(appData, 'Bullshift Pairing');
  await mkdir(path, { mode: 0o700 }).catch(error => {
    if (error.code !== 'EEXIST') throw error;
  });
  const stat = await lstat(path);
  if (!stat.isDirectory() || !ownerOnly(stat)) throw new Error('Unsafe local pairing directory');
  return path;
}

export async function publishLocalCertificate(appData, pem) {
  const path = await directory(appData);
  const temporary = join(path, randomUUID() + '.tmp');
  try {
    await writeFile(temporary, new X509Certificate(pem).toString(), { mode: 0o600, flag: 'wx' });
    await rename(temporary, join(path, 'connector.pem'));
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function readLocalDesktop(appData, connectorPEM) {
  const path = join(await directory(appData), 'desktop.pem');
  const before = await lstat(path);
  if (!before.isFile() || !ownerOnly(before)) throw new Error('Unsafe Desktop pairing file');
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  let pem;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !ownerOnly(stat) || stat.ino !== before.ino || stat.dev !== before.dev ||
        stat.size < 1 || stat.size > 8192) throw new Error('Invalid Desktop pairing file');
    const data = Buffer.alloc(stat.size);
    const { bytesRead } = await file.read(data);
    if (bytesRead !== stat.size) throw new Error('Incomplete Desktop pairing file');
    pem = data.toString('utf8');
  } finally {
    await file.close();
  }
  const desktop = new X509Certificate(pem);
  const peer = validatePeer(pem, desktop.fingerprint256);
  const comparison = createHash('sha256')
    .update(['Bullshift local pairing v1', desktop.fingerprint256, new X509Certificate(connectorPEM).fingerprint256].join('\n'))
    .digest('hex').slice(0, 16).toUpperCase().match(/.{4}/g).join(' ');
  return { peer, comparison };
}
