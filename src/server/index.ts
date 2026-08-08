import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server as HttpServer } from 'node:http';
import { join } from 'node:path';
import express, { type Express, type Request } from 'express';
import { Server, type Socket } from 'socket.io';
import {
  createRoomSchema,
  exchangeInviteSchema,
  identifyScreenSchema,
  pendingScreenSchema,
  removeScreenSchema,
  requestJoinSchema,
  resumeSessionSchema,
  setLayoutsSchema,
  setLayoutSchema,
  setSceneRunningSchema,
  setSceneSchema,
  timePingSchema,
  updateViewportSchema,
  type Ack,
  type ClientEvents,
  type ServerEvents,
  type SessionResumeState
} from '../shared/protocol.js';
import {
  SlidingWindowRateLimiter,
  cookieNames,
  parseCookies,
  serializeSessionCookie,
  validateRequestOrigin
} from './http-security.js';
import { RoomStore, type RoomStoreOptions, type StoredRoom } from './room-store.js';

const SOCKET_WINDOW_MS = 1_000;
const SWEEP_INTERVAL_MS = 60_000;
const IDENTIFY_DURATION_MS = 5_000;
const CREATE_LIMIT = { count: 5, windowMs: 10 * 60 * 1000 };
const JOIN_LIMIT = { count: 30, windowMs: 5 * 60 * 1000 };

type SocketRole = 'controller' | 'display' | 'pending';

interface SocketContext {
  roomId?: string;
  deviceId?: string;
  controllerSessionId?: string;
  deviceSessionId?: string;
  pendingSessionId?: string;
  role?: SocketRole;
  eventTimes: Map<string, number[]>;
}

interface MosaicServerOptions {
  roomStore?: RoomStoreOptions;
  now?: () => number;
}

export interface MosaicServer {
  app: Express;
  httpServer: HttpServer;
  io: Server<ClientEvents, ServerEvents>;
  listen: (port?: number) => Promise<number>;
  close: () => Promise<void>;
}

