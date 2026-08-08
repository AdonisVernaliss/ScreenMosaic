import { createServer, type Server as HttpServer } from 'node:http';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import express, { type Express } from 'express';
import { Server, type Socket } from 'socket.io';
import {
  createSessionSchema,
  identifyScreenSchema,
  joinSessionSchema,
  removeScreenSchema,
  setLayoutsSchema,
  setLayoutSchema,
  setSceneRunningSchema,
  setSceneSchema,
  timePingSchema,
  updateViewportSchema,
  type Ack,
  type ClientEvents,
  type ServerEvents
} from '../shared/protocol.js';
import { RoomStore, type StoredRoom } from './room-store.js';

const SOCKET_WINDOW_MS = 1_000;
const SWEEP_INTERVAL_MS = 60_000;
const IDENTIFY_DURATION_MS = 5_000;

interface SocketContext {
  roomCode?: string;
  deviceId?: string;
  eventTimes: Map<string, number[]>;
}

export interface MosaicServer {
  app: Express;
  httpServer: HttpServer;
  io: Server<ClientEvents, ServerEvents>;
  listen: (port?: number) => Promise<number>;
  close: () => Promise<void>;
}

export function createMosaicServer(): MosaicServer {
  const app = express();
  app.disable('x-powered-by');
  app.use((_request, response, next) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'same-origin');
    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    next();
  });
  app.get('/health', (_request, response) => response.json({ status: 'ok' }));

  const staticDirectory = join(process.cwd(), 'dist');
  if (existsSync(staticDirectory)) {
    app.use(express.static(staticDirectory, { index: false, maxAge: '1h' }));
    app.get('/{*splat}', (_request, response) =>
      response.sendFile(join(staticDirectory, 'index.html'))
    );
  }

  const httpServer = createServer(app);
  const io = new Server<ClientEvents, ServerEvents>(httpServer, {
    cors: {
      origin: process.env.CLIENT_ORIGIN || true,
      methods: ['GET', 'POST']
    },
    transports: ['websocket', 'polling']
  });
  const store = new RoomStore();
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
        httpServer.listen(port, '0.0.0.0');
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

  socket.on('session:create', (payload, ack) => {
    if (!allow(socket, context, 'create', 2, ack)) return;
    const parsed = createSessionSchema.safeParse(payload);
    if (!parsed.success) return reject(ack, 'Invalid session request.');
    const room = store.create(
      parsed.data.deviceId,
      parsed.data.viewport,
      socket.id,
      parsed.data.joinAsDisplay
    );
    attach(socket, context, room, parsed.data.deviceId);
    ack({ ok: true, data: { ...store.toPublic(room), ownerToken: room.ownerToken } });
  });

  socket.on('session:join', (payload, ack) => {
    if (!allow(socket, context, 'join', 4, ack)) return;
    const parsed = joinSessionSchema.safeParse(payload);
    if (!parsed.success) return reject(ack, 'Enter a valid six-character room code.');
    const room = store.join(
      parsed.data.code,
      parsed.data.deviceId,
      parsed.data.viewport,
      socket.id,
      parsed.data.ownerToken
    );
    if (!room) return reject(ack, 'This mosaic is no longer available.');
    attach(socket, context, room, parsed.data.deviceId);
    broadcast(io, store, room);
    ack({ ok: true, data: store.toPublic(room) });
  });

  socket.on('viewport:update', (payload, ack) => {
    if (!allow(socket, context, 'viewport', 8, ack)) return;
    const parsed = updateViewportSchema.safeParse(payload);
    const room = currentRoom(context, store);
    if (!parsed.success || !room || !context.deviceId)
      return reject(ack, 'Could not update this screen.');
    const updated = store.updateViewport(room.code, context.deviceId, parsed.data.viewport);
    if (!updated) return reject(ack, 'Could not update this screen.');
    broadcast(io, store, updated);
    ack?.({ ok: true, data: store.toPublic(updated) });
  });

  socket.on('layout:set', (payload, ack) => {
    if (!allow(socket, context, 'layout', 12, ack)) return;
    const parsed = setLayoutSchema.safeParse(payload);
    const room = currentRoom(context, store);
    if (!parsed.success || !room || !store.isOwner(room, parsed.data.ownerToken))
      return reject(ack, 'Only the controller can change the layout.');
    const updated = store.setLayouts(room.code, [
      { deviceId: parsed.data.deviceId, layout: parsed.data.layout }
    ]);
    if (!updated) return reject(ack, 'This screen is no longer in the mosaic.');
    broadcast(io, store, updated);
    ack({ ok: true, data: store.toPublic(updated) });
  });

  socket.on('layouts:set', (payload, ack) => {
    if (!allow(socket, context, 'layouts', 6, ack)) return;
    const parsed = setLayoutsSchema.safeParse(payload);
    const room = currentRoom(context, store);
    if (!parsed.success || !room || !store.isOwner(room, parsed.data.ownerToken))
      return reject(ack, 'Only the controller can change the layout.');
    const updated = store.setLayouts(room.code, parsed.data.layouts);
    if (!updated) return reject(ack, 'The layout references a screen that is no longer available.');
    broadcast(io, store, updated);
    ack({ ok: true, data: store.toPublic(updated) });
  });

  socket.on('scene:set', (payload, ack) => {
    if (!allow(socket, context, 'scene', 4, ack)) return;
    const parsed = setSceneSchema.safeParse(payload);
    const room = currentRoom(context, store);
    if (!parsed.success || !room || !store.isOwner(room, parsed.data.ownerToken))
      return reject(ack, 'Only the controller can change the scene.');
    if (parsed.data.name === 'image' && !parsed.data.imageDataUrl && !room.scene.imageDataUrl)
      return reject(ack, 'Choose a PNG, JPEG, or WebP image first.');
    const updated = store.setScene(room.code, parsed.data.name, parsed.data.imageDataUrl);
    if (!updated) return reject(ack, 'Could not set the scene.');
    broadcast(io, store, updated);
    ack({ ok: true, data: store.toPublic(updated) });
  });

  socket.on('scene:running', (payload, ack) => {
    if (!allow(socket, context, 'running', 4, ack)) return;
    const parsed = setSceneRunningSchema.safeParse(payload);
    const room = currentRoom(context, store);
    if (!parsed.success || !room || !store.isOwner(room, parsed.data.ownerToken))
      return reject(ack, 'Only the controller can start or stop a scene.');
    const updated = store.setSceneRunning(room.code, parsed.data.running);
    if (!updated) return reject(ack, 'Could not update playback.');
    broadcast(io, store, updated);
    ack({ ok: true, data: store.toPublic(updated) });
  });

  socket.on('screen:identify', (payload, ack) => {
    if (!allow(socket, context, 'identify', 4, ack)) return;
    const parsed = identifyScreenSchema.safeParse(payload);
    const room = currentRoom(context, store);
    if (!parsed.success || !room || !store.isOwner(room, parsed.data.ownerToken))
      return reject(ack, 'Only the controller can identify a screen.');
    if (!room.devices.has(parsed.data.deviceId))
      return reject(ack, 'This screen is no longer in the mosaic.');
    io.to(room.code).emit('screen:identify', {
      deviceId: parsed.data.deviceId,
      expiresAt: Date.now() + IDENTIFY_DURATION_MS
    });
    ack({ ok: true, data: store.toPublic(room) });
  });

  socket.on('screen:remove', (payload, ack) => {
    if (!allow(socket, context, 'remove', 6, ack)) return;
    const parsed = removeScreenSchema.safeParse(payload);
    const room = currentRoom(context, store);
    if (!parsed.success || !room || !store.isOwner(room, parsed.data.ownerToken))
      return reject(ack, 'Only the controller can remove a screen.');
    const updated = store.removeDevice(room.code, parsed.data.deviceId);
    if (!updated) return reject(ack, 'This screen is no longer in the mosaic.');
    io.to(room.code).emit('screen:removed', { deviceId: parsed.data.deviceId });
    broadcast(io, store, updated);
    ack({ ok: true, data: store.toPublic(updated) });
  });

  socket.on('time:ping', (payload, ack) => {
    if (!allow(socket, context, 'time', 12, ack)) return;
    if (!timePingSchema.safeParse(payload).success) return reject(ack, 'Invalid clock request.');
    ack({ ok: true, data: { serverNow: Date.now() } });
  });

  socket.on('disconnect', () => {
    if (!context.roomCode || !context.deviceId) return;
    const room = store.disconnect(context.roomCode, context.deviceId, socket.id);
    if (room) broadcast(io, store, room);
  });
}

function attach(
  socket: Socket<ClientEvents, ServerEvents>,
  context: SocketContext,
  room: StoredRoom,
  deviceId: string
): void {
  if (context.roomCode) socket.leave(context.roomCode);
  context.roomCode = room.code;
  context.deviceId = deviceId;
  socket.join(room.code);
}

function currentRoom(context: SocketContext, store: RoomStore): StoredRoom | null {
  if (!context.roomCode) return null;
  return store.get(context.roomCode);
}

function broadcast(
  io: Server<ClientEvents, ServerEvents>,
  store: RoomStore,
  room: StoredRoom
): void {
  io.to(room.code).emit('room:state', store.toPublic(room));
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
