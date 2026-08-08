import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  ROOM_CODE_LENGTH,
  type ControllerRoomState,
  type MosaicDevice,
  type PendingDeviceSummary,
  type PublicRoomState,
  type RoomMode,
  type SceneName,
  type SceneState,
  type TileLayout,
  type Viewport
} from '../shared/protocol.js';
import { boundsForTiles } from '../shared/geometry.js';

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const DEFAULT_ROOM_EMPTY_TTL_MS = 15 * 60 * 1000;
const DEFAULT_ROOM_MAX_AGE_MS = 8 * 60 * 60 * 1000;
const DEFAULT_INVITE_TTL_MS = 2 * 60 * 1000;
const DEFAULT_PENDING_TTL_MS = 5 * 60 * 1000;
const DEFAULT_MAX_ROOMS = 64;
const DEFAULT_MAX_DEVICES_PER_ROOM = 24;
const DEFAULT_MAX_PENDING_PER_ROOM = 24;

interface StoredDevice extends MosaicDevice {
  socketId: string | null;
  sessionId: string | null;
}

interface ControllerSession {
  id: string;
  roomId: string;
  expiresAt: number;
}

interface DeviceSession {
  id: string;
  roomId: string;
  deviceId: string;
  status: 'pending' | 'active';
  pairingCode: string;
  source: 'invite' | 'code' | 'controller';
  createdAt: number;
  expiresAt: number;
  viewport: Viewport;
}

interface StoredInvite {
  id: string;
  roomId: string;
  expiresAt: number;
  remainingUses: number;
}

interface StoredRoom {
  id: string;
  code: string;
  mode: RoomMode;
  controllerSocketId: string | null;
  devices: Map<string, StoredDevice>;
  pendingDevices: Map<string, DeviceSession>;
  scene: SceneState;
  createdAt: number;
  updatedAt: number;
  lastEmptyAt: number | null;
}

interface RoomStoreOptions {
  now?: () => number;
  inviteTtlMs?: number;
  pendingTtlMs?: number;
  roomEmptyTtlMs?: number;
  roomMaxAgeMs?: number;
  maxRooms?: number;
  maxDevicesPerRoom?: number;
  maxPendingPerRoom?: number;
}

interface CreateRoomInput {
  mode: RoomMode;
  viewport: Viewport;
  joinAsDisplay: boolean;
}

interface CreatedRoom {
  room: StoredRoom;
  controllerToken: string;
  deviceToken: string | null;
}

interface PendingJoin {
  room: StoredRoom;
  pending: DeviceSession;
  deviceToken: string;
}

interface ResolvedController {
  room: StoredRoom;
  session: ControllerSession;
}

interface ResolvedDevice {
  room: StoredRoom;
  session: DeviceSession;
  device: StoredDevice | null;
}

export class RoomStore {
  private readonly rooms = new Map<string, StoredRoom>();
  private readonly roomIdsByCode = new Map<string, string>();
  private readonly controllerSessions = new Map<string, ControllerSession>();
  private readonly deviceSessions = new Map<string, DeviceSession>();
  private readonly invites = new Map<string, StoredInvite>();
  private readonly now: () => number;
  private readonly inviteTtlMs: number;
  private readonly pendingTtlMs: number;
  private readonly roomEmptyTtlMs: number;
  private readonly roomMaxAgeMs: number;
  private readonly maxRooms: number;
  private readonly maxDevicesPerRoom: number;
  private readonly maxPendingPerRoom: number;

  constructor(options: RoomStoreOptions = {}) {
    this.now = options.now ?? Date.now;
    this.inviteTtlMs = options.inviteTtlMs ?? DEFAULT_INVITE_TTL_MS;
    this.pendingTtlMs = options.pendingTtlMs ?? DEFAULT_PENDING_TTL_MS;
    this.roomEmptyTtlMs = options.roomEmptyTtlMs ?? DEFAULT_ROOM_EMPTY_TTL_MS;
    this.roomMaxAgeMs = options.roomMaxAgeMs ?? DEFAULT_ROOM_MAX_AGE_MS;
    this.maxRooms = options.maxRooms ?? DEFAULT_MAX_ROOMS;
    this.maxDevicesPerRoom = options.maxDevicesPerRoom ?? DEFAULT_MAX_DEVICES_PER_ROOM;
    this.maxPendingPerRoom = options.maxPendingPerRoom ?? DEFAULT_MAX_PENDING_PER_ROOM;
  }

