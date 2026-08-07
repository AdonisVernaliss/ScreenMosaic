import { describe, expect, it } from 'vitest';
import { boundsForTiles, fitImageInBounds, localToWorld, worldToLocal } from './geometry.js';
import type { TileLayout } from './protocol.js';

const tile: TileLayout = { x: 100, y: 50, width: 200, height: 100, rotation: 90 };

describe('mosaic geometry', () => {
  it('maps a local point into a rotated world tile', () => {
    expect(localToWorld({ x: 20, y: 10 }, tile)).toEqual({ x: 90, y: 70 });
  });

  it('inverts the world transform', () => {
    const point = { x: 45.5, y: 99.25 };
    const world = localToWorld(point, tile);
    const local = worldToLocal(world, tile);
    expect(local.x).toBeCloseTo(point.x, 8);
    expect(local.y).toBeCloseTo(point.y, 8);
  });

  it('includes rotated corners when finding world bounds', () => {
    const bounds = boundsForTiles([tile]);
    expect(bounds.minX).toBeCloseTo(0, 8);
    expect(bounds.minY).toBeCloseTo(50, 8);
    expect(bounds.maxX).toBeCloseTo(100, 8);
    expect(bounds.maxY).toBeCloseTo(250, 8);
  });

  it('letterboxes an image while preserving its aspect ratio', () => {
    expect(
      fitImageInBounds({ width: 400, height: 100 }, { minX: 0, minY: 0, maxX: 200, maxY: 200 })
    ).toEqual({ x: 0, y: 75, width: 200, height: 50 });
  });
});