export function createMosaicServer(options: MosaicServerOptions = {}): MosaicServer {
  const app = express();
  const store = new RoomStore(options.roomStore);
  const rateLimiter = new SlidingWindowRateLimiter(options.now);
  const allowedOrigins = configuredOrigins();

  app.disable('x-powered-by');
  app.use((request, response, next) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    if (requestIsSecure(request))
      response.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });
  app.get('/health', (_request, response) => response.json({ status: 'ok' }));

  const httpServer = createServer(app);
  const io = new Server<ClientEvents, ServerEvents>(httpServer, {
    cors: { origin: true, credentials: true, methods: ['GET', 'POST'] },
    transports: ['websocket', 'polling'],
    allowRequest: (request, callback) =>
      callback(null, requestOriginAllowed(request, allowedOrigins))
  });

  app.use('/api', express.json({ limit: '16kb' }));
  app.use('/api', (request, response, next) => {
    response.setHeader('Cache-Control', 'no-store');
    if (!requestOriginAllowed(request, allowedOrigins))
      return response.status(403).json({ ok: false, error: 'Request origin is not allowed.' });
    next();
  });

  app.post('/api/rooms', (request, response) => {
    const ip = clientIp(request);
    if (!rateLimiter.consume(`create:${ip}`, CREATE_LIMIT.count, CREATE_LIMIT.windowMs))
      return response
        .status(429)
        .json({ ok: false, error: 'Please wait before creating another room.' });

    const parsed = createRoomSchema.safeParse(request.body);
    if (!parsed.success)
      return response.status(400).json({ ok: false, error: 'Invalid room request.' });
    try {
      const created = store.createRoom(parsed.data);
      const secure = requestIsSecure(request);
      response.append(
        'Set-Cookie',
        serializeSessionCookie(
          created.controllerToken,
          secure,
          store.roomMaxAgeSeconds(),
          'controller'
        )
      );
      if (created.deviceToken)
        response.append(
          'Set-Cookie',
          serializeSessionCookie(created.deviceToken, secure, store.roomMaxAgeSeconds(), 'device')
        );
      return response.status(201).json({ ok: true, data: store.toController(created.room) });
    } catch {
      return response.status(503).json({ ok: false, error: 'Room capacity is temporarily full.' });
    }
  });

  app.post('/api/invites/exchange', (request, response) => {
    const parsed = exchangeInviteSchema.safeParse(request.body);
    if (!parsed.success)
      return response.status(400).json({ ok: false, error: 'Invalid invitation.' });
    const ip = clientIp(request);
    if (
      !rateLimiter.consume(`join:${ip}`, JOIN_LIMIT.count, JOIN_LIMIT.windowMs) ||
      !rateLimiter.consume(`invite:${opaqueDigest(parsed.data.token)}`, 3, JOIN_LIMIT.windowMs)
    )
      return response.status(429).json({ ok: false, error: 'Please wait before joining again.' });

    const redeemed = store.redeemInvite(parsed.data.token, parsed.data.viewport);
    if (!redeemed)
      return response
        .status(410)
        .json({ ok: false, error: 'This invitation has expired or was used.' });
    response.append(
      'Set-Cookie',
      serializeSessionCookie(
        redeemed.deviceToken,
        requestIsSecure(request),
        store.roomMaxAgeSeconds(),
        'device'
      )
    );
    io.to(controllerChannel(redeemed.room.id)).emit('invite:consumed');
    broadcastController(io, store, redeemed.room);
    return response.status(201).json({
      ok: true,
      data: {
        status: 'pending',
        pairingCode: redeemed.pending.pairingCode,
        expiresAt: redeemed.pending.expiresAt
      }
    });
  });

  app.post('/api/join-requests', (request, response) => {
    const parsed = requestJoinSchema.safeParse(request.body);
    if (!parsed.success)
      return response
        .status(400)
        .json({ ok: false, error: 'Enter a valid six-character room code.' });
    const ip = clientIp(request);
    if (
      !rateLimiter.consume(`join:${ip}`, JOIN_LIMIT.count, JOIN_LIMIT.windowMs) ||
      !rateLimiter.consume(`room-join:${parsed.data.code}`, 24, JOIN_LIMIT.windowMs)
    )
      return response.status(429).json({ ok: false, error: 'Please wait before joining again.' });

    const requested = store.requestJoinByCode(parsed.data.code, parsed.data.viewport);
    if (!requested)
      return response.status(404).json({ ok: false, error: 'This mosaic is unavailable.' });
    response.append(
      'Set-Cookie',
      serializeSessionCookie(
        requested.deviceToken,
        requestIsSecure(request),
        store.roomMaxAgeSeconds(),
        'device'
      )
    );
    broadcastController(io, store, requested.room);
    return response.status(201).json({
      ok: true,
      data: {
        status: 'pending',
        pairingCode: requested.pending.pairingCode,
        expiresAt: requested.pending.expiresAt
      }
    });
  });

  app.post('/api/sessions/leave', (request, response) => {
    const role = request.body?.role;
    if (role !== 'controller' && role !== 'device')
      return response.status(400).json({ ok: false, error: 'Invalid session role.' });
    const secure = requestIsSecure(request);
    const tokens = sessionTokens(request.headers.cookie, secure);
    if (role === 'controller') {
      const resolved = store.resolveController(tokens.controller);
      store.revokeController(tokens.controller);
      if (resolved)
        for (const channel of [
          roomChannel(resolved.room.id),
          controllerChannel(resolved.room.id),
          controllerAccessChannel(resolved.session.id)
        ])
          io.in(controllerAccessChannel(resolved.session.id)).socketsLeave(channel);
    } else {
      const resolved = store.resolveDevice(tokens.device);
      store.revokeDevice(tokens.device);
      if (resolved) {
        io.in(deviceAccessChannel(resolved.session.id)).socketsLeave(roomChannel(resolved.room.id));
        io.in(deviceAccessChannel(resolved.session.id)).socketsLeave(
          deviceAccessChannel(resolved.session.id)
        );
        io.in(pendingChannel(resolved.session.id)).socketsLeave(
          pendingChannel(resolved.session.id)
        );
      }
    }
    response.append('Set-Cookie', serializeSessionCookie('', secure, 0, role));
    return response.json({ ok: true, data: { left: true } });
  });

  const staticDirectory = join(process.cwd(), 'dist');
  if (existsSync(staticDirectory)) {
    app.use(express.static(staticDirectory, { index: false, maxAge: '1h' }));
    app.get('/{*splat}', (_request, response) =>
      response.sendFile(join(staticDirectory, 'index.html'))
    );
  }

  const sweeper = setInterval(() => store.cleanup(), SWEEP_INTERVAL_MS);
  sweeper.unref();
  io.on('connection', (socket) => configureSocket(socket, store, io));

  return {
    app,
    httpServer,
    io,
    listen: (
      port = Number(process.env.PORT || (process.env.NODE_ENV === 'production' ? 3000 : 3001))
    ) =>
      new Promise((resolve, reject) => {
        const onListening = () => {
          httpServer.off('error', onError);
          const address = httpServer.address();
          resolve(typeof address === 'object' && address ? address.port : port);
        };
        const onError = (error: Error) => {
          httpServer.off('listening', onListening);
          reject(error);
        };
        httpServer.once('listening', onListening);
        httpServer.once('error', onError);
        httpServer.listen(port, process.env.HOST || '0.0.0.0');
      }),
    close: () =>
      new Promise((resolve, reject) => {
        clearInterval(sweeper);
        io.close();
        httpServer.close((error) => {
          if (error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING')
            reject(error);
          else resolve();
        });
      })
  };
}

