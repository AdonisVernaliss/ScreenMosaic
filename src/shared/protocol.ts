import { z } from 'zod';

export const ROOM_CODE_LENGTH = 6;
export const MAX_IMAGE_DATA_URL_LENGTH = 2_800_000;

export const sceneNames = ['orb', 'scanner', 'image'] as const;
export type SceneName = (typeof sceneNames)[number];

export const viewportSchema = z.object({
  width: z.number().finite().positive().max(10_000),
  height: z.number().finite().positive().max(10_000),
  dpr: z.number().finite().positive().max(8),
  orientation: z.enum(['portrait', 'landscape'])
});
export type Viewport = z.infer<typeof viewportSchema>;

export const layoutSchema = z.object({
  x: z.number().finite().min(-100_000).max(100_000),
  y: z.number().finite().min(-100_000).max(100_000),
  width: z.number().finite().positive().max(10_000),
  height: z.number().finite().positive().max(10_000),
  rotation: z.number().finite().min(-360).max(360)
});
export type TileLayout = z.infer<typeof layoutSchema>;

export interface MosaicDevice {
  id: string;
  label: string;
  connected: boolean;
  viewport: Viewport;
  layout: TileLayout;
  lastSeenAt: number;
}

export interface SceneState {
  name: SceneName;
  running: boolean;
  startedAt: number | null;
  imageDataUrl: string | null;
}

export interface PublicRoomState {
  code: string;
  devices: MosaicDevice[];
  scene: SceneState;
  updatedAt: number;
}

export type RoomMode = 'private' | 'demo';

export interface PendingDeviceSummary {
  id: string;
  pairingCode: string;
  createdAt: number;
  source: 'invite' | 'code';
}

export interface ControllerRoomState extends PublicRoomState {
  mode: RoomMode;
  pendingDevices: PendingDeviceSummary[];
}

export interface ControllerSessionState {
  role: 'controller';
  room: ControllerRoomState;
  deviceId: string | null;
}

export interface DisplaySessionState {
  role: 'display';
  room: PublicRoomState;
  deviceId: string;
}

export interface PendingSessionState {
  role: 'pending';
  pairingCode: string;
  expiresAt: number;
}

export type SessionResumeState = ControllerSessionState | DisplaySessionState | PendingSessionState;

export interface InviteState {
  token: string;
  expiresAt: number;
}

export const deviceIdSchema = z.string().uuid();
export const roomCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-HJ-NP-Z2-9]{6}$/)
  .transform((code) => code.toUpperCase());
export const opaqueTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const createRoomSchema = z.object({
  mode: z.enum(['private', 'demo']),
  viewport: viewportSchema,
  joinAsDisplay: z.boolean()
});

export const exchangeInviteSchema = z.object({
  token: opaqueTokenSchema,
  viewport: viewportSchema
});

export const requestJoinSchema = z.object({
  code: roomCodeSchema,
  viewport: viewportSchema
});

export const resumeSessionSchema = z.object({
  prefer: z.enum(['controller', 'display']),
  viewport: viewportSchema
});

export const updateViewportSchema = z.object({
  viewport: viewportSchema
});

export const setLayoutSchema = z.object({
  deviceId: deviceIdSchema,
  layout: layoutSchema
});

export const setLayoutsSchema = z.object({
  layouts: z
    .array(z.object({ deviceId: deviceIdSchema, layout: layoutSchema }))
    .min(1)
    .max(24)
});

export const imageDataUrlSchema = z
  .string()
  .max(MAX_IMAGE_DATA_URL_LENGTH)
  .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/);

export const setSceneSchema = z.object({
  name: z.enum(sceneNames),
  imageDataUrl: imageDataUrlSchema.nullable().optional()
});

export const setSceneRunningSchema = z.object({
  running: z.boolean()
});

export const identifyScreenSchema = z.object({
  deviceId: deviceIdSchema
});
export const removeScreenSchema = z.object({
  deviceId: deviceIdSchema
});
export const pendingScreenSchema = z.object({
  pendingId: z.string().regex(/^[A-Za-z0-9_-]{22}$/)
});
export const screenIdentifySchema = z.object({
  deviceId: deviceIdSchema,
  expiresAt: z.number().finite().positive()
});
export type ScreenIdentify = z.infer<typeof screenIdentifySchema>;
export const screenRemovedSchema = z.object({ deviceId: deviceIdSchema });
export type ScreenRemoved = z.infer<typeof screenRemovedSchema>;

export const timePingSchema = z.object({ sentAt: z.number().finite() });

export interface ServerEvents {
  'room:state': (state: PublicRoomState) => void;
  'controller:state': (state: ControllerRoomState) => void;
  'room:error': (message: string) => void;
  'invite:consumed': () => void;
  'screen:identify': (notice: ScreenIdentify) => void;
  'screen:removed': (notice: ScreenRemoved) => void;
  'screen:approved': () => void;
  'screen:denied': () => void;
}

export interface ClientEvents {
  'session:resume': (
    payload: z.infer<typeof resumeSessionSchema>,
    ack: Ack<SessionResumeState>
  ) => void;
  'invite:create': (payload: Record<string, never>, ack: Ack<InviteState>) => void;
  'viewport:update': (
    payload: z.infer<typeof updateViewportSchema>,
    ack?: Ack<PublicRoomState>
  ) => void;
  'layout:set': (payload: z.infer<typeof setLayoutSchema>, ack: Ack<PublicRoomState>) => void;
  'layouts:set': (payload: z.infer<typeof setLayoutsSchema>, ack: Ack<PublicRoomState>) => void;
  'scene:set': (payload: z.infer<typeof setSceneSchema>, ack: Ack<PublicRoomState>) => void;
  'scene:running': (
    payload: z.infer<typeof setSceneRunningSchema>,
    ack: Ack<PublicRoomState>
  ) => void;
  'screen:identify': (
    payload: z.infer<typeof identifyScreenSchema>,
    ack: Ack<PublicRoomState>
  ) => void;
  'screen:remove': (payload: z.infer<typeof removeScreenSchema>, ack: Ack<PublicRoomState>) => void;
  'screen:approve': (payload: { pendingId: string }, ack: Ack<ControllerRoomState>) => void;
  'screen:deny': (payload: { pendingId: string }, ack: Ack<ControllerRoomState>) => void;
  'time:ping': (payload: z.infer<typeof timePingSchema>, ack: Ack<{ serverNow: number }>) => void;
}

export type Ack<T> = (result: { ok: true; data: T } | { ok: false; error: string }) => void;
