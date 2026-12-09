/**
 * Window zoom (window.zoomLevel) as in VS Code / Electron: level 0 is 100%,
 * each level above or below zooms 20% in or out (factor 1.2^level), and
 * levels may be fractional.
 */

export const ZOOM_LEVEL_MIN = -8;
export const ZOOM_LEVEL_MAX = 8;

/** A usable zoom level: finite and within the range (anything else is 0). */
export function clampZoomLevel(level: unknown): number {
  if (typeof level !== "number" || !Number.isFinite(level)) return 0;
  return Math.min(ZOOM_LEVEL_MAX, Math.max(ZOOM_LEVEL_MIN, level));
}

/** The zoom factor of a level (1 = 100%). */
export function zoomFactor(level: number): number {
  return 1.2 ** clampZoomLevel(level);
}

/** The level a zoom in (+1) / zoom out (-1) leads to; a fractional level steps to the next whole one. */
export function stepZoomLevel(level: number, step: 1 | -1): number {
  const current = clampZoomLevel(level);
  const next = step > 0 ? Math.floor(current) + 1 : Math.ceil(current) - 1;
  return clampZoomLevel(next);
}

/** The zoom of a level in percent, rounded (level 1 → 120). */
export function zoomPercent(level: number): number {
  return Math.round(zoomFactor(level) * 100);
}