function configureSocket(
  socket: Socket<ClientEvents, ServerEvents>,
  store: RoomStore,
  io: Server<ClientEvents, ServerEvents>
): void {
  const context: SocketContext = { eventTimes: new Map() };

  socket.on('session:resume', (payload, ack) => {
    if (!allow(socket, context, 'resume', 4, ack)) return;
    const parsed = resumeSessionSchema.safeParse(payload);
    if (!parsed.success) return reject(ack, 'Invalid session request.');
    detach(socket, context);

    const secure = incomingIsSecure(socket.request);
    const tokens = sessionTokens(socket.request.headers.cookie, secure);
    const controller = store.resolveController(tokens.controller);
    const device = store.resolveDevice(tokens.device);

    if (parsed.data.prefer === 'controller' && controller) {
      const connectedController = store.connectController(tokens.controller as string, socket.id);
      if (!connectedController) return reject(ack, 'This controller session has expired.');
      const pairedDevice =
        device?.room.id === controller.room.id && device.session.status === 'active'
          ? store.connectDevice(tokens.device as string, socket.id, parsed.data.viewport)
          : null;
      context.role = 'controller';
      context.roomId = controller.room.id;
      context.controllerSessionId = controller.session.id;
      context.deviceId = pairedDevice?.device?.id;
      context.deviceSessionId = pairedDevice?.session.id;
      if (pairedDevice) socket.join(roomChannel(controller.room.id));
      socket.join(controllerChannel(controller.room.id));
      socket.join(controllerAccessChannel(controller.session.id));
      if (pairedDevice) socket.join(deviceAccessChannel(pairedDevice.session.id));
      const state: SessionResumeState = {
        role: 'controller',
        room: store.toController(controller.room),
        deviceId: context.deviceId ?? null
      };
      return ack({ ok: true, data: state });
    }

    if (device?.session.status === 'pending') {
      context.role = 'pending';
      context.roomId = device.room.id;
      context.pendingSessionId = device.session.id;
      context.deviceSessionId = device.session.id;
      socket.join(pendingChannel(device.session.id));
      const state: SessionResumeState = {
        role: 'pending',
        pairingCode: device.session.pairingCode,
        expiresAt: device.session.expiresAt
      };
      return ack({ ok: true, data: state });
    }

    if (device?.session.status === 'active') {
      const connected = store.connectDevice(
        tokens.device as string,
        socket.id,
        parsed.data.viewport
      );
      if (!connected?.device) return reject(ack, 'This screen session has expired.');
      context.role = 'display';
      context.roomId = connected.room.id;
      context.deviceId = connected.device.id;
      context.deviceSessionId = connected.session.id;
      socket.join(roomChannel(connected.room.id));
      socket.join(deviceAccessChannel(connected.session.id));
      const state: SessionResumeState = {
        role: 'display',
        room: store.toPublic(connected.room),
        deviceId: connected.device.id
      };
      broadcast(io, store, connected.room);
      return ack({ ok: true, data: state });
    }

    if (controller) {
      const connectedController = store.connectController(tokens.controller as string, socket.id);
      if (!connectedController) return reject(ack, 'This controller session has expired.');
      context.role = 'controller';
      context.roomId = controller.room.id;
      context.controllerSessionId = controller.session.id;
      socket.join(controllerChannel(controller.room.id));
      socket.join(controllerAccessChannel(controller.session.id));
      const state: SessionResumeState = {
        role: 'controller',
        room: store.toController(controller.room),
        deviceId: null
      };
      return ack({ ok: true, data: state });
    }

    return reject(ack, 'No active ScreenMosaic session was found.');
  });

  socket.on('invite:create', (_payload, ack) => {
    if (!allow(socket, context, 'invite', 4, ack)) return;
    const room = controllerRoom(context, store);
    if (!room) return reject(ack, 'Only the controller can create invitations.');
    const invite = store.createInvite(room.id);
    if (!invite) return reject(ack, 'Could not create an invitation.');
    ack({ ok: true, data: invite });
  });

  socket.on('viewport:update', (payload, ack) => {
    if (!allow(socket, context, 'viewport', 8, ack)) return;
    const parsed = updateViewportSchema.safeParse(payload);
    const room = deviceRoom(context, store);
    if (!parsed.success || !room || !context.deviceId)
      return reject(ack, 'Could not update this screen.');
    const updated = store.updateViewport(room.id, context.deviceId, parsed.data.viewport);
    if (!updated) return reject(ack, 'Could not update this screen.');
    broadcast(io, store, updated);
    ack?.({ ok: true, data: store.toPublic(updated) });
  });

  socket.on('layout:set', (payload, ack) => {
    if (!allow(socket, context, 'layout', 12, ack)) return;
    const parsed = setLayoutSchema.safeParse(payload);
    const room = controllerRoom(context, store);
    if (!parsed.success || !room) return reject(ack, 'Only the controller can change the layout.');
    const updated = store.setLayouts(room.id, [
      { deviceId: parsed.data.deviceId, layout: parsed.data.layout }
    ]);
    if (!updated) return reject(ack, 'This screen is no longer in the mosaic.');
    broadcast(io, store, updated);
    ack({ ok: true, data: store.toPublic(updated) });
  });

  socket.on('layouts:set', (payload, ack) => {
    if (!allow(socket, context, 'layouts', 6, ack)) return;
    const parsed = setLayoutsSchema.safeParse(payload);
    const room = controllerRoom(context, store);
    if (!parsed.success || !room) return reject(ack, 'Only the controller can change the layout.');
    const updated = store.setLayouts(room.id, parsed.data.layouts);
    if (!updated) return reject(ack, 'The layout references a screen that is no longer available.');
    broadcast(io, store, updated);
    ack({ ok: true, data: store.toPublic(updated) });
  });

  socket.on('scene:set', (payload, ack) => {
    if (!allow(socket, context, 'scene', 4, ack)) return;
    const parsed = setSceneSchema.safeParse(payload);
    const room = controllerRoom(context, store);
    if (!parsed.success || !room) return reject(ack, 'Only the controller can change the scene.');
    if (parsed.data.name === 'image' && !parsed.data.imageDataUrl && !room.scene.imageDataUrl)
      return reject(ack, 'Choose a PNG, JPEG, or WebP image first.');
    const updated = store.setScene(room.id, parsed.data.name, parsed.data.imageDataUrl);
    if (!updated) return reject(ack, 'Could not set the scene.');
    broadcast(io, store, updated);
    ack({ ok: true, data: store.toPublic(updated) });
  });

  socket.on('scene:running', (payload, ack) => {
    if (!allow(socket, context, 'running', 4, ack)) return;
    const parsed = setSceneRunningSchema.safeParse(payload);
    const room = controllerRoom(context, store);
    if (!parsed.success || !room)
      return reject(ack, 'Only the controller can start or stop a scene.');
    const updated = store.setSceneRunning(room.id, parsed.data.running);
    if (!updated) return reject(ack, 'Could not update playback.');
    broadcast(io, store, updated);
    ack({ ok: true, data: store.toPublic(updated) });
  });

  socket.on('screen:identify', (payload, ack) => {
    if (!allow(socket, context, 'identify', 4, ack)) return;
    const parsed = identifyScreenSchema.safeParse(payload);
    const room = controllerRoom(context, store);
    if (!parsed.success || !room) return reject(ack, 'Only the controller can identify a screen.');
    if (!room.devices.has(parsed.data.deviceId))
      return reject(ack, 'This screen is no longer in the mosaic.');
    io.to(roomChannel(room.id)).emit('screen:identify', {
      deviceId: parsed.data.deviceId,
      expiresAt: Date.now() + IDENTIFY_DURATION_MS
    });
    ack({ ok: true, data: store.toPublic(room) });
  });

  socket.on('screen:remove', (payload, ack) => {
    if (!allow(socket, context, 'remove', 6, ack)) return;
    const parsed = removeScreenSchema.safeParse(payload);
    const room = controllerRoom(context, store);
    if (!parsed.success || !room) return reject(ack, 'Only the controller can remove a screen.');
    const deviceSessionId = room.devices.get(parsed.data.deviceId)?.sessionId;
    if (deviceSessionId)
      io.to(deviceAccessChannel(deviceSessionId)).emit('screen:removed', {
        deviceId: parsed.data.deviceId
      });
    const updated = store.removeDeviceById(room.id, parsed.data.deviceId);
    if (!updated) return reject(ack, 'This screen is no longer in the mosaic.');
    if (deviceSessionId) {
      io.in(deviceAccessChannel(deviceSessionId)).socketsLeave(roomChannel(room.id));
      io.in(deviceAccessChannel(deviceSessionId)).socketsLeave(
        deviceAccessChannel(deviceSessionId)
      );
    }
    broadcast(io, store, updated);
    ack({ ok: true, data: store.toPublic(updated) });
  });

  socket.on('screen:approve', (payload, ack) => {
    if (!allow(socket, context, 'approve', 8, ack)) return;
    const parsed = pendingScreenSchema.safeParse(payload);
    const room = controllerRoom(context, store);
    if (!parsed.success || !room) return reject(ack, 'Only the controller can approve screens.');
    const approved = store.approvePending(room.id, parsed.data.pendingId);
    if (!approved) return reject(ack, 'This join request is no longer available.');
    io.to(pendingChannel(approved.session.id)).emit('screen:approved');
    broadcast(io, store, room);
    ack({ ok: true, data: store.toController(room) });
  });

  socket.on('screen:deny', (payload, ack) => {
    if (!allow(socket, context, 'deny', 8, ack)) return;
    const parsed = pendingScreenSchema.safeParse(payload);
    const room = controllerRoom(context, store);
    if (!parsed.success || !room) return reject(ack, 'Only the controller can deny screens.');
    const denied = store.denyPending(room.id, parsed.data.pendingId);
    if (!denied) return reject(ack, 'This join request is no longer available.');
    io.to(pendingChannel(denied.id)).emit('screen:denied');
    broadcastController(io, store, room);
    ack({ ok: true, data: store.toController(room) });
  });

  socket.on('time:ping', (payload, ack) => {
    if (!allow(socket, context, 'time', 12, ack)) return;
    if (!authorizedRoom(context, store) || !timePingSchema.safeParse(payload).success)
      return reject(ack, 'Invalid clock request.');
    ack({ ok: true, data: { serverNow: Date.now() } });
  });

  socket.on('disconnect', () => {
    if (!context.roomId || context.role === 'pending') return;
    const room = store.disconnectAccess(
      context.roomId,
      socket.id,
      context.deviceId ?? null,
      context.role === 'controller'
    );
    if (room) broadcast(io, store, room);
  });
}

