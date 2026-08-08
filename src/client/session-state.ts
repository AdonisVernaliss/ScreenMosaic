import { roomCodeSchema } from '../shared/protocol.js';

export const LAST_ROOM_STORAGE_KEY = 'screenmosaic.last-room';

export function roomCodeToResume(search: string, storedRoom: string | null): string | null {
  const explicit = roomCodeSchema.safeParse(new URLSearchParams(search).get('room') ?? '');
  if (explicit.success) return explicit.data;
  const remembered = roomCodeSchema.safeParse(storedRoom ?? '');
  return remembered.success ? remembered.data : null;
}
