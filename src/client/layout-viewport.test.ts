import { describe, expect, it } from 'vitest';
import { panLayoutView, viewForTiles, zoomLayoutView } from './layout-viewport.js';

describe('layout viewport', () => {
  it('zooms around the centre without moving it', () => {
    const view = { minX: 0, minY: 0, width: 400, height: 200 };

    expect(zoomLayoutView(view, 0.5)).toEqual({ minX: 100, minY: 50, width: 200, height: 100 });
  });

  it('pans from screen pixels using the current SVG scale', () => {
    const view = { minX: 100, minY: 40, width: 600, height: 300 };

    expect(panLayoutView(view, 120, -60, { width: 300, height: 150 })).toEqual({
      minX: -140,
      minY: 160,
      width: 600,
      height: 300
    });
  });

  it('adds breathing room when fitting every screen', () => {
    const view = viewForTiles([
      { x: 0, y: 0, width: 100, height: 200, rotation: 0 },
      { x: 160, y: 0, width: 100, height: 200, rotation: 0 }
    ]);

    expect(view).toEqual({ minX: -80, minY: -80, width: 420, height: 360 });
  });
});