function detach(socket: Socket<ClientEvents, ServerEvents>, context: SocketContext): void {
  if (context.roomId) {
    socket.leave(roomChannel(context.roomId));
    socket.leave(controllerChannel(context.roomId));
  }
  if (context.controllerSessionId)
    socket.leave(controllerAccessChannel(context.controllerSessionId));
  if (context.deviceSessionId) socket.leave(deviceAccessChannel(context.deviceSessionId));
  if (context.pendingSessionId) socket.leave(pendingChannel(context.pendingSessionId));
  context.roomId = undefined;
  context.deviceId = undefined;
  context.controllerSessionId = undefined;
  context.deviceSessionId = undefined;
  context.pendingSessionId = undefined;
  context.role = undefined;
}

function currentRoom(context: SocketContext, store: RoomStore): StoredRoom | null {
  return context.roomId ? store.getById(context.roomId) : null;
}

function controllerRoom(context: SocketContext, store: RoomStore): StoredRoom | null {
  if (
    context.role !== 'controller' ||
    !context.roomId ||
    !context.controllerSessionId ||
    !store.hasControllerSession(context.roomId, context.controllerSessionId)
  )
    return null;
  return currentRoom(context, store);
}

function deviceRoom(context: SocketContext, store: RoomStore): StoredRoom | null {
  if (
    !context.roomId ||
    !context.deviceId ||
    !context.deviceSessionId ||
    !store.hasActiveDeviceSession(context.roomId, context.deviceSessionId, context.deviceId)
  )
    return null;
  return currentRoom(context, store);
}

