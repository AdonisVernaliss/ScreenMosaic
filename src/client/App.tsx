import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import type {
  Ack,
  ClientEvents,
  OwnerRoomState,
  PublicRoomState,
  ScreenIdentify,
  ScreenRemoved,
  SceneName,
  ServerEvents,
  TileLayout
} from '../shared/protocol';
import { LayoutEditor } from './LayoutEditor';
import { MosaicCanvas } from './MosaicCanvas';
import { QRPanel } from './QRPanel';
import { getDeviceId, publicRoomUrl, readViewport } from './device';
import { request } from './socket-request';
import { LAST_ROOM_STORAGE_KEY, roomCodeToResume } from './session-state';
import { useClockSync } from './use-clock-sync';

type MosaicSocket = Socket<ServerEvents, ClientEvents>;
type Mode = 'home' | 'controller' | 'display';

interface ActiveSession {
  code: string;
  ownerToken: string | null;
}

interface RuntimeFullscreenDocument {
  fullscreenElement: Element | null;
  documentElement: { requestFullscreen?: () => Promise<void> };
  exitFullscreen?: () => Promise<void>;
}

const ownerStorageKey = (code: string) => `screenmosaic.owner.${code}`;

export function App() {
  const socket = useMemo<MosaicSocket>(
    () => io({ autoConnect: false, transports: ['websocket', 'polling'] }),
    []
  );
  const deviceId = useMemo(getDeviceId, []);
  const initialCode = useMemo(
    () =>
      roomCodeToResume(
        window.location.search,
        window.localStorage.getItem(LAST_ROOM_STORAGE_KEY)
      ) ?? '',
    []
  );
  const [room, setRoom] = useState<PublicRoomState | null>(null);
  const [mode, setMode] = useState<Mode>(initialCode ? 'display' : 'home');
  const [connection, setConnection] = useState<'connecting' | 'connected' | 'offline'>(
    'connecting'
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [joinCode, setJoinCode] = useState(initialCode);
  const [identifyNotice, setIdentifyNotice] = useState<ScreenIdentify | null>(null);
  const sessionRef = useRef<ActiveSession | null>(null);
  const pendingJoinRef = useRef(initialCode);
  const modeRef = useRef<Mode>(initialCode ? 'display' : 'home');
  const identifyTimer = useRef<number | null>(null);
  const clockOffset = useClockSync(socket, room !== null);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  const joinSession = useCallback(
    async (code: string, preserveMode = false) => {
      const normalized = code.trim().toUpperCase();
      if (!normalized) return;
      setBusy(true);
      setError(null);
      try {
        const state = await request<PublicRoomState>((ack) =>
          socket.emit(
            'session:join',
            {
              code: normalized,
              deviceId,
              viewport: readViewport(),
              ownerToken: window.sessionStorage.getItem(ownerStorageKey(normalized)) ?? undefined
            },
            ack
          )
        );
        const ownerToken = window.sessionStorage.getItem(ownerStorageKey(state.code));
        const nextMode: Mode =
          ownerToken && (!preserveMode || modeRef.current === 'controller')
            ? 'controller'
            : 'display';
        sessionRef.current = { code: state.code, ownerToken };
        pendingJoinRef.current = '';
        window.localStorage.setItem(LAST_ROOM_STORAGE_KEY, state.code);
        setRoom(state);
        setMode(nextMode);
        window.history.replaceState(
          {},
          '',
          `/?room=${encodeURIComponent(state.code)}${nextMode === 'controller' ? '&mode=controller' : ''}`
        );
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : 'Could not join this mosaic.');
        pendingJoinRef.current = '';
        if (window.localStorage.getItem(LAST_ROOM_STORAGE_KEY) === normalized)
          window.localStorage.removeItem(LAST_ROOM_STORAGE_KEY);
        if (!sessionRef.current) setMode('home');
      } finally {
        setBusy(false);
      }
    },
    [deviceId, socket]
  );

  useEffect(() => {
    const onConnect = () => {
      setConnection('connected');
      const code = sessionRef.current?.code ?? pendingJoinRef.current;
      if (code) void joinSession(code, Boolean(sessionRef.current?.ownerToken));
    };
    const onDisconnect = () => setConnection('offline');
    const onState = (next: PublicRoomState) => setRoom(next);
    const onError = (message: string) => setError(message);
    const onIdentify = (notice: ScreenIdentify) => {
      if (identifyTimer.current) window.clearTimeout(identifyTimer.current);
      setIdentifyNotice(notice);
      identifyTimer.current = window.setTimeout(
        () => setIdentifyNotice(null),
        Math.max(0, notice.expiresAt - Date.now())
      );
    };
    const onScreenRemoved = (notice: ScreenRemoved) => {
      if (notice.deviceId !== deviceId || sessionRef.current?.ownerToken) return;
      window.localStorage.removeItem(LAST_ROOM_STORAGE_KEY);
      sessionRef.current = null;
      pendingJoinRef.current = '';
      setIdentifyNotice(null);
      setRoom(null);
      setMode('home');
      window.history.replaceState({}, '', '/');
      socket.disconnect();
      socket.connect();
    };
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('room:state', onState);
    socket.on('room:error', onError);
    socket.on('screen:identify', onIdentify);
    socket.on('screen:removed', onScreenRemoved);
    socket.connect();
    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('room:state', onState);
      socket.off('room:error', onError);
      socket.off('screen:identify', onIdentify);
      socket.off('screen:removed', onScreenRemoved);
      if (identifyTimer.current) window.clearTimeout(identifyTimer.current);
      socket.disconnect();
    };
  }, [deviceId, joinSession, socket]);

  useEffect(() => {
    if (!room?.devices.some((device) => device.id === deviceId) || !socket.connected) return;
    let timer = 0;
    const publishViewport = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(
        () => socket.emit('viewport:update', { viewport: readViewport() }),
        180
      );
    };
    window.addEventListener('resize', publishViewport);
    window.visualViewport?.addEventListener('resize', publishViewport);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('resize', publishViewport);
      window.visualViewport?.removeEventListener('resize', publishViewport);
    };
  }, [deviceId, room, socket]);

  const createSession = async (joinAsDisplay: boolean) => {
    if (!socket.connected)
      return setError('Connecting to the session server… please try again in a moment.');
    setBusy(true);
    setError(null);
    try {
      const state = await request<OwnerRoomState>((ack) =>
        socket.emit('session:create', { deviceId, viewport: readViewport(), joinAsDisplay }, ack)
      );
      window.sessionStorage.setItem(ownerStorageKey(state.code), state.ownerToken);
      window.localStorage.setItem(LAST_ROOM_STORAGE_KEY, state.code);
      sessionRef.current = { code: state.code, ownerToken: state.ownerToken };
      setRoom(state);
      setMode('controller');
      window.history.replaceState(
        {},
        '',
        `/?room=${encodeURIComponent(state.code)}&mode=controller`
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not create a mosaic.');
    } finally {
      setBusy(false);
    }
  };

  const ownerToken = sessionRef.current?.ownerToken;
  const owner = Boolean(room && ownerToken);
  const invokeOwner = async (dispatch: (token: string, ack: Ack<PublicRoomState>) => void) => {
    if (!ownerToken) return setError('This device is not the controller.');
    setError(null);
    try {
      const state = await request<PublicRoomState>((ack) => dispatch(ownerToken, ack));
      setRoom(state);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The controller request failed.');
    }
  };

  const updateLayout = (device: string, layout: TileLayout) =>
    void invokeOwner((token, ack) =>
      socket.emit('layout:set', { ownerToken: token, deviceId: device, layout }, ack)
    );
  const arrange = (kind: 'row' | 'grid') => {
    if (!room) return;
    const gap = 24;
    const columns =
      kind === 'row' ? room.devices.length : Math.max(1, Math.ceil(Math.sqrt(room.devices.length)));
    let x = 0;
    let y = 0;
    let rowHeight = 0;
    const layouts = room.devices.map((device, index) => {
      if (index > 0 && index % columns === 0) {
        x = 0;
        y += rowHeight + gap;
        rowHeight = 0;
      }
      const layout = { ...device.layout, x, y, rotation: 0 };
      x += layout.width + gap;
      rowHeight = Math.max(rowHeight, layout.height);
      return { deviceId: device.id, layout };
    });
    void invokeOwner((token, ack) =>
      socket.emit('layouts:set', { ownerToken: token, layouts }, ack)
    );
  };
  const setScene = (name: SceneName, imageDataUrl?: string | null) =>
    void invokeOwner((token, ack) =>
      socket.emit('scene:set', { ownerToken: token, name, imageDataUrl }, ack)
    );
  const setRunning = (running: boolean) =>
    void invokeOwner((token, ack) =>
      socket.emit('scene:running', { ownerToken: token, running }, ack)
    );
  const identifyScreen = (deviceId: string) =>
    void invokeOwner((token, ack) =>
      socket.emit('screen:identify', { ownerToken: token, deviceId }, ack)
    );
  const removeScreen = (deviceId: string) =>
    void invokeOwner((token, ack) =>
      socket.emit('screen:remove', { ownerToken: token, deviceId }, ack)
    );
  const showDisplay = () => {
    setMode('display');
    if (room) window.history.replaceState({}, '', `/?room=${encodeURIComponent(room.code)}`);
  };
  const leaveSession = () => {
    window.localStorage.removeItem(LAST_ROOM_STORAGE_KEY);
    sessionRef.current = null;
    pendingJoinRef.current = '';
    setIdentifyNotice(null);
    setError(null);
    setRoom(null);
    setMode('home');
    window.history.replaceState({}, '', '/');
    socket.disconnect();
    socket.connect();
  };
  const chooseImage = (file: File | undefined) => {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 2_000_000) {
      setError('Use a PNG, JPEG, or WebP image no larger than 2 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setScene('image', reader.result);
    };
    reader.onerror = () => setError('The image could not be read.');
    reader.readAsDataURL(file);
  };

  if (!room || mode === 'home') {
    return (
      <Home
        busy={busy}
        connection={connection}
        error={error}
        joinCode={joinCode}
        onCreate={(joinAsDisplay) => void createSession(joinAsDisplay)}
        onJoin={() => void joinSession(joinCode)}
        onJoinCode={setJoinCode}
      />
    );
  }

  if (mode === 'display' || !owner) {
    return (
      <Display
        room={room}
        deviceId={deviceId}
        clockOffset={clockOffset}
        connection={connection}
        identifyNotice={identifyNotice}
        onLeave={leaveSession}
      />
    );
  }

  return (
    <Controller
      room={room}
      deviceId={deviceId}
      clockOffset={clockOffset}
      connection={connection}
      error={error}
      onArrange={arrange}
      onLayout={updateLayout}
      onRunning={setRunning}
      onScene={setScene}
      onImage={chooseImage}
      onIdentify={identifyScreen}
      onRemove={removeScreen}
      onDisplay={showDisplay}
    />
  );
}

