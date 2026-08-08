import { describe, expect, it } from 'vitest';
import { roomCodeToResume } from './session-state.js';

describe('room resume selection', () => {
  it('keeps an explicit room link ahead of the last local room', () => {
    expect(roomCodeToResume('?room=BC2D3E', 'FG4H5J')).toBe('BC2D3E');
  });

  it('uses the remembered room when returning to the home address', () => {
    expect(roomCodeToResume('', 'BC2D3E')).toBe('BC2D3E');
  });

  it('does not attempt to resume malformed stored data', () => {
    expect(roomCodeToResume('', 'not-a-room')).toBeNull();
  });
});
