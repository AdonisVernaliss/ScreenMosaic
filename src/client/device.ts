import type { Viewport } from '../shared/protocol';

const DEVICE_ID_KEY = 'screenmosaic.device-id';

export function getDeviceId(): string {
  const existing = window.localStorage.getItem(DEVICE_ID_KEY);
  if (existing) return existing;
  const id = crypto.randomUUID();
  window.localStorage.setItem(DEVICE_ID_KEY, id);
  return id;
}

export function readViewport(): Viewport {
  const width = Math.max(1, Math.round(window.innerWidth));
  const height = Math.max(1, Math.round(window.innerHeight));
  return {
    width,
    height,
    dpr: Math.min(8, Math.max(1, window.devicePixelRatio || 1)),
    orientation: width >= height ? 'landscape' : 'portrait'
  };
}

export function publicRoomUrl(code: string): string {
  const configured = import.meta.env.VITE_PUBLIC_URL?.trim();
  const origin = configured ? configured.replace(/\/$/, '') : window.location.origin;
  return `${origin}/?room=${encodeURIComponent(code)}`;
}
