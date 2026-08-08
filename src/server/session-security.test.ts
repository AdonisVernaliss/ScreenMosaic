import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { io, type Socket } from 'socket.io-client';
import type {
  Ack,
  ControllerRoomState,
  InviteState,
  PublicRoomState,
  ScreenIdentify,
  ScreenRemoved,
  SessionResumeState
} from '../shared/protocol.js';
import { createMosaicServer, type MosaicServer } from './index.js';

const viewport = { width: 390, height: 844, dpr: 3, orientation: 'portrait' as const };

describe('cookie-backed room sessions', () => {
  let server: MosaicServer;
  let baseUrl: string;
  const clients: Socket[] = [];

  beforeEach(async () => {
    server = createMosaicServer();
    const port = await server.listen(0);
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    clients.forEach((client) => client.disconnect());
    await server.close();
  });

  it('creates a private room without returning controller credentials in JSON', async () => {
    const response = await post('/api/rooms', {
      mode: 'private',
      joinAsDisplay: false,
      viewport
    });
    const result = (await response.json()) as ApiResult<ControllerRoomState>;

    expect(response.status).toBe(201);
    expect(response.headers.get('set-cookie')).toMatch(
      /^sm-controller-dev=[A-Za-z0-9_%.-]+; Path=\/; Max-Age=28800; HttpOnly; SameSite=Strict$/
    );
    expect(JSON.stringify(result)).not.toMatch(/ownerToken|controllerToken|roomId/);
    expect(result).toMatchObject({
      ok: true,
      data: { mode: 'private', devices: [], pendingDevices: [] }
    });
  });

  it('derives controller authority from the cookie handshake', async () => {
    const created = await createRoom(false);
    const unauthenticated = await connect();
    const denied = await emitAck<PublicRoomState>(unauthenticated, 'scene:running', {
      running: true
    });
    expect(denied).toEqual({ ok: false, error: 'Only the controller can start or stop a scene.' });

    const controller = await connect(created.controllerCookie);
    const resumed = await emitAck<SessionResumeState>(controller, 'session:resume', {
      prefer: 'controller',
      viewport
    });
    expect(resumed).toMatchObject({ ok: true, data: { role: 'controller' } });

    const started = await emitAck<PublicRoomState>(controller, 'scene:running', { running: true });
    expect(started).toMatchObject({ ok: true, data: { scene: { running: true } } });

    expect(
      await post('/api/sessions/leave', { role: 'controller' }, created.controllerCookie)
    ).toMatchObject({ status: 200 });
    expect(await emitAck<PublicRoomState>(controller, 'scene:running', { running: false })).toEqual(
      { ok: false, error: 'Only the controller can start or stop a scene.' }
    );
  });

  it('consumes an invite once and keeps the device pending until approval', async () => {
    const created = await createRoom(false);
    const controller = await connect(created.controllerCookie);
    await emitAck<SessionResumeState>(controller, 'session:resume', {
      prefer: 'controller',
      viewport
    });
    const invite = await emitAck<InviteState>(controller, 'invite:create', {});
    expect(invite).toMatchObject({ ok: true, data: { token: expect.any(String) } });
    if (!invite.ok) return;

    const firstExchange = await post('/api/invites/exchange', {
      token: invite.data.token,
      viewport
    });
    const firstResult = (await firstExchange.json()) as ApiResult<{
      status: 'pending';
      pairingCode: string;
      expiresAt: number;
    }>;
    expect(firstExchange.status).toBe(201);
    expect(firstResult).toMatchObject({
      ok: true,
      data: {
        status: 'pending',
        pairingCode: expect.stringMatching(/^\d{4}$/),
        expiresAt: expect.any(Number)
      }
    });
    if (!firstResult.ok) return;
    expect(
      await post('/api/invites/exchange', { token: invite.data.token, viewport })
    ).toMatchObject({ status: 410 });

    const deviceCookie = cookiePair(firstExchange, 'sm-device-dev');
    const pendingDevice = await connect(deviceCookie);
    const pending = await emitAck<SessionResumeState>(pendingDevice, 'session:resume', {
      prefer: 'display',
      viewport
    });
    expect(pending).toMatchObject({
      ok: true,
      data: { role: 'pending', pairingCode: firstResult.data.pairingCode }
    });

    const controllerState = await emitAck<SessionResumeState>(controller, 'session:resume', {
      prefer: 'controller',
      viewport
    });
    expect(controllerState).toMatchObject({
      ok: true,
      data: { room: { devices: [], pendingDevices: [{ id: expect.any(String) }] } }
    });
    if (!controllerState.ok || controllerState.data.role !== 'controller') return;

    const pendingId = controllerState.data.room.pendingDevices[0].id;
    expect(
      await emitAck<ControllerRoomState>(controller, 'screen:approve', { pendingId })
    ).toMatchObject({ ok: true });

    pendingDevice.disconnect();
    const reconnected = await connect(deviceCookie);
    const active = await emitAck<SessionResumeState>(reconnected, 'session:resume', {
      prefer: 'display',
      viewport: { ...viewport, width: 430 }
    });
    expect(active).toMatchObject({
      ok: true,
      data: { role: 'display', room: { devices: [{ viewport: { width: 430 } }] } }
    });
    if (!active.ok || active.data.role !== 'display') return;

    const deviceId = active.data.deviceId;
    const identifying = nextEvent<ScreenIdentify>(reconnected, 'screen:identify');
    expect(
      await emitAck<PublicRoomState>(controller, 'screen:identify', { deviceId })
    ).toMatchObject({ ok: true });
    expect(await identifying).toMatchObject({ deviceId });

    const removal = nextEvent<ScreenRemoved>(reconnected, 'screen:removed');
    expect(await emitAck<PublicRoomState>(controller, 'screen:remove', { deviceId })).toMatchObject(
      { ok: true }
    );
    expect(await removal).toEqual({ deviceId });

    const removedState = noEvent(reconnected, 'room:state');
    expect(
      await emitAck<PublicRoomState>(controller, 'scene:running', { running: true })
    ).toMatchObject({ ok: true });
    await removedState;

    reconnected.disconnect();
    const removedDevice = await connect(deviceCookie);
    expect(
      await emitAck<SessionResumeState>(removedDevice, 'session:resume', {
        prefer: 'display',
        viewport
      })
    ).toEqual({ ok: false, error: 'No active ScreenMosaic session was found.' });
  });

  it('turns a six-character code into a pending request and isolates demo rooms', async () => {
    const first = await createRoom(false, 'demo');
    const second = await createRoom(false, 'demo');
    expect(first.result.data.code).not.toBe(second.result.data.code);

    const requested = await post('/api/join-requests', {
      code: first.result.data.code,
      viewport
    });
    expect(requested.status).toBe(201);
    expect(await requested.json()).toMatchObject({
      ok: true,
      data: { status: 'pending' }
    });

    const firstController = await connect(first.controllerCookie);
    await emitAck<SessionResumeState>(firstController, 'session:resume', {
      prefer: 'controller',
      viewport
    });
    const firstState = await emitAck<SessionResumeState>(firstController, 'session:resume', {
      prefer: 'controller',
      viewport
    });
    const secondController = await connect(second.controllerCookie);
    const secondState = await emitAck<SessionResumeState>(secondController, 'session:resume', {
      prefer: 'controller',
      viewport
    });
    expect(firstState).toMatchObject({
      ok: true,
      data: { room: { pendingDevices: [{ id: expect.any(String) }] } }
    });
    expect(secondState).toMatchObject({
      ok: true,
      data: { room: { pendingDevices: [] } }
    });
  });

  it('rate-limits room creation across independent HTTP requests', async () => {
    const statuses: number[] = [];
    for (let index = 0; index < 6; index += 1) {
      const response = await post('/api/rooms', {
        mode: 'demo',
        joinAsDisplay: false,
        viewport
      });
      statuses.push(response.status);
    }
    expect(statuses).toEqual([201, 201, 201, 201, 201, 429]);
  });

  async function createRoom(joinAsDisplay: boolean, mode: 'private' | 'demo' = 'private') {
    const response = await post('/api/rooms', { mode, joinAsDisplay, viewport });
    const result = (await response.json()) as ApiResult<ControllerRoomState>;
    expect(response.status).toBe(201);
    if (!result.ok) throw new Error(result.error);
    return {
      response,
      result,
      controllerCookie: cookiePair(response, 'sm-controller-dev')
    };
  }

  function post(path: string, body: unknown, cookie?: string): Promise<Response> {
    return fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: baseUrl,
        ...(cookie ? { cookie } : {})
      },
      body: JSON.stringify(body)
    });
  }

  function connect(cookie?: string): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const client = io(baseUrl, {
        transports: ['websocket'],
        forceNew: true,
        extraHeaders: cookie ? { Cookie: cookie, Origin: baseUrl } : { Origin: baseUrl }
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
});

function cookiePair(response: Response, name: string): string {
  const match = response.headers.get('set-cookie')?.match(new RegExp(`(?:^|, )(${name}=[^;]+)`));
  if (!match) throw new Error(`Missing ${name} cookie.`);
  return match[1];
}

function emitAck<T>(
  socket: Socket,
  event: string,
  payload: unknown
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${event}.`)), 3_000);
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

function nextEvent<T>(socket: Socket, event: string): Promise<T> {
  return new Promise((resolve) =>
    (socket as unknown as { once: (name: string, listener: (value: T) => void) => void }).once(
      event,
      resolve
    )
  );
}

function noEvent(socket: Socket, event: string, durationMs = 120): Promise<void> {
  return new Promise((resolve, reject) => {
    const onEvent = () => reject(new Error(`Unexpected ${event} event.`));
    socket.once(event, onEvent);
    setTimeout(() => {
      socket.off(event, onEvent);
      resolve();
    }, durationMs);
  });
}

type ApiResult<T> = { ok: true; data: T } | { ok: false; error: string };
