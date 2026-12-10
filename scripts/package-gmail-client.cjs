const { writeFile } = require('node:fs/promises');
const { join } = require('node:path');

module.exports = async ({ appOutDir, packager }) => {
  const { readGmailClient } = await import('../setup/gmail-client.mjs');
  const source = process.env.BULLSHIFT_GMAIL_DESKTOP_CLIENT_FILE || join(__dirname, '../setup/gmail-desktop-client.json');
  const client = await readGmailClient(source);
  if (!client) {
    if (process.env.BULLSHIFT_GMAIL_DESKTOP_CLIENT_FILE) throw new Error('Google Desktop OAuth client file was not found.');
    return;
  }
  // Ship only the two installed-app values, never the source JSON or unrelated credentials.
  await writeFile(join(packager.getResourcesDir(appOutDir), 'gmail-desktop-client.json'),
    JSON.stringify({ installed: { client_id: client.clientId, client_secret: client.clientSecret } }));
};
