import { randomBytes } from 'node:crypto';
import {
  ROOM_CODE_LENGTH,
  type MosaicDevice,
  type PublicRoomState,
  type SceneName,
  type SceneState,
  type TileLayout,
  type Viewport
} from '../shared/protocol.js';
import { boundsForTiles } from '../shared/geometry.js';

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_EMPTY_TTL_MS = 15 * 60 * 1000;
const ROOM_MAX_AGE_MS = 8 * 60 * 60 * 1000;

interface StoredDevice extends MosaicDevice {
  socketId: string | null;
}

interface StoredRoom {
  code: string;
  ownerToken: string;
  controllerSocketId: string | null;
  devices: Map<string, StoredDevice>;
  scene: SceneState;
  createdAt: number;
  updatedAt: number;
  lastEmptyAt: number | null;
}

export class RoomStore {
  private readonly rooms = new Map<string, StoredRoom>();

  create(deviceId: string, viewport: Viewport, socketId: string, joinAsDisplay = true): StoredRoom {
    const now = Date.now();
    const code = this.createUniqueCode();
    const devices = new Map<string, StoredDevice>();
    if (joinAsDisplay)
      devices.set(deviceId, this.makeDevice(deviceId, viewport, 1, socketId, { x: 0, y: 0 }));
    const room: StoredRoom = {
      code,
      ownerToken: randomBytes(32).toString('hex'),
      controllerSocketId: socketId,
      devices,
      scene: { name: 'orb', running: false, startedAt: null, imageDataUrl: null },
      createdAt: now,
      updatedAt: now,
      lastEmptyAt: null
    };
    this.rooms.set(code, room);
    return room;
  }

  get(code: string): StoredRoom | null {
    return this.rooms.get(code) ?? null;
  }

  join(
    code: string,
    deviceId: string,
    viewport: Viewport,
    socketId: string,
    ownerToken?: string
  ): StoredRoom | null {
    const room = this.rooms.get(code);
    if (!room) return null;

    const isController = ownerToken === room.ownerToken;
    if (isController) room.controllerSocketId = socketId;

    const previous = room.devices.get(deviceId);
    if (previous) {
      previous.socketId = socketId;
      previous.connected = true;
      previous.viewport = viewport;
      previous.layout = { ...previous.layout, width: viewport.width, height: viewport.height };
      previous.lastSeenAt = Date.now();
    } else if (!isController) {
      const layouts = [...room.devices.values()].map((device) => device.layout);
      const bounds = boundsForTiles(layouts);
      const offset =
        layouts.length === 0 ? { x: 0, y: 0 } : { x: bounds.maxX + 24, y: bounds.minY };
      const device = this.makeDevice(deviceId, viewport, room.devices.size + 1, socketId, offset);
      room.devices.set(deviceId, device);
    }
    room.lastEmptyAt = null;
    this.touch(room);
    return room;
  }

  disconnect(code: string, deviceId: string, socketId: string): StoredRoom | null {
    const room = this.rooms.get(code);
    const device = room?.devices.get(deviceId);
    if (!room) return null;
    let changed = false;
    if (device?.socketId === socketId) {
      device.socketId = null;
      device.connected = false;
      device.lastSeenAt = Date.now();
      changed = true;
    }
    if (room.controllerSocketId === socketId) {
      room.controllerSocketId = null;
      changed = true;
    }
    if (!changed) return room;
    if (
      room.controllerSocketId === null &&
      ![...room.devices.values()].some((candidate) => candidate.connected)
    )
      room.lastEmptyAt = Date.now();
    this.touch(room);
    return room;
  }

  removeDevice(code: string, deviceId: string): StoredRoom | null {
    const room = this.rooms.get(code);
    if (!room || !room.devices.delete(deviceId)) return null;
    if (
      room.controllerSocketId === null &&
      ![...room.devices.values()].some((candidate) => candidate.connected)
    )
      room.lastEmptyAt = Date.now();
    this.touch(room);
    return room;
  }

  updateViewport(code: string, deviceId: string, viewport: Viewport): StoredRoom | null {
    const room = this.rooms.get(code);
    const device = room?.devices.get(deviceId);
    if (!room || !device) return null;
    device.viewport = viewport;
    device.layout = { ...device.layout, width: viewport.width, height: viewport.height };
    device.lastSeenAt = Date.now();
    this.touch(room);
    return room;
  }

  setLayouts(
    code: string,
    layouts: Array<{ deviceId: string; layout: TileLayout }>
  ): StoredRoom | null {
    const room = this.rooms.get(code);
    if (!room) return null;
    for (const { deviceId, layout } of layouts) {
      const device = room.devices.get(deviceId);
      if (!device) return null;
      device.layout = layout;
    }
    this.touch(room);
    return room;
  }

  setScene(
    code: string,
    name: SceneName,
    imageDataUrl: string | null | undefined
  ): StoredRoom | null {
    const room = this.rooms.get(code);
    if (!room) return null;
    room.scene.name = name;
    if (imageDataUrl !== undefined) room.scene.imageDataUrl = imageDataUrl;
    this.touch(room);
    return room;
  }

  setSceneRunning(code: string, running: boolean): StoredRoom | null {
    const room = this.rooms.get(code);
    if (!room) return null;
    room.scene.running = running;
    room.scene.startedAt = running ? Date.now() + 850 : null;
    this.touch(room);
    return room;
  }

  isOwner(room: StoredRoom, ownerToken: string): boolean {
    return room.ownerToken === ownerToken;
  }

  toPublic(room: StoredRoom): PublicRoomState {
    return {
      code: room.code,
      devices: [...room.devices.values()]
        .map((device): MosaicDevice => ({
          id: device.id,
          label: device.label,
          connected: device.connected,
          viewport: device.viewport,
          layout: device.layout,
          lastSeenAt: device.lastSeenAt
        }))
        .sort((a, b) => a.label.localeCompare(b.label)),
      scene: { ...room.scene },
      updatedAt: room.updatedAt
    };
  }

  cleanup(now = Date.now()): string[] {
    const expired: string[] = [];
    for (const [code, room] of this.rooms) {
      const emptyExpired = room.lastEmptyAt !== null && now - room.lastEmptyAt > ROOM_EMPTY_TTL_MS;
      const ageExpired = now - room.createdAt > ROOM_MAX_AGE_MS;
      if (emptyExpired || ageExpired) {
        this.rooms.delete(code);
        expired.push(code);
      }
    }
    return expired;
  }

  private makeDevice(
    id: string,
    viewport: Viewport,
    index: number,
    socketId: string,
    position: { x: number; y: number }
  ): StoredDevice {
    return {
      id,
      label: `Screen ${index}`,
      connected: true,
      viewport,
      layout: {
        x: position.x,
        y: position.y,
        width: viewport.width,
        height: viewport.height,
        rotation: 0
      },
      lastSeenAt: Date.now(),
      socketId
    };
  }

  private createUniqueCode(): string {
    let code = '';
    do {
      code = Array.from(
        { length: ROOM_CODE_LENGTH },
        () => ROOM_ALPHABET[randomBytes(1)[0] % ROOM_ALPHABET.length]
      ).join('');
    } while (this.rooms.has(code));
    return code;
  }

  private touch(room: StoredRoom): void {
    room.updatedAt = Date.now();
  }
}

export type { StoredRoom };
