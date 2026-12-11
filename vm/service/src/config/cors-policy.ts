function httpOrigins(value: string): string[] {
  return [...new Set(value.split(",").map(item => item.trim()).filter(item => {
    try {
      const url = new URL(item);
      return (url.protocol === "https:" || url.protocol === "http:") && url.origin === item;
    } catch {
      return false;
    }
  }))];
}

export function corsPolicy(env: NodeJS.ProcessEnv) {
  const browserOrigins = httpOrigins(env.CORS_ORIGINS || "http://localhost:5173,http://127.0.0.1:5173");
  // Development WebView origins are API clients. OAuth destinations use browser origins.
  const apiOrigins = env.NODE_ENV === "development"
    ? [...new Set([...browserOrigins, ...httpOrigins(env.EVEN_HUB_DEV_ORIGINS ?? "")])]
    : browserOrigins;
  return { browserOrigins, apiOrigins };
}
