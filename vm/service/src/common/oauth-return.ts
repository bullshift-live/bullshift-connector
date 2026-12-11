import type { Response } from "express";

function allowedReturn(value: unknown, origins: readonly string[], callback: URL): URL | undefined {
  if (typeof value !== "string" || value.length > 2048) return;
  try {
    const url = new URL(value);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password &&
        (url.origin === callback.origin || origins.includes(url.origin))) return url;
  } catch { /* Invalid URL */ }
}

const validState = /^[A-Za-z0-9_-]{43}$/;

export function returnToWorkspace(response: Response, state: unknown, uri: string | undefined, origins: readonly string[]) {
  if (!uri || typeof state !== "string" || !validState.test(state)) return false;
  const key = "oauth_return_" + state;
  const raw = response.req?.headers.cookie?.split(";").map(part => part.trim()).find(part => part.startsWith(key + "="));
  if (!raw) return false;
  let cookie: string;
  try { cookie = decodeURIComponent(raw.slice(key.length + 1)); } catch { return false; }
  const callback = new URL(uri);
  const destination = allowedReturn(cookie, origins, callback);
  if (!destination) return false;
  response.clearCookie(key, { path: callback.pathname });
  response.redirect(303, destination.href);
  return true;
}
