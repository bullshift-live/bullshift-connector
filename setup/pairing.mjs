import { setTimeout as delay } from 'node:timers/promises';

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_REPLY_BYTES = 8192;
const MAX_SESSION_MS = 5 * 60_000;
const MIN_POLL_INTERVAL_MS = 250;
const MAX_CONSECUTIVE_NETWORK_FAILURES = 3;

const messages = {
  ORIGIN: 'Укажите адрес сервера HTTPS. Для локального сервера можно использовать HTTP с 127.0.0.1 или [::1].',
  NETWORK: 'Сервер привязки недоступен. Проверьте подключение и повторите попытку.',
  PROTOCOL: 'Сервер вернул неожиданный ответ. Проверьте адрес и версию сервера Bullshift и повторите попытку.',
  RATE_LIMIT: 'Слишком много запросов на привязку. Подождите минуту и повторите попытку.',
  EXPIRED: 'Срок действия кода истёк. Получите новый код привязки.',
  DELIVERED: 'Сервер уже выдал токен для этого кода. Удалите эту привязку в Bullshift и получите новый код.',
  LIMIT: 'Достигнут лимит устройств. Удалите неиспользуемое устройство в Bullshift и повторите попытку.',
  ABORTED: 'Привязка отменена.',
};

class PairingError extends Error {
  constructor(reason) {
    super(messages[reason]);
    this.code = `PAIRING_${reason}`;
  }
}

function pairingOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new PairingError('ORIGIN');
  }
  const loopback = ['127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
      url.href !== `${url.origin}/`) {
    throw new PairingError('ORIGIN');
  }
  return url.origin;
}

async function readJson(response) {
  if (!response.body) throw new PairingError('PROTOCOL');
  const bytes = Buffer.alloc(MAX_REPLY_BYTES);
  let offset = 0;
  for await (const chunk of response.body) {
    if (chunk.byteLength > bytes.length - offset) throw new PairingError('PROTOCOL');
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(bytes.toString('utf8', 0, offset));
  } catch {
    throw new PairingError('PROTOCOL');
  }
}

async function postJson(origin, action, body, signal, timeoutMs = REQUEST_TIMEOUT_MS) {
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetch(`${origin}/api/devices/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (response.ok) return await readJson(response);
    if (response.status === 409) {
      const error = await readJson(response);
      if (error?.code === 'device_limit_reached') throw new PairingError('LIMIT');
      throw new PairingError('PROTOCOL');
    }

    await response.body?.cancel();
    if (response.status === 429) throw new PairingError('RATE_LIMIT');
    if (response.status >= 500) throw new PairingError('NETWORK');
    if (action === 'pairing-status' && [404, 410].includes(response.status)) throw new PairingError('EXPIRED');
    throw new PairingError('PROTOCOL');
  } catch (error) {
    if (signal?.aborted) throw new PairingError('ABORTED');
    if (error instanceof PairingError) throw error;
    throw new PairingError('NETWORK');
  }
}

export async function pairAccount({ origin, signal, onCode }) {
  const base = pairingOrigin(origin);
  const offer = await postJson(base, 'pairing-codes', { relay_role: 'connector' }, signal);
  const { code, poll_token: pollToken, expires_at: expiresAt, poll_interval_ms: interval } = offer ?? {};
  const expiry = typeof expiresAt === 'string' ? Date.parse(expiresAt) : NaN;
  if (typeof code !== 'string' || !/^\d{8}$/.test(code) ||
      typeof pollToken !== 'string' || !/^pair_[A-Za-z0-9_-]{43}$/.test(pollToken) ||
      !Number.isFinite(expiry) || new Date(expiry).toISOString() !== expiresAt ||
      !Number.isSafeInteger(interval) || interval <= 0) {
    throw new PairingError('PROTOCOL');
  }
  const now = Date.now();
  if (expiry <= now) throw new PairingError('EXPIRED');
  if (signal?.aborted) throw new PairingError('ABORTED');
  onCode({ code, expiresAt });

  const deadline = Math.min(expiry, now + MAX_SESSION_MS);
  const pollInterval = Math.max(interval, MIN_POLL_INTERVAL_MS);
  let failures = 0;
  while (Date.now() < deadline) {
    try {
      await delay(Math.min(pollInterval, deadline - Date.now()), undefined, { signal });
    } catch {
      throw new PairingError('ABORTED');
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;

    let result;
    try {
      result = await postJson(base, 'pairing-status', { poll_token: pollToken }, signal, Math.min(remaining, REQUEST_TIMEOUT_MS));
    } catch (error) {
      if (error.code !== 'PAIRING_NETWORK' || ++failures >= MAX_CONSECUTIVE_NETWORK_FAILURES) throw error;
      continue;
    }

    if (signal?.aborted) throw new PairingError('ABORTED');
    if (result?.status === 'pending') {
      failures = 0;
      continue;
    }
    if (result?.status === 'delivered') throw new PairingError('DELIVERED');
    if (result?.status === 'paired' && result.device?.relay_role === 'connector' &&
        typeof result.device_token === 'string' && /^br_[A-Za-z0-9_-]{43}$/.test(result.device_token)) {
      return result.device_token;
    }
    throw new PairingError('PROTOCOL');
  }
  throw new PairingError('EXPIRED');
}
