import { afterEach, describe, expect, it, vi } from 'vitest';
import { postSession } from './session-api.js';

describe('session API client', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses a same-origin credentialed JSON request', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, data: { created: true } }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' }
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(postSession('/api/rooms', { mode: 'private' })).resolves.toEqual({
      created: true
    });
    expect(fetchMock).toHaveBeenCalledWith('/api/rooms', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'private' })
    });
  });

  it('surfaces the server error without exposing the response envelope', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ ok: false, error: 'Invitation expired.' }), {
          status: 410,
          headers: { 'Content-Type': 'application/json' }
        })
      )
    );

    await expect(postSession('/api/invites/exchange', {})).rejects.toThrow('Invitation expired.');
  });
});
