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

export interface OwnerRoomState extends PublicRoomState {
  ownerToken: string;
}

export const deviceIdSchema = z.string().uuid();
export const roomCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-HJ-NP-Z2-9]{6}$/)
  .transform((code) => code.toUpperCase());
export const ownerTokenSchema = z.string().regex(/^[a-f0-9]{64}$/);

export const createSessionSchema = z.object({
  deviceId: deviceIdSchema,
  viewport: viewportSchema,
  joinAsDisplay: z.boolean().default(true)
});

export const joinSessionSchema = z.object({
  code: roomCodeSchema,
  deviceId: deviceIdSchema,
  viewport: viewportSchema,
  ownerToken: ownerTokenSchema.optional()
});

export const updateViewportSchema = z.object({
  viewport: viewportSchema
});

export const setLayoutSchema = z.object({
  ownerToken: ownerTokenSchema,
  deviceId: deviceIdSchema,
  layout: layoutSchema
});

export const setLayoutsSchema = z.object({
  ownerToken: ownerTokenSchema,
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
  ownerToken: ownerTokenSchema,
  name: z.enum(sceneNames),
  imageDataUrl: imageDataUrlSchema.nullable().optional()
});

export const setSceneRunningSchema = z.object({
  ownerToken: ownerTokenSchema,
  running: z.boolean()
});

export const identifyScreenSchema = z.object({
  ownerToken: ownerTokenSchema,
  deviceId: deviceIdSchema
});
export const removeScreenSchema = z.object({
  ownerToken: ownerTokenSchema,
  deviceId: deviceIdSchema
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
  'room:error': (message: string) => void;
  'screen:identify': (notice: ScreenIdentify) => void;
  'screen:removed': (notice: ScreenRemoved) => void;
}

export interface ClientEvents {
  'session:create': (
    payload: z.infer<typeof createSessionSchema>,
    ack: Ack<OwnerRoomState>
  ) => void;
  'session:join': (payload: z.infer<typeof joinSessionSchema>, ack: Ack<PublicRoomState>) => void;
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
  'time:ping': (payload: z.infer<typeof timePingSchema>, ack: Ack<{ serverNow: number }>) => void;
}

export type Ack<T> = (result: { ok: true; data: T } | { ok: false; error: string }) => void;