function Home({
  busy,
  connection,
  error,
  joinCode,
  onCreate,
  onJoin,
  onJoinCode
}: {
  busy: boolean;
  connection: string;
  error: string | null;
  joinCode: string;
  onCreate: (joinAsDisplay: boolean) => void;
  onJoin: () => void;
  onJoinCode: (value: string) => void;
}) {
  const [joinAsDisplay, setJoinAsDisplay] = useState(false);
  return (
    <main className="landing">
      <nav className="brand">
        <span className="brand-mark">SM</span>
        <span>ScreenMosaic</span>
        <span className={`connection ${connection}`}>{connection}</span>
      </nav>
      <section className="hero">
        <div className="hero-copy">
          <span className="eyebrow">A distributed canvas for nearby screens</span>
          <h1>
            One scene.
            <br />
            <em>Many surfaces.</em>
          </h1>
          <p>
            Turn any group of nearby screens into one shared display. No app install: open a link,
            place each device, then run a scene across the whole mosaic.
          </p>
        </div>
        <div className="home-card">
          <span className="eyebrow">Start a mosaic</span>
          <button
            className="primary"
            disabled={busy || connection !== 'connected'}
            onClick={() => onCreate(joinAsDisplay)}
          >
            Create controller room <span>↗</span>
          </button>
          <label className="participation-choice">
            <input
              checked={joinAsDisplay}
              type="checkbox"
              onChange={(event) => setJoinAsDisplay(event.target.checked)}
            />
            <span>
              Use this device as a screen
              <small>Leave this off when this phone is only the controller.</small>
            </span>
          </label>
          <div className="or">
            <span />
            or join one
            <span />
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              onJoin();
            }}
          >
            <label htmlFor="room-code">Six-character code</label>
            <div className="join-row">
              <input
                id="room-code"
                value={joinCode}
                maxLength={6}
                placeholder="AB12CD"
                onChange={(event) =>
                  onJoinCode(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))
                }
              />
              <button className="secondary" disabled={busy || joinCode.length !== 6}>
                Join
              </button>
            </div>
          </form>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </div>
      </section>
      <section className="steps" aria-label="How ScreenMosaic works">
        <div>
          <b>01</b>
          <span>Connect</span>
          <p>Create a private controller session and scan its invitation.</p>
        </div>
        <div>
          <b>02</b>
          <span>Calibrate</span>
          <p>Arrange the actual screens with a visual layout editor.</p>
        </div>
        <div>
          <b>03</b>
          <span>Perform</span>
          <p>Every browser renders its own cropped piece of one world.</p>
        </div>
      </section>
    </main>
  );
}