function authorizedRoom(context: SocketContext, store: RoomStore): StoredRoom | null {
  return controllerRoom(context, store) ?? deviceRoom(context, store);
}

function broadcast(
  io: Server<ClientEvents, ServerEvents>,
  store: RoomStore,
  room: StoredRoom
): void {
  io.to(roomChannel(room.id)).emit('room:state', store.toPublic(room));
  broadcastController(io, store, room);
}

function broadcastController(
  io: Server<ClientEvents, ServerEvents>,
  store: RoomStore,
  room: StoredRoom
): void {
  io.to(controllerChannel(room.id)).emit('controller:state', store.toController(room));
}

function roomChannel(roomId: string): string {
  return `room:${roomId}`;
}

function controllerChannel(roomId: string): string {
  return `controller:${roomId}`;
}

function pendingChannel(sessionId: string): string {
  return `pending:${sessionId}`;
}

function controllerAccessChannel(sessionId: string): string {
  return `controller-access:${sessionId}`;
}

function deviceAccessChannel(sessionId: string): string {
  return `device-access:${sessionId}`;
}

function configuredOrigins(): string[] {
  return (process.env.CLIENT_ORIGIN ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function requestOriginAllowed(request: IncomingMessage, allowedOrigins: string[]): boolean {
  return validateRequestOrigin(
    request.headers.origin,
    request.headers.host,
    incomingIsSecure(request),
    allowedOrigins
  );
}

function requestIsSecure(request: Request): boolean {
  return incomingIsSecure(request);
}

function incomingIsSecure(request: IncomingMessage): boolean {
  const forwarded = request.headers['x-forwarded-proto'];
  const protocol = Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(',')[0]?.trim();
  return (
    protocol === 'https' ||
    Boolean((request.socket as unknown as { encrypted?: boolean }).encrypted)
  );
}

function clientIp(request: Request): string {
  const remote = request.socket.remoteAddress ?? 'unknown';
  const fromLoopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  const cloudflareIp = request.headers['cf-connecting-ip'];
  return fromLoopback && typeof cloudflareIp === 'string' ? cloudflareIp : remote;
}

function sessionTokens(
  header: string | undefined,
  secure: boolean
): { controller?: string; device?: string } {
  const cookies = parseCookies(header);
  const names = cookieNames(secure);
  return { controller: cookies[names.controller], device: cookies[names.device] };
}

function opaqueDigest(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function allow<T>(
  socket: Socket<ClientEvents, ServerEvents>,
  context: SocketContext,
  key: string,
  limit: number,
  ack?: Ack<T>
): boolean {
  const now = Date.now();
  const previous = context.eventTimes.get(key) ?? [];
  const recent = previous.filter((time) => now - time < SOCKET_WINDOW_MS);
  if (recent.length >= limit) {
    reject(ack, 'Please wait a moment and try again.');
    return false;
  }
  recent.push(now);
  context.eventTimes.set(key, recent);
  return socket.connected;
}

function reject<T>(ack: Ack<T> | undefined, message: string): void {
  ack?.({ ok: false, error: message });
}

if (
  process.argv[1]?.endsWith('/server/index.js') ||
  process.argv[1]?.endsWith('/server/index.ts')
) {
  const server = createMosaicServer();
  server.listen().then((port) => {
    console.log(`ScreenMosaic signalling server listening on http://0.0.0.0:${port}`);
  });
}

export type { MosaicServerOptions };
