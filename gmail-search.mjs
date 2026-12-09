const MESSAGES_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
const MAX_MESSAGES = 5;
const MAX_ATTACHMENTS = 3;
const MAX_SUBJECT_LENGTH = 240;
const MAX_FILENAME_LENGTH = 80;
const MAX_RESPONSE_BYTES = 256 * 1024;

// shortcut: the fields selector covers eight nested MIME levels, extend if deeper attachments are needed.
const FILENAME_FIELDS = 'parts(filename,'.repeat(7) + 'parts(filename)' + ')'.repeat(7);
const MESSAGE_FIELDS = `internalDate,payload(headers(name,value),filename,${FILENAME_FIELDS})`;

async function readJson(response) {
  if (!response.body) throw new Error('Empty Gmail response');
  const bytes = Buffer.alloc(MAX_RESPONSE_BYTES);
  let offset = 0;
  for await (const chunk of response.body) {
    if (chunk.byteLength > bytes.length - offset) throw new Error('Gmail response is too large');
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(bytes.toString('utf8', 0, offset));
}

async function gmailGet(url, accessToken, signal, isSearch = false) {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
    redirect: 'error',
    signal,
  });
  if (response.ok) return readJson(response);

  let code = 'GMAIL_UNAVAILABLE';
  if (response.status === 401) code = 'GMAIL_AUTH_REQUIRED';
  if (response.status === 400 && isSearch) code = 'INVALID_QUERY';
  if (response.status === 403) {
    const body = await readJson(response).catch(() => undefined);
    const reasons = body?.error?.errors;
    const details = body?.error?.details;
    if ((Array.isArray(reasons) && reasons.some(item => item?.reason === 'insufficientPermissions')) ||
        (Array.isArray(details) && details.some(item => item?.reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT'))) {
      code = 'GMAIL_AUTH_REQUIRED';
    }
  } else {
    await response.body?.cancel().catch(() => {});
  }
  throw Object.assign(new Error(code), { code });
}

function collectFilenames(part, filenames) {
  if (!part || typeof part !== 'object' || Array.isArray(part) ||
      (part.filename !== undefined && typeof part.filename !== 'string') ||
      (part.parts !== undefined && !Array.isArray(part.parts))) throw new Error('Invalid Gmail MIME part');
  if (part.filename) {
    filenames.push(part.filename.slice(0, MAX_FILENAME_LENGTH));
  }
  for (const child of part?.parts ?? []) {
    if (filenames.length === MAX_ATTACHMENTS) break;
    collectFilenames(child, filenames);
  }
}

export async function searchGmail(query, accessToken, signal) {
  if (!accessToken) {
    throw Object.assign(new Error('GMAIL_AUTH_REQUIRED'), { code: 'GMAIL_AUTH_REQUIRED' });
  }

  const listUrl = new URL(MESSAGES_URL);
  listUrl.search = new URLSearchParams({ q: query, maxResults: String(MAX_MESSAGES), fields: 'messages(id)' });
  const list = await gmailGet(listUrl, accessToken, signal, true);
  if (!list || typeof list !== 'object' || Array.isArray(list) ||
      (list.messages !== undefined && !Array.isArray(list.messages))) throw new Error('Invalid Gmail message list');
  return {
    messages: await Promise.all((list.messages ?? []).slice(0, MAX_MESSAGES).map(async message => {
      const id = message?.id;
      if (typeof id !== 'string' || !id || id === '.' || id === '..') throw new Error('Invalid Gmail message ID');
      const messageUrl = new URL(`${MESSAGES_URL}/${encodeURIComponent(id)}`);
      messageUrl.search = new URLSearchParams({ format: 'full', fields: MESSAGE_FIELDS });
      const { internalDate, payload } = await gmailGet(messageUrl, accessToken, signal);
      if (typeof internalDate !== 'string' || !/^-?\d+$/.test(internalDate)) throw new Error('Invalid Gmail message date');
      const date = new Date(Number(internalDate)).toISOString();
      const { headers = [] } = payload ?? {};
      if (!Array.isArray(headers) || headers.some(header => typeof header?.name !== 'string' ||
          (header.value !== undefined && typeof header.value !== 'string'))) throw new Error('Invalid Gmail headers');
      const subject = (headers.find(header => header.name.toLowerCase() === 'subject')?.value ?? '').slice(0, MAX_SUBJECT_LENGTH);
      const attachments = [];
      if (payload !== undefined) collectFilenames(payload, attachments);
      return { date, subject, attachments };
    })),
  };
}
