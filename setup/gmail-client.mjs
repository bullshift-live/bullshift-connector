import { readFile } from 'node:fs/promises';

export async function readGmailClient(path) {
  let json;
  try {
    json = await readFile(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
  const { installed, web } = JSON.parse(json);
  if (web || typeof installed?.client_id !== 'string' ||
      !/^[a-zA-Z0-9._-]+\.apps\.googleusercontent\.com$/.test(installed.client_id) ||
      typeof installed.client_secret !== 'string' || !installed.client_secret.trim()) {
    throw new Error('Expected Google OAuth JSON for a Desktop app.');
  }
  return { clientId: installed.client_id, clientSecret: installed.client_secret };
}