function Display({
  room,
  deviceId,
  clockOffset,
  connection,
  identifyNotice,
  onLeave
}: {
  room: PublicRoomState;
  deviceId: string;
  clockOffset: number;
  connection: string;
  identifyNotice: ScreenIdentify | null;
  onLeave: () => void;
}) {
  const [isFullscreen, setIsFullscreen] = useState(Boolean(document.fullscreenElement));
  const [controlsVisible, setControlsVisible] = useState(true);
  const [fullscreenError, setFullscreenError] = useState<string | null>(null);
  const fullscreenDocument = document as unknown as RuntimeFullscreenDocument;
  const fullscreenSupported = Boolean(
    fullscreenDocument.documentElement.requestFullscreen && fullscreenDocument.exitFullscreen
  );

  useEffect(() => {
    const updateFullscreen = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
      setFullscreenError(null);
    };
    document.addEventListener('fullscreenchange', updateFullscreen);
    return () => document.removeEventListener('fullscreenchange', updateFullscreen);
  }, []);

  const toggleFullscreen = () => {
    if (!fullscreenSupported) return;
    setFullscreenError(null);
    const enteringFullscreen = !fullscreenDocument.fullscreenElement;
    const action = fullscreenDocument.fullscreenElement
      ? fullscreenDocument.exitFullscreen?.()
      : fullscreenDocument.documentElement.requestFullscreen?.();
    if (!action) {
      setFullscreenError('Full screen is unavailable in this browser.');
      return;
    }
    void action
      .then(() => {
        if (enteringFullscreen && !document.fullscreenElement)
          setFullscreenError('Full screen is unavailable in this browser.');
      })
      .catch(() => setFullscreenError('Full screen is unavailable in this browser.'));
  };
  return (
    <main className="display-stage">
      <MosaicCanvas
        room={room}
        deviceId={deviceId}
        clockOffset={clockOffset}
        className="stage-canvas"
      />
      {identifyNotice?.deviceId === deviceId && (
        <div className="screen-identification" role="status">
          <span className="eyebrow">This screen</span>
          <strong>{room.devices.find((device) => device.id === deviceId)?.label}</strong>
          <p>Matched in the controller.</p>
        </div>
      )}
      {controlsVisible ? (
        <aside className="stage-controls" aria-label="Display controls">
          <span>
            {room.devices.find((device) => device.id === deviceId)?.label} · {connection}
          </span>
          {fullscreenSupported && (
            <button className="stage-control" type="button" onClick={toggleFullscreen}>
              {isFullscreen ? 'Exit full screen' : 'Full screen'}
            </button>
          )}
          <button className="stage-control" type="button" onClick={() => setControlsVisible(false)}>
            Hide controls
          </button>
          <button className="stage-control quiet" type="button" onClick={onLeave}>
            Leave
          </button>
          {fullscreenError && <span className="fullscreen-error">{fullscreenError}</span>}
        </aside>
      ) : (
        <button
          aria-label="Show display controls"
          className="stage-controls-reveal"
          type="button"
          onClick={() => setControlsVisible(true)}
        >
          ···
        </button>
      )}
      {!room.scene.running && (
        <div className="stage-idle">
          <span className="brand-mark">SM</span>
          <span className="eyebrow">
            Connected · {room.code} · {connection}
          </span>
          <p>Waiting for the controller to begin.</p>
        </div>
      )}
    </main>
  );
}

