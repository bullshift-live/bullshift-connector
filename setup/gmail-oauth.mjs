import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const LOOPBACK = '127.0.0.1';
const CALLBACK_TIMEOUT_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_REPLY_BYTES = 8192;

const messages = {
  AUTH_REQUIRED: 'Подключите Gmail заново.',
  ABORTED: 'Подключение Gmail отменено.',
  TIMEOUT: 'Время ожидания подключения Gmail истекло.',
  OAUTH_CONFIG: 'Настройте реквизиты OAuth для подключения Gmail.',
  OAUTH_FAILED: 'Не удалось завершить подключение к Google. Повторите попытку.',
};

class GmailOAuthError extends Error {
  constructor(reason) {
    super(messages[reason]);
    this.code = `GMAIL_${reason}`;
  }
}

function validToken(value) {
  return typeof value === 'string' && /^[!-~]+$/.test(value);
}

function clientParams(clientId, clientSecret) {
  if (!validToken(clientId) || !validToken(clientSecret)) throw new GmailOAuthError('OAUTH_CONFIG');
  return { client_id: clientId, client_secret: clientSecret };
}

function listenForCode({ clientId, verifier, openExternal, signal }) {
  if (signal?.aborted) throw new GmailOAuthError('ABORTED');
  const state = randomBytes(32).toString('base64url');
  const expectedState = Buffer.from(state);
  const server = createServer();
  let abort;
  let timeout;
  let redirectUri;
  const result = new Promise((resolve, reject) => {
    abort = () => reject(new GmailOAuthError('ABORTED'));
    signal?.addEventListener('abort', abort, { once: true });
    timeout = setTimeout(() => reject(new GmailOAuthError('TIMEOUT')), CALLBACK_TIMEOUT_MS);
    server.on('error', () => reject(new GmailOAuthError('OAUTH_FAILED')));
    server.on('request', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('Referrer-Policy', 'no-referrer');
      response.setHeader('Content-Type', 'text/plain; charset=utf-8');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader('Connection', 'close');
      if (request.method !== 'GET' || request.headers.host !== redirectUri?.host ||
          (request.url !== '/' && !request.url?.startsWith('/?'))) {
        response.writeHead(404).end();
        return;
      }

      const params = new URLSearchParams(request.url.slice(2));
      const states = params.getAll('state');
      const receivedState = Buffer.from(states[0] ?? '');
      const validState = states.length === 1 && receivedState.length === expectedState.length &&
        timingSafeEqual(receivedState, expectedState);
      const codes = params.getAll('code');
      const errors = params.getAll('error');
      if (validState && errors.length === 0 && codes.length === 1 && validToken(codes[0])) {
        response.writeHead(200).end('Ответ Google получен. Вернитесь в Bullshift.', () => {
          resolve({ code: codes[0], redirectUri: redirectUri.href });
        });
        return;
      }
      const denied = validState && codes.length === 0 && errors.length === 1 && errors[0] === 'access_denied';
      response.writeHead(400).end('Подключение Gmail не завершено. Вернитесь в Bullshift.', () => {
        reject(new GmailOAuthError(denied ? 'ABORTED' : 'OAUTH_FAILED'));
      });
    });
    server.listen(0, LOOPBACK, async () => {
      try {
        redirectUri = new URL(`http://${LOOPBACK}:${server.address().port}/`);
        const url = new URL(GOOGLE_AUTH_URL);
        url.search = new URLSearchParams({
          client_id: clientId,
          redirect_uri: redirectUri.href,
          response_type: 'code',
          scope: GMAIL_SCOPE,
          access_type: 'offline',
          prompt: 'consent',
          state,
          code_challenge_method: 'S256',
          code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        }).toString();
        await openExternal(url.href);
      } catch {
        reject(new GmailOAuthError('OAUTH_FAILED'));
      }
    });
  });

  return result.finally(() => {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
    server.close();
    server.closeAllConnections();
  });
}

async function postGoogle(url, params, signal, handleResponse) {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  try {
    if (signal?.aborted) throw new GmailOAuthError('ABORTED');
    const response = await fetch(url, {
      method: 'POST',
      body: new URLSearchParams(params),
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    return await handleResponse(response);
  } catch (error) {
    if (signal?.aborted) throw new GmailOAuthError('ABORTED');
    if (error instanceof GmailOAuthError) throw error;
    throw new GmailOAuthError('OAUTH_FAILED');
  }
}

async function readJson(response) {
  if (!response.body) throw new GmailOAuthError('OAUTH_FAILED');
  const bytes = Buffer.alloc(MAX_REPLY_BYTES);
  let offset = 0;
  for await (const chunk of response.body) {
    if (chunk.byteLength > bytes.length - offset) throw new GmailOAuthError('OAUTH_FAILED');
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(bytes.toString('utf8', 0, offset));
}

function requestToken(params, field, signal) {
  return postGoogle(GOOGLE_TOKEN_URL, params, signal, async (response) => {
    if (!response.ok && response.status !== 400) {
      await response.body?.cancel();
      throw new GmailOAuthError('OAUTH_FAILED');
    }
    const data = await readJson(response);
    if (!response.ok) throw new GmailOAuthError(data?.error === 'invalid_grant' ? 'AUTH_REQUIRED' : 'OAUTH_FAILED');
    if (data?.scope !== undefined && data.scope !== GMAIL_SCOPE) throw new GmailOAuthError('AUTH_REQUIRED');
    if (!validToken(data?.[field])) throw new GmailOAuthError('OAUTH_FAILED');
    return data[field];
  });
}

export async function authorizeGmail({ clientId, clientSecret, openExternal, signal }) {
  const credentials = clientParams(clientId, clientSecret);
  const verifier = randomBytes(32).toString('base64url');
  const { code, redirectUri } = await listenForCode({ clientId, verifier, openExternal, signal });
  return requestToken({
    ...credentials,
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
  }, 'refresh_token', signal);
}

export async function refreshGmailAccess({ clientId, clientSecret, refreshToken, signal }) {
  const credentials = clientParams(clientId, clientSecret);
  if (!validToken(refreshToken)) throw new GmailOAuthError('AUTH_REQUIRED');
  return requestToken({
    ...credentials,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  }, 'access_token', signal);
}

export async function revokeGmail(refreshToken, signal) {
  if (!validToken(refreshToken)) throw new GmailOAuthError('AUTH_REQUIRED');
  await postGoogle(GOOGLE_REVOKE_URL, { token: refreshToken }, signal, async (response) => {
    await response.body?.cancel();
    if (!response.ok) throw new GmailOAuthError('OAUTH_FAILED');
  });
}
