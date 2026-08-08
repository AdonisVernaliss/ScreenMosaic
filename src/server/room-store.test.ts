import { describe, expect, it } from 'vitest';
import { RoomStore } from './room-store.js';

const viewport = { width: 390, height: 844, dpr: 3, orientation: 'portrait' as const };

describe('room security store', () => {
  it('keeps the internal room identity and controller authorization out of public state', () => {
    const store = new RoomStore();
    const created = store.createRoom({ mode: 'private', viewport, joinAsDisplay: false });

    expect(created.room.id).not.toBe(created.room.code);
    expect(created.room.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(created.controllerToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(created.room).not.toHaveProperty('ownerToken');
    expect(store.toPublic(created.room)).not.toHaveProperty('id');
    expect(store.toPublic(created.room)).not.toHaveProperty('controllerToken');
  });

  it('expires and atomically consumes a single-use invite', () => {
    let now = 1_000;
    const store = new RoomStore({ now: () => now, inviteTtlMs: 2_000 });
    const created = store.createRoom({ mode: 'private', viewport, joinAsDisplay: false });
    const firstInvite = store.createInvite(created.room.id);

    expect(firstInvite).not.toBeNull();
    if (!firstInvite) return;

    const replacement = store.createInvite(created.room.id);
    expect(replacement).not.toBeNull();
    if (!replacement) return;
    expect(store.redeemInvite(firstInvite.token, viewport)).toBeNull();

    const redeemed = store.redeemInvite(replacement.token, viewport);
    expect(redeemed?.pending.status).toBe('pending');
    expect(store.redeemInvite(replacement.token, viewport)).toBeNull();

    const expiringInvite = store.createInvite(created.room.id);
    expect(expiringInvite).not.toBeNull();
    if (!expiringInvite) return;
    now += 2_001;
    expect(store.redeemInvite(expiringInvite.token, viewport)).toBeNull();
  });

  it('requires controller approval before a device session can enter or reconnect', () => {
    const store = new RoomStore();
    const created = store.createRoom({ mode: 'private', viewport, joinAsDisplay: false });
    const invite = store.createInvite(created.room.id);
    expect(invite).not.toBeNull();
    if (!invite) return;

    const redeemed = store.redeemInvite(invite.token, viewport);
    expect(redeemed).not.toBeNull();
    if (!redeemed) return;
    expect(store.resolveDevice(redeemed.deviceToken)?.session.status).toBe('pending');
    expect(store.toPublic(created.room).devices).toHaveLength(0);

    const approved = store.approvePending(created.room.id, redeemed.pending.id);
    expect(approved).not.toBeNull();
    expect(store.resolveDevice(redeemed.deviceToken)?.session.status).toBe('active');
    expect(store.toPublic(created.room).devices).toHaveLength(1);

    const firstConnection = store.connectDevice(redeemed.deviceToken, 'socket-one', viewport);
    const reconnected = store.connectDevice(redeemed.deviceToken, 'socket-two', {
      ...viewport,
      width: 430
    });
    expect(firstConnection?.device).not.toBeNull();
    expect(reconnected?.device).not.toBeNull();
    if (!firstConnection?.device || !reconnected?.device) return;
    expect(firstConnection.device.id).toBe(reconnected.device.id);
    expect(reconnected.device.viewport.width).toBe(430);
    expect(store.toPublic(created.room).devices).toHaveLength(1);
  });

  it('turns a room-code request into an isolated pending session', () => {
    const store = new RoomStore();
    const first = store.createRoom({ mode: 'private', viewport, joinAsDisplay: false });
    const second = store.createRoom({ mode: 'private', viewport, joinAsDisplay: false });

    const requested = store.requestJoinByCode(first.room.code, viewport);
    expect(requested?.room.id).toBe(first.room.id);
    expect(store.toController(first.room).pendingDevices).toHaveLength(1);
    expect(store.toController(second.room).pendingDevices).toHaveLength(0);
    expect(store.toPublic(first.room).devices).toHaveLength(0);
  });

  it('keeps visual confirmation codes unambiguous within a room', () => {
    const store = new RoomStore();
    const created = store.createRoom({ mode: 'private', viewport, joinAsDisplay: false });
    const pairingCodes = Array.from({ length: 24 }, () =>
      store.requestJoinByCode(created.room.code, viewport)
    ).map((request) => request?.pending.pairingCode);

    expect(pairingCodes.every(Boolean)).toBe(true);
    expect(new Set(pairingCodes).size).toBe(pairingCodes.length);
  });

  it('expires abandoned pending requests without blocking the room', () => {
    let now = 5_000;
    const store = new RoomStore({
      now: () => now,
      pendingTtlMs: 1_000,
      maxPendingPerRoom: 1
    });
    const created = store.createRoom({ mode: 'private', viewport, joinAsDisplay: false });
    const abandoned = store.requestJoinByCode(created.room.code, viewport);
    expect(abandoned).not.toBeNull();
    if (!abandoned) return;

    now += 1_001;
    expect(store.resolveDevice(abandoned.deviceToken)).toBeNull();
    expect(store.approvePending(created.room.id, abandoned.pending.id)).toBeNull();
    expect(store.requestJoinByCode(created.room.code, viewport)).not.toBeNull();
  });

  it('caps active and pending screens per room', () => {
    const store = new RoomStore({ maxDevicesPerRoom: 1, maxPendingPerRoom: 1 });
    const created = store.createRoom({ mode: 'private', viewport, joinAsDisplay: false });
    const first = store.requestJoinByCode(created.room.code, viewport);
    expect(first).not.toBeNull();
    expect(store.requestJoinByCode(created.room.code, viewport)).toBeNull();
    if (!first) return;

    expect(store.approvePending(created.room.id, first.pending.id)).not.toBeNull();
    expect(store.requestJoinByCode(created.room.code, viewport)).toBeNull();
  });
});