function Controller({
  room,
  deviceId,
  clockOffset,
  connection,
  error,
  onArrange,
  onLayout,
  onRunning,
  onScene,
  onImage,
  onIdentify,
  onRemove,
  onDisplay
}: {
  room: PublicRoomState;
  deviceId: string;
  clockOffset: number;
  connection: string;
  error: string | null;
  onArrange: (kind: 'row' | 'grid') => void;
  onLayout: (deviceId: string, layout: TileLayout) => void;
  onRunning: (running: boolean) => void;
  onScene: (name: SceneName) => void;
  onImage: (file: File | undefined) => void;
  onIdentify: (deviceId: string) => void;
  onRemove: (deviceId: string) => void;
  onDisplay: () => void;
}) {
  const inviteUrl = publicRoomUrl(room.code);
  const invitationHost = new URL(inviteUrl).hostname;
  const invitationIsLocal = ['localhost', '127.0.0.1', '[::1]'].includes(invitationHost);
  return (
    <main className="controller">
      <header className="controller-header">
        <div className="brand">
          <span className="brand-mark">SM</span>
          <span>ScreenMosaic</span>
        </div>
        <div className="controller-meta">
          <span className={`connection ${connection}`}>{connection}</span>
          <span className="code-chip">{room.code}</span>
          <button className="ghost" onClick={onDisplay}>
            This screen → display
          </button>
        </div>
      </header>
      <div className="controller-grid">
        <section className="command-panel">
          <div className="section-heading">
            <div>
              <span className="eyebrow">Controller</span>
              <h1>{room.devices.length} screens, one world</h1>
            </div>
            <span className={room.scene.running ? 'playing' : 'muted'}>
              {room.scene.running ? 'Live' : 'Paused'}
            </span>
          </div>
          <div className="preview-frame">
            <MosaicCanvas
              room={room}
              deviceId={deviceId}
              clockOffset={clockOffset}
              className="preview-canvas"
            />
          </div>
          <div className="scene-picker">
            <span className="eyebrow">Scene</span>
            <div className="scene-buttons">
              {(['orb', 'scanner', 'image'] as const).map((name) => (
                <button
                  key={name}
                  className={room.scene.name === name ? 'scene active' : 'scene'}
                  onClick={() => onScene(name)}
                >
                  {name === 'orb' ? 'Moving object' : name === 'scanner' ? 'Scanner' : 'Image'}
                </button>
              ))}
            </div>
            {room.scene.name === 'image' && (
              <label className="upload">
                <span>Choose image · PNG, JPEG, WebP · 2 MB max</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(event) => onImage(event.target.files?.[0])}
                />
              </label>
            )}
          </div>
          <div className="playback">
            <button className="primary" onClick={() => onRunning(!room.scene.running)}>
              {room.scene.running ? 'Stop scene' : 'Start scene'}{' '}
              <span>{room.scene.running ? '■' : '▶'}</span>
            </button>
            <p>Starts 850 ms ahead using the server clock; each screen renders locally.</p>
          </div>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </section>
        <aside className="invite-column">
          <QRPanel url={inviteUrl} />
          <div className="url-copy">
            <span className="eyebrow">Invitation link</span>
            <code>{inviteUrl}</code>
            <p>
              {invitationIsLocal
                ? 'This address opens only on this device. For phones, set VITE_PUBLIC_URL to the named public address before building.'
                : 'Scan the QR code or open this link on nearby screens. The code never grants controller access.'}
            </p>
          </div>
          <div className="device-list">
            <span className="eyebrow">Screens</span>
            {room.devices.map((device) => (
              <div className="device-row" key={device.id}>
                <span className={device.connected ? 'dot online' : 'dot'} />
                <span className="device-name">
                  {device.label}
                  <small>
                    {device.viewport.width} × {device.viewport.height}
                  </small>
                </span>
                <span className="device-actions">
                  <button
                    className="device-identify"
                    type="button"
                    onClick={() => onIdentify(device.id)}
                  >
                    Find
                  </button>
                  <button
                    className="device-remove"
                    type="button"
                    onClick={() => onRemove(device.id)}
                  >
                    Remove
                  </button>
                </span>
              </div>
            ))}
          </div>
        </aside>
      </div>
      <section className="calibration-tools">
        <div className="arrange-buttons">
          <span className="eyebrow">Quick placement</span>
          <button className="ghost" onClick={() => onArrange('row')}>
            Arrange row
          </button>
          <button className="ghost" onClick={() => onArrange('grid')}>
            Arrange grid
          </button>
        </div>
        <p>
          Use quick placement as a starting point, then drag each tile to match the physical table.
        </p>
      </section>
      <LayoutEditor
        key={room.devices.map((device) => device.id).join(':')}
        devices={room.devices}
        onCommit={onLayout}
      />
    </main>
  );
}