  createRoom(input: CreateRoomInput): CreatedRoom {
    this.cleanup();
    if (this.rooms.size >= this.maxRooms) throw new Error('Room capacity reached.');

    const now = this.now();
    const room: StoredRoom = {
      id: randomToken(16),
      code: this.createUniqueCode(),
      mode: input.mode,
      controllerSocketId: null,
      devices: new Map(),
      pendingDevices: new Map(),
      scene: { name: 'orb', running: false, startedAt: null, imageDataUrl: null },
      createdAt: now,
      updatedAt: now,
      lastEmptyAt: null
    };

    const controllerToken = randomToken(32);
    this.controllerSessions.set(tokenDigest(controllerToken), {
      id: randomToken(16),
      roomId: room.id,
      expiresAt: now + this.roomMaxAgeMs
    });

    let deviceToken: string | null = null;
    if (input.joinAsDisplay) {
      const created = this.createDeviceSession(room, input.viewport, 'controller', 'active');
      deviceToken = created.token;
      this.activateDevice(room, created.session);
    }

    this.rooms.set(room.id, room);
    this.roomIdsByCode.set(room.code, room.id);
    return { room, controllerToken, deviceToken };
  }

  createInvite(roomId: string): { token: string; expiresAt: number } | null {
    const room = this.rooms.get(roomId);
    if (!room || this.isRoomExpired(room)) return null;
    for (const [digest, invite] of this.invites)
      if (invite.roomId === roomId) this.invites.delete(digest);
    const token = randomToken(32);
    const expiresAt = this.now() + this.inviteTtlMs;
    this.invites.set(tokenDigest(token), {
      id: randomToken(16),
      roomId,
      expiresAt,
      remainingUses: 1
    });
    return { token, expiresAt };
  }

  redeemInvite(token: string, viewport: Viewport): PendingJoin | null {
    const digest = tokenDigest(token);
    const invite = this.invites.get(digest);
    if (!invite || invite.expiresAt <= this.now() || invite.remainingUses < 1) {
      this.invites.delete(digest);
      return null;
    }
    const room = this.rooms.get(invite.roomId);
    if (!room || !this.canAcceptPending(room)) return null;

    invite.remainingUses -= 1;
    if (invite.remainingUses === 0) this.invites.delete(digest);
    return this.createPendingJoin(room, viewport, 'invite');
  }

  requestJoinByCode(code: string, viewport: Viewport): PendingJoin | null {
    const roomId = this.roomIdsByCode.get(code.toUpperCase());
    const room = roomId ? this.rooms.get(roomId) : null;
    if (!room || !this.canAcceptPending(room)) return null;
    return this.createPendingJoin(room, viewport, 'code');
  }

  approvePending(
    roomId: string,
    pendingId: string
  ): { room: StoredRoom; session: DeviceSession } | null {
    const room = this.rooms.get(roomId);
    const pending = room?.pendingDevices.get(pendingId);
    if (!room || !pending || room.devices.size >= this.maxDevicesPerRoom) return null;
    if (pending.expiresAt <= this.now()) {
      room.pendingDevices.delete(pendingId);
      this.deleteDeviceSession(pending.id);
      return null;
    }
    room.pendingDevices.delete(pendingId);
    pending.status = 'active';
    pending.expiresAt = room.createdAt + this.roomMaxAgeMs;
    this.activateDevice(room, pending);
    this.touch(room);
    return { room, session: pending };
  }

  denyPending(roomId: string, pendingId: string): DeviceSession | null {
    const room = this.rooms.get(roomId);
    const pending = room?.pendingDevices.get(pendingId);
    if (!room || !pending) return null;
    room.pendingDevices.delete(pendingId);
    this.deleteDeviceSession(pending.id);
    this.touch(room);
    return pending;
  }

