import { createPrivateKey, randomUUID, X509Certificate } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { generate } from 'selfsigned';

const clientAuth = '1.3.6.1.5.5.7.3.2';
const serverAuth = '1.3.6.1.5.5.7.3.1';
const keychainError = 'Unlock your operating system keychain to use Bullshift Connector.';
const pemPattern = /^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----$/;
const fingerprintPattern = /^(?:[\da-f]{64}|(?:[\da-f]{2}:){31}[\da-f]{2})$/i;

function isCurrent(certificate) {
  const now = Date.now();
  return Date.parse(certificate.validFrom) <= now && now < Date.parse(certificate.validTo);
}

function parseCertificate(pem, purpose) {
  if (typeof pem !== 'string' || pem.length > 16_384 || !pemPattern.test(pem.trim())) {
    throw new Error('Paste a single public certificate in PEM format.');
  }
  const certificate = new X509Certificate(pem.trim());
  if (certificate.ca || certificate.subject !== certificate.issuer ||
      !certificate.verify(certificate.publicKey) || !certificate.keyUsage?.includes(purpose)) {
    throw new Error('The certificate must be self-signed and valid for its TLS role.');
  }
  return certificate;
}

export function validatePeer(pem, fingerprint) {
  const certificate = parseCertificate(pem, clientAuth);
  if (!isCurrent(certificate)) {
    throw new Error('The desktop certificate is expired or is not valid yet.');
  }
  if (typeof fingerprint !== 'string' || fingerprint.length > 100 ||
      !fingerprintPattern.test(fingerprint.trim()) ||
      certificate.fingerprint256.replaceAll(':', '') !== fingerprint.trim().replaceAll(':', '').toUpperCase()) {
    throw new Error('The desktop fingerprint must match the full SHA-256 fingerprint you verified independently.');
  }
  return certificate.toString();
}

function validateProfile(profile) {
  const certificate = parseCertificate(profile.cert, serverAuth);
  if (!isCurrent(certificate) || !certificate.checkHost('localhost', { subject: 'never' }) ||
      !certificate.checkPrivateKey(createPrivateKey(profile.key))) {
    throw new Error('Invalid connector identity.');
  }
  if (profile.token !== undefined && (typeof profile.token !== 'string' ||
      profile.token.length > 512 || !/^[A-Za-z0-9._~+/-]+=*$/.test(profile.token))) {
    throw new Error('Invalid connector token.');
  }
  if (profile.gmail !== undefined && (!profile.token || !profile.peer ||
      typeof profile.gmail?.clientId !== 'string' || !profile.gmail.clientId ||
      typeof profile.gmail.refreshToken !== 'string' || !profile.gmail.refreshToken || profile.gmail.refreshToken.length > 8192)) {
    throw new Error('Invalid local Gmail grant.');
  }
  if (profile.peer !== undefined) parseCertificate(profile.peer, clientAuth);
}

async function storageEnvironment() {
  const { app, safeStorage } = await import('electron');
  return { userData: app.getPath('userData'), safeStorage, platform: process.platform };
}

function checkKeychain(storage, platform) {
  try {
    const backend = platform === 'linux' ? storage.getSelectedStorageBackend() : undefined;
    if (storage.isEncryptionAvailable() && backend !== 'basic_text' && backend !== 'unknown') return;
  } catch {
    throw new Error(keychainError);
  }
  throw new Error(keychainError);
}

export async function loadProfile(environment) {
  environment ??= await storageEnvironment();
  const { userData, safeStorage: storage, platform } = environment;
  checkKeychain(storage, platform);
  let encrypted;
  try {
    encrypted = await readFile(join(userData, 'connector-profile.bin'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('The connector profile could not be read.');
  }
  if (encrypted) {
    let decrypted;
    try {
      decrypted = storage.decryptString(encrypted);
    } catch {
      throw new Error(keychainError);
    }
    try {
      const profile = JSON.parse(decrypted);
      validateProfile(profile);
      return profile;
    } catch {
      throw new Error('The connector profile is invalid or its identity has expired.');
    }
  }

  const pair = await generate([{ name: 'commonName', value: 'localhost' }], {
    keyType: 'ec',
    notBeforeDate: new Date(Date.now() - 60_000),
    extensions: [
      { name: 'basicConstraints', cA: false, critical: true },
      { name: 'keyUsage', digitalSignature: true, critical: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }] },
    ],
  });
  const profile = { cert: pair.cert, key: pair.private };
  await saveProfile(profile, environment);
  return profile;
}

export async function saveProfile(profile, environment) {
  environment ??= await storageEnvironment();
  const { userData, safeStorage: storage, platform } = environment;
  checkKeychain(storage, platform);
  validateProfile(profile);

  let encrypted;
  try {
    const { cert, key, token, peer, gmail } = profile;
    encrypted = storage.encryptString(JSON.stringify({ cert, key, token, peer, gmail }));
  } catch {
    throw new Error(keychainError);
  }
  const path = join(userData, 'connector-profile.bin');
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await mkdir(userData, { recursive: true, mode: 0o700 });
    await writeFile(temporary, encrypted, { mode: 0o600, flag: 'wx', flush: true });
    await rename(temporary, path);
  } catch {
    throw new Error('The connector profile could not be saved.');
  } finally {
    await rm(temporary, { force: true });
  }
}
