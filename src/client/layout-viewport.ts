import { boundsForTiles, boundsSize } from '../shared/geometry.js';
import type { TileLayout } from '../shared/protocol.js';

export interface LayoutView {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

const FIT_PADDING = 80;
const MIN_VIEW_SIZE = 48;

export function viewForTiles(tiles: TileLayout[], padding = FIT_PADDING): LayoutView {
  const bounds = boundsForTiles(tiles);
  const size = boundsSize(bounds);
  return {
    minX: bounds.minX - padding,
    minY: bounds.minY - padding,
    width: size.width + padding * 2,
    height: size.height + padding * 2
  };
}

export function zoomLayoutView(view: LayoutView, factor: number): LayoutView {
  const width = Math.max(MIN_VIEW_SIZE, view.width * factor);
  const height = Math.max(MIN_VIEW_SIZE, view.height * factor);
  return {
    minX: view.minX + (view.width - width) / 2,
    minY: view.minY + (view.height - height) / 2,
    width,
    height
  };
}

export function panLayoutView(
  view: LayoutView,
  screenDeltaX: number,
  screenDeltaY: number,
  viewport: ViewportSize
): LayoutView {
  return {
    ...view,
    minX: view.minX - (screenDeltaX * view.width) / Math.max(1, viewport.width),
    minY: view.minY - (screenDeltaY * view.height) / Math.max(1, viewport.height)
  };
}