  resolveController(token: string | undefined): ResolvedController | null {
    if (!token) return null;
    const session = this.controllerSessions.get(tokenDigest(token));
    if (!session || session.expiresAt <= this.now()) return null;
    const room = this.rooms.get(session.roomId);
    return room && !this.isRoomExpired(room) ? { room, session } : null;
  }

  resolveDevice(token: string | undefined): ResolvedDevice | null {
    if (!token) return null;
    const digest = tokenDigest(token);
    const session = this.deviceSessions.get(digest);
    if (!session) return null;
    const room = this.rooms.get(session.roomId);
    if (session.expiresAt <= this.now()) {
      room?.pendingDevices.delete(session.id);
      this.deviceSessions.delete(digest);
      return null;
    }
    if (!room || this.isRoomExpired(room)) return null;
    return { room, session, device: room.devices.get(session.deviceId) ?? null };
  }

  connectDevice(token: string, socketId: string, viewport: Viewport): ResolvedDevice | null {
    const resolved = this.resolveDevice(token);
    if (!resolved || resolved.session.status !== 'active' || !resolved.device) return resolved;
    resolved.device.socketId = socketId;
    resolved.device.connected = true;
    resolved.device.viewport = viewport;
    resolved.device.layout = {
      ...resolved.device.layout,
      width: viewport.width,
      height: viewport.height
    };
    resolved.device.lastSeenAt = this.now();
    resolved.room.lastEmptyAt = null;
    this.touch(resolved.room);
    return resolved;
  }

  connectController(token: string, socketId: string): ResolvedController | null {
    const resolved = this.resolveController(token);
    if (!resolved) return null;
    resolved.room.controllerSocketId = socketId;
    resolved.room.lastEmptyAt = null;
    this.touch(resolved.room);
    return resolved;
  }

  hasControllerSession(roomId: string, sessionId: string): boolean {
    for (const session of this.controllerSessions.values())
      if (session.id === sessionId && session.roomId === roomId && session.expiresAt > this.now())
        return true;
    return false;
  }

  hasActiveDeviceSession(roomId: string, sessionId: string, deviceId: string): boolean {
    for (const session of this.deviceSessions.values())
      if (
        session.id === sessionId &&
        session.roomId === roomId &&
        session.deviceId === deviceId &&
        session.status === 'active' &&
        session.expiresAt > this.now()
      )
        return true;
    return false;
  }

  disconnectAccess(
    roomId: string,
    socketId: string,
    deviceId: string | null,
    controller: boolean
  ): StoredRoom | null {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    const device = deviceId ? room.devices.get(deviceId) : null;
    if (device?.socketId === socketId) {
      device.socketId = null;
      device.connected = false;
      device.lastSeenAt = this.now();
    }
    if (controller && room.controllerSocketId === socketId) room.controllerSocketId = null;
    this.markEmpty(room);
    this.touch(room);
    return room;
  }

  removeDeviceById(roomId: string, deviceId: string): StoredRoom | null {
    const room = this.rooms.get(roomId);
    const device = room?.devices.get(deviceId);
    if (!room || !device) return null;
    room.devices.delete(deviceId);
    if (device.sessionId) this.deleteDeviceSession(device.sessionId);
    this.markEmpty(room);
    this.touch(room);
    return room;
  }

  revokeController(token: string | undefined): void {
    if (!token) return;
    const digest = tokenDigest(token);
    const session = this.controllerSessions.get(digest);
    if (session) {
      const room = this.rooms.get(session.roomId);
      if (room) {
        room.controllerSocketId = null;
        this.markEmpty(room);
        this.touch(room);
      }
    }
    this.controllerSessions.delete(digest);
  }

  revokeDevice(token: string | undefined): void {
    if (!token) return;
    const digest = tokenDigest(token);
    const session = this.deviceSessions.get(digest);
    if (session) {
      const room = this.rooms.get(session.roomId);
      room?.pendingDevices.delete(session.id);
      if (session.status === 'active') room?.devices.delete(session.deviceId);
      if (room) {
        this.markEmpty(room);
        this.touch(room);
      }
    }
    this.deviceSessions.delete(digest);
  }

