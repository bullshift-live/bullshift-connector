import assert from 'node:assert/strict';
import { createPrivateKey, X509Certificate } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadProfile, saveProfile, validatePeer } from '../setup/profile.mjs';

async function profileStorage(t) {
  const userData = await mkdtemp(join(tmpdir(), 'bullshift-profile-'));
  t.after(() => rm(userData, { recursive: true, force: true }));
  return {
    userData,
    platform: 'linux',
    safeStorage: {
      getSelectedStorageBackend: () => 'gnome_libsecret',
      isEncryptionAvailable: () => true,
      encryptString: (value) => Buffer.from([...value].reverse().join('')),
      decryptString: (buffer) => [...buffer.toString()].reverse().join(''),
    },
  };
}

test('creates one persistent localhost TLS server identity and encrypts settings', async (t) => {
  const storage = await profileStorage(t);
  const profile = await loadProfile(storage);
  const certificate = new X509Certificate(profile.cert);
  assert.equal(certificate.checkHost('localhost', { subject: 'never' }), 'localhost');
  assert.deepEqual(certificate.keyUsage, ['1.3.6.1.5.5.7.3.1']);
  assert.ok(certificate.checkPrivateKey(createPrivateKey(profile.key)));
  assert.ok(certificate.verify(certificate.publicKey));
  assert.equal(certificate.ca, false);

  const settings = { ...profile, token: 'test-secret-token' };
  await saveProfile(settings, storage);
  assert.deepEqual(await loadProfile(storage), settings);

  const [file, ...others] = await readdir(storage.userData);
  assert.deepEqual(others, []);
  const persisted = await readFile(join(storage.userData, file), 'utf8');
  assert.equal(persisted.includes('test-secret-token'), false);
  assert.equal(persisted.includes('PRIVATE KEY'), false);
});

test('rejects insecure or unavailable keychain backends', async (t) => {
  const storage = await profileStorage(t);
  for (const backend of ['basic_text', 'unknown']) {
    storage.safeStorage.getSelectedStorageBackend = () => backend;
    await assert.rejects(loadProfile(storage), /keychain/i);
    await assert.rejects(saveProfile({}, storage), /keychain/i);
  }
  storage.safeStorage.getSelectedStorageBackend = () => 'gnome_libsecret';
  storage.safeStorage.isEncryptionAvailable = () => false;
  await assert.rejects(loadProfile(storage), /keychain/i);
  assert.deepEqual(await readdir(storage.userData), []);
});

test('preserves the encrypted profile when decrypting or parsing fails', async (t) => {
  const storage = await profileStorage(t);
  await loadProfile(storage);
  const [file] = await readdir(storage.userData);
  const path = join(storage.userData, file);
  const encrypted = await readFile(path);
  const decryptString = storage.safeStorage.decryptString;
  storage.safeStorage.decryptString = () => { throw new Error('test unlock error'); };
  await assert.rejects(loadProfile(storage), /keychain/i);
  assert.deepEqual(await readFile(path), encrypted);

  storage.safeStorage.decryptString = decryptString;
  const corrupted = storage.safeStorage.encryptString('{"cert":"invalid","key":"invalid"}');
  await writeFile(path, corrupted);
  await assert.rejects(loadProfile(storage), /profile/i);
  assert.deepEqual(await readFile(path), corrupted);
});

test('canonicalizes a single current desktop client certificate with its full fingerprint', async (t) => {
  const { generate } = await import('selfsigned');
  const attributes = [{ name: 'commonName', value: 'localhost' }];
  const options = {
    keyType: 'ec',
    notBeforeDate: new Date(Date.now() - 60_000),
    extensions: [
      { name: 'basicConstraints', cA: false, critical: true },
      { name: 'keyUsage', digitalSignature: true, critical: true },
      { name: 'extKeyUsage', clientAuth: true },
    ],
  };
  const pair = await generate(attributes, options);
  const certificate = new X509Certificate(pair.cert);
  const fingerprint = certificate.fingerprint256;
  assert.equal(validatePeer(pair.cert, fingerprint.toLowerCase()), certificate.toString());
  const storage = await profileStorage(t);
  const identity = await loadProfile(storage);
  const gmail = { clientId: 'test.apps.googleusercontent.com', refreshToken: 'test-private-refresh' };
  await assert.rejects(saveProfile({ ...identity, gmail }, storage), /grant/);
  const linked = { ...identity, token: 'br_test', peer: certificate.toString(), gmail };
  await saveProfile(linked, storage);
  assert.deepEqual((await loadProfile(storage)).gmail, gmail);
  assert.equal((await readFile(join(storage.userData, 'connector-profile.bin'))).includes(gmail.refreshToken), false);
  await saveProfile({ ...linked, gmail: undefined }, storage);
  assert.equal((await loadProfile(storage)).gmail, undefined);

  assert.equal(validatePeer(pair.cert, fingerprint.replaceAll(':', '')), certificate.toString());
  assert.throws(() => validatePeer(pair.cert, '00'.repeat(32)), /fingerprint/i);
  assert.throws(() => validatePeer(pair.cert, fingerprint.slice(1)), /fingerprint/i);
  assert.throws(() => validatePeer(pair.cert + pair.cert, fingerprint), /certificate/i);

  const expired = await generate(attributes, { ...options, notAfterDate: new Date(Date.now() - 30_000) });
  assert.throws(() => validatePeer(expired.cert, new X509Certificate(expired.cert).fingerprint256), /certificate/i);
  const server = await generate(attributes, { ...options, extensions: [{ name: 'extKeyUsage', serverAuth: true }] });
  assert.throws(() => validatePeer(server.cert, new X509Certificate(server.cert).fingerprint256), /certificate/i);
});
