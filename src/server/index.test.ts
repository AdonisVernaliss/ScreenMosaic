import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { io, type Socket } from 'socket.io-client';
import type {
  Ack,
  ClientEvents,
  OwnerRoomState,
  PublicRoomState,
  ServerEvents
} from '../shared/protocol.js';
import { createMosaicServer, type MosaicServer } from './index.js';

type MosaicSocket = Socket<ServerEvents, ClientEvents>;

const viewport = { width: 390, height: 844, dpr: 3, orientation: 'portrait' as const };
const ownerId = '11111111-1111-4111-8111-111111111111';
const displayId = '22222222-2222-4222-8222-222222222222';

describe('mosaic signalling server', () => {
  let server: MosaicServer;
  const clients: MosaicSocket[] = [];

  beforeEach(async () => {
    server = createMosaicServer();
    await server.listen(0);
  });

  afterEach(async () => {
    clients.forEach((client) => client.disconnect());
    await server.close();
  });

  it('keeps controller actions private while screens can reconnect', async () => {
    const port = (server.httpServer.address() as { port: number }).port;
    const owner = await connect(port, clients);
    const created = await emitAck<OwnerRoomState>((ack) =>
      owner.emit('session:create', { deviceId: ownerId, viewport, joinAsDisplay: true }, ack)
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const display = await connect(port, clients);
    const joined = await emitAck<PublicRoomState>((ack) =>
      display.emit('session:join', { code: created.data.code, deviceId: displayId, viewport }, ack)
    );
    expect(joined.ok).toBe(true);
    if (!joined.ok) return;
    expect(joined.data.devices).toHaveLength(2);

    const denied = await emitAck<PublicRoomState>((ack) =>
      display.emit('scene:running', { ownerToken: 'a'.repeat(64), running: true }, ack)
    );
    expect(denied).toEqual({ ok: false, error: 'Only the controller can start or stop a scene.' });

    const started = await emitAck<PublicRoomState>((ack) =>
      owner.emit('scene:running', { ownerToken: created.data.ownerToken, running: true }, ack)
    );
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.data.scene.startedAt).toBeGreaterThan(Date.now());

    display.disconnect();
    const reconnected = await connect(port, clients);
    const rejoined = await emitAck<PublicRoomState>((ack) =>
      reconnected.emit(
        'session:join',
        { code: created.data.code, deviceId: displayId, viewport },
        ack
      )
    );
    expect(rejoined.ok).toBe(true);
    if (!rejoined.ok) return;
    expect(rejoined.data.devices).toHaveLength(2);
    expect(rejoined.data.devices.find((device) => device.id === displayId)?.connected).toBe(true);
    expect(rejoined.data.scene.startedAt).toBe(started.data.scene.startedAt);

    const identifying = nextIdentify(reconnected);
    const identified = await emitUntypedAck<PublicRoomState>(owner, 'screen:identify', {
      ownerToken: created.data.ownerToken,
      deviceId: displayId
    });
    expect(identified.ok).toBe(true);
    expect(await identifying).toMatchObject({ deviceId: displayId });
  });

  it('allows a controller to create a room without joining it as a screen', async () => {
    const port = (server.httpServer.address() as { port: number }).port;
    const owner = await connect(port, clients);
    const created = await emitUntypedAck<OwnerRoomState>(owner, 'session:create', {
      deviceId: ownerId,
      viewport,
      joinAsDisplay: false
    });

    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.data.devices).toEqual([]);

    owner.disconnect();
    const reconnected = await connect(port, clients);
    const rejoined = await emitAck<PublicRoomState>((ack) =>
      reconnected.emit(
        'session:join',
        {
          code: created.data.code,
          deviceId: ownerId,
          viewport,
          ownerToken: created.data.ownerToken
        },
        ack
      )
    );
    expect(rejoined.ok).toBe(true);
    if (!rejoined.ok) return;
    expect(rejoined.data.devices).toEqual([]);
  });

  it('allows the controller to remove an active screen', async () => {
    const port = (server.httpServer.address() as { port: number }).port;
    const owner = await connect(port, clients);
    const created = await emitAck<OwnerRoomState>((ack) =>
      owner.emit('session:create', { deviceId: ownerId, viewport, joinAsDisplay: true }, ack)
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const display = await connect(port, clients);
    const joined = await emitAck<PublicRoomState>((ack) =>
      display.emit('session:join', { code: created.data.code, deviceId: displayId, viewport }, ack)
    );
    expect(joined.ok).toBe(true);

    const removalNotice = nextRemoval(display);
    const removed = await emitUntypedAck<PublicRoomState>(owner, 'screen:remove', {
      ownerToken: created.data.ownerToken,
      deviceId: displayId
    });
    expect(removed.ok).toBe(true);
    if (!removed.ok) return;
    expect(removed.data.devices.map((device) => device.id)).toEqual([ownerId]);
    expect(await removalNotice).toEqual({ deviceId: displayId });
  });
});

function connect(port: number, clients: MosaicSocket[]): Promise<MosaicSocket> {
  return new Promise((resolve, reject) => {
    const client: MosaicSocket = io(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      forceNew: true
    });
    const timer = setTimeout(() => reject(new Error('Timed out connecting test client.')), 3_000);
    client.on('connect', () => {
      clearTimeout(timer);
      clients.push(client);
      resolve(client);
    });
    client.on('connect_error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function emitAck<T>(
  dispatch: (ack: Ack<T>) => void
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Timed out waiting for acknowledgement.')),
      3_000
    );
    dispatch((result) => {
      clearTimeout(timer);
      resolve(result);
    });
  });
}

function emitUntypedAck<T>(
  socket: MosaicSocket,
  event: string,
  payload: unknown
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timed out waiting for ${event} acknowledgement.`)),
      3_000
    );
    (
      socket as unknown as {
        emit: (name: string, body: unknown, callback: Ack<T>) => void;
      }
    ).emit(event, payload, (result) => {
      clearTimeout(timer);
      resolve(result);
    });
  });
}

function nextIdentify(socket: MosaicSocket): Promise<{ deviceId: string; expiresAt: number }> {
  return new Promise((resolve) => {
    (
      socket as unknown as {
        once: (
          event: string,
          listener: (payload: { deviceId: string; expiresAt: number }) => void
        ) => void;
      }
    ).once('screen:identify', resolve);
  });
}

function nextRemoval(socket: MosaicSocket): Promise<{ deviceId: string }> {
  return new Promise((resolve) => {
    (
      socket as unknown as {
        once: (event: string, listener: (payload: { deviceId: string }) => void) => void;
      }
    ).once('screen:removed', resolve);
  });
}
