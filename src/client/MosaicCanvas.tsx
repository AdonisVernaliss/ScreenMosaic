import { useEffect, useRef } from 'react';
import { boundsForTiles, fitImageInBounds } from '../shared/geometry';
import type { MosaicDevice, PublicRoomState } from '../shared/protocol';

interface MosaicCanvasProps {
  room: PublicRoomState;
  deviceId: string;
  clockOffset: number;
  className?: string;
}

export function MosaicCanvas({ room, deviceId, clockOffset, className }: MosaicCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const imageSourceRef = useRef<string | null>(null);

  useEffect(() => {
    const source = room.scene.imageDataUrl;
    if (!source || imageSourceRef.current === source) return;
    imageSourceRef.current = source;
    const image = new Image();
    image.onload = () => {
      imageRef.current = image;
    };
    image.onerror = () => {
      imageRef.current = null;
    };
    image.src = source;
  }, [room.scene.imageDataUrl]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const device = room.devices.find((candidate) => candidate.id === deviceId);
    if (!canvas || !device) return;
    let frame = 0;
    const context = canvas.getContext('2d');
    if (!context) return;

    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
      const width = Math.max(1, Math.round(rect.width));
      const height = Math.max(1, Math.round(rect.height));
      if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
        canvas.width = width * dpr;
        canvas.height = height * dpr;
      }
      renderScene(
        context,
        width,
        height,
        dpr,
        room,
        device,
        Date.now() + clockOffset,
        imageRef.current
      );
      frame = window.requestAnimationFrame(draw);
    };
    draw();
    return () => window.cancelAnimationFrame(frame);
  }, [clockOffset, deviceId, room]);

  return <canvas aria-label="Distributed mosaic scene" className={className} ref={canvasRef} />;
}

function renderScene(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  dpr: number,
  room: PublicRoomState,
  device: MosaicDevice,
  serverNow: number,
  image: HTMLImageElement | null
): void {
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, width, height);
  context.fillStyle = '#071013';
  context.fillRect(0, 0, width, height);

  const bounds = boundsForTiles(room.devices.map((candidate) => candidate.layout));
  context.save();
  context.rotate((-device.layout.rotation * Math.PI) / 180);
  context.translate(-device.layout.x, -device.layout.y);

  paintBackdrop(context, bounds);
  const elapsedSeconds = room.scene.startedAt
    ? Math.max(0, serverNow - room.scene.startedAt) / 1_000
    : 0;
  if (room.scene.name === 'orb') paintOrb(context, bounds, elapsedSeconds);
  if (room.scene.name === 'scanner') paintScanner(context, bounds, elapsedSeconds);
  if (room.scene.name === 'image') paintImage(context, bounds, image);

  context.restore();

  if (!room.scene.running) {
    context.fillStyle = 'rgba(7, 16, 19, 0.36)';
    context.fillRect(0, 0, width, height);
  }
}

function paintBackdrop(
  context: CanvasRenderingContext2D,
  bounds: ReturnType<typeof boundsForTiles>
): void {
  const padding = 400;
  context.fillStyle = '#071013';
  context.fillRect(
    bounds.minX - padding,
    bounds.minY - padding,
    bounds.maxX - bounds.minX + padding * 2,
    bounds.maxY - bounds.minY + padding * 2
  );
  const grid = 80;
  context.strokeStyle = 'rgba(158, 245, 214, 0.055)';
  context.lineWidth = 1;
  context.beginPath();
  for (let x = Math.floor(bounds.minX / grid) * grid; x <= bounds.maxX; x += grid) {
    context.moveTo(x, bounds.minY - padding);
    context.lineTo(x, bounds.maxY + padding);
  }
  for (let y = Math.floor(bounds.minY / grid) * grid; y <= bounds.maxY; y += grid) {
    context.moveTo(bounds.minX - padding, y);
    context.lineTo(bounds.maxX + padding, y);
  }
  context.stroke();
}

function paintOrb(
  context: CanvasRenderingContext2D,
  bounds: ReturnType<typeof boundsForTiles>,
  elapsed: number
): void {
  const span = Math.max(1, bounds.maxX - bounds.minX);
  const phase = (elapsed * 0.11) % 1;
  const x = bounds.minX - 80 + phase * (span + 160);
  const y =
    (bounds.minY + bounds.maxY) / 2 +
    Math.sin(elapsed * 1.6) * Math.min(90, (bounds.maxY - bounds.minY) * 0.17);
  const glow = context.createRadialGradient(x, y, 0, x, y, 130);
  glow.addColorStop(0, 'rgba(247, 255, 183, 1)');
  glow.addColorStop(0.14, 'rgba(160, 255, 213, 0.9)');
  glow.addColorStop(0.5, 'rgba(74, 244, 187, 0.23)');
  glow.addColorStop(1, 'rgba(74, 244, 187, 0)');
  context.fillStyle = glow;
  context.beginPath();
  context.arc(x, y, 130, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = '#eaffcf';
  context.beginPath();
  context.arc(x, y, 18, 0, Math.PI * 2);
  context.fill();
}

function paintScanner(
  context: CanvasRenderingContext2D,
  bounds: ReturnType<typeof boundsForTiles>,
  elapsed: number
): void {
  const span = Math.max(1, bounds.maxY - bounds.minY);
  const phase = (elapsed * 0.18) % 1;
  const y = bounds.minY - 40 + phase * (span + 80);
  const gradient = context.createLinearGradient(0, y - 28, 0, y + 28);
  gradient.addColorStop(0, 'rgba(95, 255, 206, 0)');
  gradient.addColorStop(0.45, 'rgba(95, 255, 206, 0.12)');
  gradient.addColorStop(0.5, 'rgba(237, 255, 203, 0.95)');
  gradient.addColorStop(0.55, 'rgba(95, 255, 206, 0.12)');
  gradient.addColorStop(1, 'rgba(95, 255, 206, 0)');
  context.fillStyle = gradient;
  context.fillRect(bounds.minX - 300, y - 42, bounds.maxX - bounds.minX + 600, 84);
}

function paintImage(
  context: CanvasRenderingContext2D,
  bounds: ReturnType<typeof boundsForTiles>,
  image: HTMLImageElement | null
): void {
  if (!image || !image.complete || image.naturalWidth === 0) return;
  const frame = fitImageInBounds(
    { width: image.naturalWidth, height: image.naturalHeight },
    bounds
  );
  context.drawImage(image, frame.x, frame.y, frame.width, frame.height);
}