  roomMaxAgeSeconds(): number {
    return Math.floor(this.roomMaxAgeMs / 1000);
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

  toController(room: StoredRoom): ControllerRoomState {
    this.pruneExpiredPending(room);
    const pendingDevices: PendingDeviceSummary[] = [...room.pendingDevices.values()]
      .map((pending): PendingDeviceSummary => ({
        id: pending.id,
        pairingCode: pending.pairingCode,
        createdAt: pending.createdAt,
        source: pending.source === 'code' ? 'code' : 'invite'
      }))
      .sort((a, b) => a.createdAt - b.createdAt);
    return { ...this.toPublic(room), mode: room.mode, pendingDevices };
  }

  getById(roomId: string): StoredRoom | null {
    return this.rooms.get(roomId) ?? null;
  }

  cleanup(now = this.now()): string[] {
    const expired: string[] = [];
    for (const [roomId, room] of this.rooms) {
      const emptyExpired =
        room.lastEmptyAt !== null && now - room.lastEmptyAt > this.roomEmptyTtlMs;
      const ageExpired = now - room.createdAt > this.roomMaxAgeMs;
      if (emptyExpired || ageExpired) {
        this.deleteRoom(room);
        expired.push(roomId);
      }
    }
    for (const [digest, invite] of this.invites)
      if (invite.expiresAt <= now) this.invites.delete(digest);
    for (const [digest, session] of this.deviceSessions)
      if (session.expiresAt <= now) {
        const room = this.rooms.get(session.roomId);
        room?.pendingDevices.delete(session.id);
        this.deviceSessions.delete(digest);
      }
    return expired;
  }

  updateViewport(code: string, deviceId: string, viewport: Viewport): StoredRoom | null {
    const room = this.findRoom(code);
    const device = room?.devices.get(deviceId);
    if (!room || !device) return null;
    device.viewport = viewport;
    device.layout = { ...device.layout, width: viewport.width, height: viewport.height };
    device.lastSeenAt = this.now();
    this.touch(room);
    return room;
  }

  setLayouts(
    code: string,
    layouts: Array<{ deviceId: string; layout: TileLayout }>
  ): StoredRoom | null {
    const room = this.findRoom(code);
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
    const room = this.findRoom(code);
    if (!room) return null;
    room.scene.name = name;
    if (imageDataUrl !== undefined) room.scene.imageDataUrl = imageDataUrl;
    this.touch(room);
    return room;
  }

  setSceneRunning(code: string, running: boolean): StoredRoom | null {
    const room = this.findRoom(code);
    if (!room) return null;
    room.scene.running = running;
    room.scene.startedAt = running ? this.now() + 850 : null;
    this.touch(room);
    return room;
  }

  private createPendingJoin(
    room: StoredRoom,
    viewport: Viewport,
    source: 'invite' | 'code'
  ): PendingJoin {
    const created = this.createDeviceSession(room, viewport, source, 'pending');
    room.pendingDevices.set(created.session.id, created.session);
    this.touch(room);
    return { room, pending: created.session, deviceToken: created.token };
  }

  private createDeviceSession(
    room: StoredRoom,
    viewport: Viewport,
    source: DeviceSession['source'],
    status: DeviceSession['status']
  ): { session: DeviceSession; token: string } {
    const now = this.now();
    const token = randomToken(32);
    const session: DeviceSession = {
      id: randomToken(16),
      roomId: room.id,
      deviceId: randomUUID(),
      status,
      pairingCode: this.createPairingCode(room),
      source,
      createdAt: now,
      expiresAt:
        status === 'pending'
          ? Math.min(room.createdAt + this.roomMaxAgeMs, now + this.pendingTtlMs)
          : room.createdAt + this.roomMaxAgeMs,
      viewport
    };
    this.deviceSessions.set(tokenDigest(token), session);
    return { session, token };
  }

  private activateDevice(room: StoredRoom, session: DeviceSession): StoredDevice {
    const device = this.makeDevice(room, session.deviceId, session.viewport, null, session.id);
    room.devices.set(device.id, device);
    return device;
  }

  private makeDevice(
    room: StoredRoom,
    id: string,
    viewport: Viewport,
    socketId: string | null,
    sessionId: string | null
  ): StoredDevice {
    const layouts = [...room.devices.values()].map((device) => device.layout);
    const bounds = boundsForTiles(layouts);
    const position =
      layouts.length === 0 ? { x: 0, y: 0 } : { x: bounds.maxX + 24, y: bounds.minY };
    return {
      id,
      label: `Screen ${room.devices.size + 1}`,
      connected: socketId !== null,
      viewport,
      layout: {
        x: position.x,
        y: position.y,
        width: viewport.width,
        height: viewport.height,
        rotation: 0
      },
      lastSeenAt: this.now(),
      socketId,
      sessionId
    };
  }

  private canAcceptPending(room: StoredRoom): boolean {
    this.pruneExpiredPending(room);
    return (
      !this.isRoomExpired(room) &&
      room.devices.size < this.maxDevicesPerRoom &&
      room.pendingDevices.size < this.maxPendingPerRoom
    );
  }

  private pruneExpiredPending(room: StoredRoom): void {
    const now = this.now();
    for (const pending of room.pendingDevices.values())
      if (pending.expiresAt <= now) {
        room.pendingDevices.delete(pending.id);
        this.deleteDeviceSession(pending.id);
      }
  }

  private isRoomExpired(room: StoredRoom): boolean {
    return this.now() - room.createdAt > this.roomMaxAgeMs;
  }

  private createUniqueCode(): string {
    let code = '';
    do {
      code = Array.from(
        { length: ROOM_CODE_LENGTH },
        () => ROOM_ALPHABET[randomBytes(1)[0] % ROOM_ALPHABET.length]
      ).join('');
    } while (this.roomIdsByCode.has(code));
    return code;
  }

  private createPairingCode(room: StoredRoom): string {
    const used = new Set([...room.pendingDevices.values()].map((pending) => pending.pairingCode));
    const offset = randomInt(0, 10_000);
    for (let step = 0; step < 10_000; step += 1) {
      const candidate = String((offset + step) % 10_000).padStart(4, '0');
      if (!used.has(candidate)) return candidate;
    }
    throw new Error('Pairing code capacity reached.');
  }

  private findRoom(identifier: string): StoredRoom | null {
    const direct = this.rooms.get(identifier);
    if (direct) return direct;
    const id = this.roomIdsByCode.get(identifier);
    return id ? (this.rooms.get(id) ?? null) : null;
  }

  private deleteDeviceSession(sessionId: string): void {
    for (const [digest, session] of this.deviceSessions)
      if (session.id === sessionId) this.deviceSessions.delete(digest);
  }

  private deleteRoom(room: StoredRoom): void {
    this.rooms.delete(room.id);
    this.roomIdsByCode.delete(room.code);
    for (const [digest, session] of this.controllerSessions)
      if (session.roomId === room.id) this.controllerSessions.delete(digest);
    for (const [digest, session] of this.deviceSessions)
      if (session.roomId === room.id) this.deviceSessions.delete(digest);
    for (const [digest, invite] of this.invites)
      if (invite.roomId === room.id) this.invites.delete(digest);
  }

  private markEmpty(room: StoredRoom): void {
    if (
      room.controllerSocketId === null &&
      ![...room.devices.values()].some((candidate) => candidate.connected)
    )
      room.lastEmptyAt = this.now();
  }

  private touch(room: StoredRoom): void {
    room.updatedAt = this.now();
  }
}

function randomToken(bytes: number): string {
  return randomBytes(bytes).toString('base64url');
}

function tokenDigest(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export type {
  ControllerSession,
  CreatedRoom,
  DeviceSession,
  PendingJoin,
  ResolvedController,
  ResolvedDevice,
  RoomStoreOptions,
  StoredRoom
};
