import { useMemo, useRef, useState } from 'react';
import { boundsForTiles, boundsSize } from '../shared/geometry';
import type { MosaicDevice, TileLayout } from '../shared/protocol';

interface LayoutEditorProps {
  devices: MosaicDevice[];
  onCommit: (deviceId: string, layout: TileLayout) => void;
}

interface DragState {
  pointerId: number;
  device: MosaicDevice;
  startX: number;
  startY: number;
}

export function LayoutEditor({ devices, onCommit }: LayoutEditorProps) {
  const [selectedId, setSelectedId] = useState<string | null>(devices[0]?.id ?? null);
  const [draft, setDraft] = useState<Record<string, TileLayout>>({});
  const drag = useRef<DragState | null>(null);
  const world = useMemo(
    () => boundsForTiles(devices.map((device) => draft[device.id] ?? device.layout)),
    [devices, draft]
  );
  const size = boundsSize(world);
  const padding = Math.max(size.width, size.height) * 0.14 + 80;
  const viewBox = `${world.minX - padding} ${world.minY - padding} ${size.width + padding * 2} ${size.height + padding * 2}`;
  const selected = devices.find((device) => device.id === selectedId) ?? devices[0];

  const beginDrag = (event: React.PointerEvent<SVGRectElement>, device: MosaicDevice) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId,
      device,
      startX: event.clientX,
      startY: event.clientY
    };
    setSelectedId(device.id);
  };
  const moveDrag = (event: React.PointerEvent<SVGSVGElement>) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const element = event.currentTarget;
    const rect = element.getBoundingClientRect();
    const scaleX = (size.width + padding * 2) / rect.width;
    const scaleY = (size.height + padding * 2) / rect.height;
    const current = draft[active.device.id] ?? active.device.layout;
    setDraft((previous) => ({
      ...previous,
      [active.device.id]: {
        ...current,
        x: active.device.layout.x + (event.clientX - active.startX) * scaleX,
        y: active.device.layout.y + (event.clientY - active.startY) * scaleY
      }
    }));
  };
  const endDrag = (event: React.PointerEvent<SVGSVGElement>) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    drag.current = null;
    const next = draft[active.device.id];
    if (next) onCommit(active.device.id, next);
  };
  const updateSelected = (field: 'x' | 'y' | 'rotation', value: number) => {
    if (!selected || !Number.isFinite(value)) return;
    const next = { ...(draft[selected.id] ?? selected.layout), [field]: value };
    setDraft((previous) => ({ ...previous, [selected.id]: next }));
  };
  const commitSelected = () => {
    if (!selected) return;
    onCommit(selected.id, draft[selected.id] ?? selected.layout);
  };

  return (
    <section className="layout-editor" aria-label="Mosaic layout editor">
      <div className="section-heading">
        <div>
          <span className="eyebrow">Calibrate</span>
          <h2>Place the real screens</h2>
        </div>
        <span className="muted">Drag tiles. Values use viewport pixels.</span>
      </div>
      <svg
        className="layout-map"
        viewBox={viewBox}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <rect
          x={world.minX - padding}
          y={world.minY - padding}
          width={size.width + padding * 2}
          height={size.height + padding * 2}
          fill="#0a171a"
        />
        {devices.map((device) => {
          const tile = draft[device.id] ?? device.layout;
          const selectedTile = selectedId === device.id;
          return (
            <g
              key={device.id}
              transform={`translate(${tile.x} ${tile.y}) rotate(${tile.rotation})`}
            >
              <rect
                className={selectedTile ? 'layout-tile selected' : 'layout-tile'}
                width={tile.width}
                height={tile.height}
                onPointerDown={(event) => beginDrag(event, device)}
              />
              <text x={tile.width / 2} y={tile.height / 2 - 5} textAnchor="middle">
                {device.label}
              </text>
              <text
                x={tile.width / 2}
                y={tile.height / 2 + 18}
                textAnchor="middle"
                className={device.connected ? 'tile-status online' : 'tile-status'}
              >
                {device.connected ? 'online' : 'offline'}
              </text>
            </g>
          );
        })}
      </svg>
      {selected && (
        <div className="tile-controls">
          <span className="tile-name">{selected.label}</span>
          <label>
            X
            <input
              aria-label="Tile x position"
              type="number"
              value={Math.round((draft[selected.id] ?? selected.layout).x)}
              onChange={(event) => updateSelected('x', Number(event.target.value))}
              onBlur={commitSelected}
            />
          </label>
          <label>
            Y
            <input
              aria-label="Tile y position"
              type="number"
              value={Math.round((draft[selected.id] ?? selected.layout).y)}
              onChange={(event) => updateSelected('y', Number(event.target.value))}
              onBlur={commitSelected}
            />
          </label>
          <label>
            Angle
            <input
              aria-label="Tile angle"
              type="number"
              value={Math.round((draft[selected.id] ?? selected.layout).rotation)}
              onChange={(event) => updateSelected('rotation', Number(event.target.value))}
              onBlur={commitSelected}
            />
          </label>
          <button
            type="button"
            className="ghost"
            onClick={() => {
              updateSelected('rotation', (draft[selected.id] ?? selected.layout).rotation - 90);
            }}
          >
            ↶ 90°
          </button>
          <button
            type="button"
            className="ghost"
            onClick={() => {
              updateSelected('rotation', (draft[selected.id] ?? selected.layout).rotation + 90);
            }}
          >
            ↷ 90°
          </button>
        </div>
      )}
    </section>
  );
}
