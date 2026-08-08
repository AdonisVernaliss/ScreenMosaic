import { opaqueTokenSchema } from '../shared/protocol.js';

export function inviteTokenFromHash(hash: string): string | null {
  if (!hash.startsWith('#')) return null;

  const params = new URLSearchParams(hash.slice(1));
  const keys = [...params.keys()];
  if (keys.length !== 1 || keys[0] !== 'invite') return null;

  const token = opaqueTokenSchema.safeParse(params.get('invite') ?? '');
  return token.success ? token.data : null;
}

export function publicInviteUrl(token: string, origin: string): string {
  const parsedToken = opaqueTokenSchema.parse(token);
  return `${origin.trim().replace(/\/$/, '')}/#invite=${encodeURIComponent(parsedToken)}`;
}
