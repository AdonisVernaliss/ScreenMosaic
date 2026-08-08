export type SessionCookieKind = 'controller' | 'device';

export function cookieNames(_secure: boolean): Record<SessionCookieKind, string> {
  return _secure
    ? { controller: '__Host-sm-controller', device: '__Host-sm-device' }
    : { controller: 'sm-controller-dev', device: 'sm-device-dev' };
}

export function serializeSessionCookie(
  token: string,
  secure: boolean,
  maxAgeSeconds: number,
  kind: SessionCookieKind = 'controller'
): string {
  const attributes = [
    `${cookieNames(secure)[kind]}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
    'HttpOnly'
  ];
  if (secure) attributes.push('Secure');
  attributes.push('SameSite=Strict');
  return attributes.join('; ');
}

export function parseCookies(header: string | undefined): Record<string, string> {
  if (!header) return {};
  const cookies: Record<string, string> = {};
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 1) continue;
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      continue;
    }
  }
  return cookies;
}

export class SlidingWindowRateLimiter {
  private readonly entries = new Map<string, { times: number[]; windowMs: number }>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly maxKeys = 10_000
  ) {}

  consume(key: string, limit: number, windowMs: number): boolean {
    const now = this.now();
    if (!this.entries.has(key) && this.entries.size >= this.maxKeys) {
      this.prune(now);
      if (this.entries.size >= this.maxKeys) return false;
    }
    const recent = (this.entries.get(key)?.times ?? []).filter((time) => now - time < windowMs);
    if (recent.length >= limit) {
      this.entries.set(key, { times: recent, windowMs });
      return false;
    }
    recent.push(now);
    this.entries.set(key, { times: recent, windowMs });
    return true;
  }

  private prune(now: number): void {
    for (const [key, entry] of this.entries) {
      const recent = entry.times.filter((time) => now - time < entry.windowMs);
      if (recent.length === 0) this.entries.delete(key);
      else this.entries.set(key, { ...entry, times: recent });
    }
  }
}

export function validateRequestOrigin(
  origin: string | undefined,
  host: string | undefined,
  secure: boolean,
  allowedOrigins: string[]
): boolean {
  if (!origin || !host) return false;
  const normalizedOrigin = origin.replace(/\/$/, '');
  const requestOrigin = `${secure ? 'https' : 'http'}://${host}`;
  return (
    normalizedOrigin === requestOrigin ||
    allowedOrigins.some((candidate) => candidate.replace(/\/$/, '') === normalizedOrigin)
  );
}
