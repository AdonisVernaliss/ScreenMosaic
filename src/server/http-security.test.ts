import { describe, expect, it } from 'vitest';
import {
  SlidingWindowRateLimiter,
  cookieNames,
  parseCookies,
  serializeSessionCookie,
  validateRequestOrigin
} from './http-security.js';

describe('HTTP session security', () => {
  it('uses host-prefixed secure HttpOnly cookies for HTTPS', () => {
    expect(cookieNames(true)).toEqual({
      controller: '__Host-sm-controller',
      device: '__Host-sm-device'
    });
    expect(serializeSessionCookie('controller-token', true, 3600)).toBe(
      '__Host-sm-controller=controller-token; Path=/; Max-Age=3600; HttpOnly; Secure; SameSite=Strict'
    );
  });

  it('keeps local HTTP development usable without weakening production cookie names', () => {
    expect(cookieNames(false)).toEqual({
      controller: 'sm-controller-dev',
      device: 'sm-device-dev'
    });
    expect(serializeSessionCookie('device-token', false, 120, 'device')).toBe(
      'sm-device-dev=device-token; Path=/; Max-Age=120; HttpOnly; SameSite=Strict'
    );
  });

  it('parses only cookie pairs and safely decodes valid values', () => {
    expect(parseCookies('theme=dark; __Host-sm-controller=abc%2F123; malformed')).toEqual({
      theme: 'dark',
      '__Host-sm-controller': 'abc/123'
    });
  });

  it('shares rate limits by caller key instead of socket identity', () => {
    let now = 10_000;
    const limiter = new SlidingWindowRateLimiter(() => now);

    expect(limiter.consume('create:203.0.113.9', 2, 1_000)).toBe(true);
    expect(limiter.consume('create:203.0.113.9', 2, 1_000)).toBe(true);
    expect(limiter.consume('create:203.0.113.9', 2, 1_000)).toBe(false);
    expect(limiter.consume('create:203.0.113.10', 2, 1_000)).toBe(true);
    now += 1_001;
    expect(limiter.consume('create:203.0.113.9', 2, 1_000)).toBe(true);
  });

  it('bounds unique limiter keys and frees expired entries', () => {
    let now = 20_000;
    const limiter = new SlidingWindowRateLimiter(() => now, 2);

    expect(limiter.consume('join:one', 2, 1_000)).toBe(true);
    expect(limiter.consume('join:two', 2, 1_000)).toBe(true);
    expect(limiter.consume('join:three', 2, 1_000)).toBe(false);
    now += 1_001;
    expect(limiter.consume('join:three', 2, 1_000)).toBe(true);
  });

  it('accepts only the request origin or an explicit allowlist entry', () => {
    expect(
      validateRequestOrigin('https://mosaic.a-vernalis.com', 'mosaic.a-vernalis.com', true, [])
    ).toBe(true);
    expect(validateRequestOrigin('https://evil.example', 'mosaic.a-vernalis.com', true, [])).toBe(
      false
    );
    expect(
      validateRequestOrigin('https://preview.example', 'mosaic.a-vernalis.com', true, [
        'https://preview.example'
      ])
    ).toBe(true);
  });
});
