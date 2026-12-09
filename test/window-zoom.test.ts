import { test } from "node:test";
import assert from "node:assert/strict";
import { ZOOM_LEVEL_MAX, ZOOM_LEVEL_MIN, clampZoomLevel, stepZoomLevel, zoomFactor, zoomPercent } from "../src/shared/window-zoom.ts";

/**
 * Window zoom (window.zoomLevel): levels and factors.
 *
 *   node --test test/window-zoom.test.ts
 */

test("each level zooms 20% (factor 1.2^level), like Electron's zoom levels", () => {
  assert.equal(zoomFactor(0), 1);
  assert.equal(zoomFactor(1), 1.2);
  assert.ok(Math.abs(zoomFactor(-1) - 1 / 1.2) < 1e-12);
  assert.equal(zoomPercent(0), 100);
  assert.equal(zoomPercent(1), 120);
  assert.equal(zoomPercent(2), 144);
  assert.equal(zoomPercent(-1), 83);
  assert.equal(zoomPercent(0.5), 110);
});

test("levels are clamped, and anything that is not a finite number is 0", () => {
  assert.equal(clampZoomLevel(3), 3);
  assert.equal(clampZoomLevel(1.5), 1.5);
  assert.equal(clampZoomLevel(100), ZOOM_LEVEL_MAX);
  assert.equal(clampZoomLevel(-100), ZOOM_LEVEL_MIN);
  assert.equal(clampZoomLevel(Number.NaN), 0);
  assert.equal(clampZoomLevel(Number.POSITIVE_INFINITY), 0);
  assert.equal(clampZoomLevel("2"), 0);
  assert.equal(clampZoomLevel(undefined), 0);
  // The factor stays within what WebView2 accepts (25%–500%).
  assert.ok(zoomFactor(ZOOM_LEVEL_MIN) >= 0.2 && zoomFactor(ZOOM_LEVEL_MAX) <= 5);
});

test("zoom in / out step by one level, a fractional level to the next whole one", () => {
  assert.equal(stepZoomLevel(0, 1), 1);
  assert.equal(stepZoomLevel(0, -1), -1);
  assert.equal(stepZoomLevel(1.5, 1), 2);
  assert.equal(stepZoomLevel(1.5, -1), 1);
  assert.equal(stepZoomLevel(-0.5, 1), 0);
  assert.equal(stepZoomLevel(-0.5, -1), -1);
  assert.equal(stepZoomLevel(ZOOM_LEVEL_MAX, 1), ZOOM_LEVEL_MAX);
  assert.equal(stepZoomLevel(ZOOM_LEVEL_MIN, -1), ZOOM_LEVEL_MIN);
});
