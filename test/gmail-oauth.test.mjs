import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { authorizeGmail, refreshGmailAccess, revokeGmail } from '../setup/gmail-oauth.mjs';

const browserFetch = globalThis.fetch;
const credentials = { clientId: 'desktop.apps.googleusercontent.com', clientSecret: 'desktop-secret' };
const scope = 'https://www.googleapis.com/auth/gmail.readonly';

test('exchanges a validated loopback code with PKCE and requests only Gmail read access', { timeout: 5000 }, async (t) => {
  let authorization;
  let callback;
  let browserReply;
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({
    refresh_token: 'refresh-token',
    scope,
  }));
  const refreshToken = await authorizeGmail({
    ...credentials,
    openExternal(url) {
      authorization = new URL(url);
      callback = new URL(authorization.searchParams.get('redirect_uri'));
      const returnUrl = new URL(callback);
      returnUrl.searchParams.set('state', authorization.searchParams.get('state'));
      returnUrl.searchParams.set('code', 'one-time-code');
      browserReply = browserFetch(returnUrl);
      return browserReply;
    },
  });

  assert.equal(refreshToken, 'refresh-token');
  assert.equal(authorization.origin + authorization.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(authorization.searchParams.get('client_id'), credentials.clientId);
  assert.equal(authorization.searchParams.has('client_secret'), false);
  assert.equal(authorization.searchParams.get('scope'), scope);
  assert.equal(authorization.searchParams.get('access_type'), 'offline');
  assert.equal(authorization.searchParams.get('prompt'), 'consent');
  assert.match(authorization.searchParams.get('state'), /^[\w-]{43}$/);
  assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(callback.protocol, 'http:');
  assert.equal(callback.hostname, '127.0.0.1');
  assert.ok(callback.port);
  assert.equal(request.mock.callCount(), 1);
  const [endpoint, options] = request.mock.calls[0].arguments;
  assert.equal(endpoint, 'https://oauth2.googleapis.com/token');
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'error');
  assert.equal(options.body.get('grant_type'), 'authorization_code');
  assert.equal(options.body.get('client_secret'), credentials.clientSecret);
  assert.equal(options.body.get('code'), 'one-time-code');
  assert.equal(options.body.get('redirect_uri'), callback.href);
  const verifier = options.body.get('code_verifier');
  assert.match(verifier, /^[\w-]{43}$/);
  assert.equal(authorization.searchParams.get('code_challenge'), createHash('sha256').update(verifier).digest('base64url'));
  const response = await browserReply;
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.doesNotMatch(await response.text(), /one-time-code|refresh-token/);
  await assert.rejects(browserFetch(callback), TypeError);
});

test('rejects mismatched and duplicate state, and handles a denied authorization', { timeout: 5000 }, async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => assert.fail('Unexpected token request'));
  for (const [mode, code] of [
    ['mismatch', 'GMAIL_OAUTH_FAILED'],
    ['duplicate', 'GMAIL_OAUTH_FAILED'],
    ['denied', 'GMAIL_ABORTED'],
  ]) {
    let callback;
    let browserReply;
    await assert.rejects(authorizeGmail({
      ...credentials,
      openExternal(url) {
        const request = new URL(url).searchParams;
        const state = request.get('state');
        callback = new URL(request.get('redirect_uri'));
        const returnUrl = new URL(callback);
        returnUrl.searchParams.set('state', mode === 'mismatch' ? 'wrong-state' : state);
        if (mode === 'duplicate') returnUrl.searchParams.append('state', state);
        if (mode === 'denied') returnUrl.searchParams.set('error', 'access_denied');
        else returnUrl.searchParams.set('code', 'unexpected-code');
        browserReply = browserFetch(returnUrl);
        return browserReply;
      },
    }), { code });
    const response = await browserReply;
    assert.equal(response.status, 400);
    assert.doesNotMatch(await response.text(), /unexpected-code|wrong-state|access_denied/);
    await assert.rejects(browserFetch(callback), TypeError);
  }
  assert.equal(request.mock.callCount(), 0);
});

test('closes the callback listener when the user aborts or the browser cannot open', { timeout: 5000 }, async () => {
  for (const abort of [true, false]) {
    const controller = new AbortController();
    let callback;
    await assert.rejects(authorizeGmail({
      ...credentials,
      signal: controller.signal,
      openExternal(url) {
        callback = new URL(url).searchParams.get('redirect_uri');
        if (abort) controller.abort(new Error('private reason'));
        else throw new Error('private reason');
      },
    }), (error) => {
      assert.equal(error.code, abort ? 'GMAIL_ABORTED' : 'GMAIL_OAUTH_FAILED');
      assert.doesNotMatch(error.message, /private reason/);
      return true;
    });
    await assert.rejects(browserFetch(callback), TypeError);
  }
});

test('closes the callback listener when the browser never returns a code', { timeout: 5000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let callback;
  await assert.rejects(authorizeGmail({
    ...credentials,
    openExternal(url) {
      callback = new URL(url).searchParams.get('redirect_uri');
      t.mock.timers.tick(5 * 60_000);
    },
  }), { code: 'GMAIL_TIMEOUT' });
  await assert.rejects(browserFetch(callback), TypeError);
});

test('refreshes an access token and filters Google error details', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({ access_token: 'access-token' }));
  const options = { ...credentials, refreshToken: 'refresh-token' };
  assert.equal(await refreshGmailAccess(options), 'access-token');
  const [endpoint, fetchOptions] = request.mock.calls[0].arguments;
  assert.equal(endpoint, 'https://oauth2.googleapis.com/token');
  assert.equal(fetchOptions.redirect, 'error');
  assert.deepEqual(Object.fromEntries(fetchOptions.body), {
    client_id: credentials.clientId,
    client_secret: credentials.clientSecret,
    refresh_token: 'refresh-token',
    grant_type: 'refresh_token',
  });
  request.mock.mockImplementation(async () => Response.json({
    error: 'invalid_grant',
    error_description: 'private details with refresh-token',
  }, { status: 400 }));
  await assert.rejects(refreshGmailAccess(options), (error) => {
    assert.equal(error.code, 'GMAIL_AUTH_REQUIRED');
    assert.doesNotMatch(error.message, /private details|refresh-token/);
    return true;
  });
  request.mock.mockImplementation(async () => Response.json({
    access_token: 'access-token',
    scope: `${scope} https://mail.google.com/`,
  }));
  await assert.rejects(refreshGmailAccess(options), { code: 'GMAIL_AUTH_REQUIRED' });
});

test('revokes the refresh token in a POST body and refuses redirects', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => new Response(null));
  await revokeGmail('refresh-token');
  const [endpoint, options] = request.mock.calls[0].arguments;
  assert.equal(endpoint, 'https://oauth2.googleapis.com/revoke');
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'error');
  assert.deepEqual(Object.fromEntries(options.body), { token: 'refresh-token' });
});
