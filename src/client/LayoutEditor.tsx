import { useRef, useState } from 'react';
import { panLayoutView, viewForTiles, zoomLayoutView, type LayoutView } from './layout-viewport';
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

interface PanState {
  pointerId: number;
  startX: number;
  startY: number;
  view: LayoutView;
}

export function LayoutEditor({ devices, onCommit }: LayoutEditorProps) {
  const [selectedId, setSelectedId] = useState<string | null>(devices[0]?.id ?? null);
  const [draft, setDraft] = useState<Record<string, TileLayout>>({});
  const [view, setView] = useState<LayoutView>(() =>
    viewForTiles(devices.map((device) => device.layout))
  );
  const drag = useRef<DragState | null>(null);
  const pan = useRef<PanState | null>(null);
  const selected = devices.find((device) => device.id === selectedId) ?? devices[0];
  const selectedLayout = selected ? (draft[selected.id] ?? selected.layout) : null;
  const viewBox = `${view.minX} ${view.minY} ${view.width} ${view.height}`;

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
  const beginPan = (event: React.PointerEvent<SVGRectElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    pan.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      view
    };
  };
  const moveMap = (event: React.PointerEvent<SVGSVGElement>) => {
    const activeDrag = drag.current;
    if (activeDrag?.pointerId === event.pointerId) {
      const rect = event.currentTarget.getBoundingClientRect();
      const current = draft[activeDrag.device.id] ?? activeDrag.device.layout;
      setDraft((previous) => ({
        ...previous,
        [activeDrag.device.id]: {
          ...current,
          x:
            activeDrag.device.layout.x +
            ((event.clientX - activeDrag.startX) * view.width) / Math.max(1, rect.width),
          y:
            activeDrag.device.layout.y +
            ((event.clientY - activeDrag.startY) * view.height) / Math.max(1, rect.height)
        }
      }));
      return;
    }
    const activePan = pan.current;
    if (activePan?.pointerId !== event.pointerId) return;
    const rect = event.currentTarget.getBoundingClientRect();
    setView(
      panLayoutView(
        activePan.view,
        event.clientX - activePan.startX,
        event.clientY - activePan.startY,
        {
          width: rect.width,
          height: rect.height
        }
      )
    );
  };
  const endMap = (event: React.PointerEvent<SVGSVGElement>) => {
    const activeDrag = drag.current;
    if (activeDrag?.pointerId === event.pointerId) {
      drag.current = null;
      const next = draft[activeDrag.device.id];
      if (next) onCommit(activeDrag.device.id, next);
    }
    if (pan.current?.pointerId === event.pointerId) pan.current = null;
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
  const focus = (device: MosaicDevice) => {
    setSelectedId(device.id);
    setView(viewForTiles([draft[device.id] ?? device.layout]));
  };

  return (
    <section className="layout-editor" aria-label="Mosaic layout editor">
      <div className="section-heading">
        <div>
          <span className="eyebrow">Calibrate</span>
          <h2>Place the real screens</h2>
        </div>
        <span className="muted">Select, zoom, or drag the map to place each screen.</span>
      </div>
      <div className="layout-map-frame">
        <div className="layout-map-tools" aria-label="Layout map controls">
          <button
            aria-label="Zoom in"
            className="map-tool"
            type="button"
            onClick={() => setView((current) => zoomLayoutView(current, 0.72))}
          >
            +
          </button>
          <button
            aria-label="Zoom out"
            className="map-tool"
            type="button"
            onClick={() => setView((current) => zoomLayoutView(current, 1.38))}
          >
            −
          </button>
          <button
            className="map-tool map-tool-word"
            type="button"
            onClick={() =>
              setView(viewForTiles(devices.map((device) => draft[device.id] ?? device.layout)))
            }
          >
            Fit
          </button>
        </div>
        <svg
          className="layout-map"
          viewBox={viewBox}
          onPointerMove={moveMap}
          onPointerUp={endMap}
          onPointerCancel={endMap}
          onWheel={(event) => {
            event.preventDefault();
            setView((current) => zoomLayoutView(current, event.deltaY > 0 ? 1.2 : 0.83));
          }}
        >
          <rect
            className="layout-map-background"
            x={view.minX}
            y={view.minY}
            width={view.width}
            height={view.height}
            onPointerDown={beginPan}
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
      </div>
      <div className="screen-picker" aria-label="Select a screen on the map">
        {devices.map((device) => (
          <button
            className={
              device.id === selectedId ? 'screen-picker-item selected' : 'screen-picker-item'
            }
            key={device.id}
            type="button"
            onClick={() => focus(device)}
          >
            <span className={device.connected ? 'dot online' : 'dot'} />
            <span>{device.label}</span>
          </button>
        ))}
      </div>
      {selected && selectedLayout && (
        <div className="tile-controls">
          <span className="tile-name">{selected.label}</span>
          <button className="ghost" type="button" onClick={() => focus(selected)}>
            Focus map
          </button>
          <label>
            X
            <input
              aria-label="Tile x position"
              type="number"
              value={Math.round(selectedLayout.x)}
              onChange={(event) => updateSelected('x', Number(event.target.value))}
              onBlur={commitSelected}
            />
          </label>
          <label>
            Y
            <input
              aria-label="Tile y position"
              type="number"
              value={Math.round(selectedLayout.y)}
              onChange={(event) => updateSelected('y', Number(event.target.value))}
              onBlur={commitSelected}
            />
          </label>
          <label>
            Angle
            <input
              aria-label="Tile angle"
              type="number"
              value={Math.round(selectedLayout.rotation)}
              onChange={(event) => updateSelected('rotation', Number(event.target.value))}
              onBlur={commitSelected}
            />
          </label>
          <button
            type="button"
            className="ghost"
            onClick={() => updateSelected('rotation', selectedLayout.rotation - 90)}
          >
            ↶ 90°
          </button>
          <button
            type="button"
            className="ghost"
            onClick={() => updateSelected('rotation', selectedLayout.rotation + 90)}
          >
            ↷ 90°
          </button>
        </div>
      )}
    </section>
  );
}
