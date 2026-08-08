import { describe, expect, it } from 'vitest';
import { inviteTokenFromHash, publicInviteUrl } from './session-state.js';

const token = 'A'.repeat(43);

describe('invite URL state', () => {
  it('reads a valid one-time invite only from the URL fragment', () => {
    expect(inviteTokenFromHash(`#invite=${token}`)).toBe(token);
    expect(inviteTokenFromHash(`?invite=${token}`)).toBeNull();
  });

  it('rejects malformed or additional fragment credentials', () => {
    expect(inviteTokenFromHash('#invite=short')).toBeNull();
    expect(inviteTokenFromHash(`#invite=${token}&ownerToken=secret`)).toBeNull();
  });

  it('builds QR invitations without query-string credentials', () => {
    const url = publicInviteUrl(token, 'https://mosaic.a-vernalis.com/');
    expect(url).toBe(`https://mosaic.a-vernalis.com/#invite=${token}`);
    expect(new URL(url).search).toBe('');
  });
});
