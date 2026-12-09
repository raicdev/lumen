/**
 * Editor font zoom (Editor Font Zoom In / Out / Reset), like VS Code's EditorZoom: a level on top
 * of editor.fontSize, so zooming never changes the user's configured size and reset returns to it.
 * Kept in its own storage entry, so it lasts across reloads and every window follows a change.
 */

const STORAGE_KEY = "lumen.editorZoomLevel";

/** VS Code's range: 5 steps down, 20 up. */
const MIN_LEVEL = -5;
const MAX_LEVEL = 20;

export function clampZoomLevel(value: number): number {
  return Number.isFinite(value) ? Math.min(MAX_LEVEL, Math.max(MIN_LEVEL, Math.round(value))) : 0;
}

/** `fontSize` at a zoom level: each step is 10% of the configured size, like VS Code. */
export function zoomedFontSize(fontSize: number, zoomLevel: number): number {
  return Math.max(1, Math.round(fontSize * (1 + clampZoomLevel(zoomLevel) * 0.1) * 100) / 100);
}

function load(): number {
  try {
    return clampZoomLevel(Number(localStorage.getItem(STORAGE_KEY) ?? 0));
  } catch {
    return 0;
  }
}

let level = typeof localStorage === "undefined" ? 0 : load();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function getEditorZoomLevel(): number {
  return level;
}

export function setEditorZoomLevel(next: number): void {
  const clamped = clampZoomLevel(next);
  if (clamped === level) return;
  level = clamped;
  try {
    if (level) localStorage.setItem(STORAGE_KEY, String(level));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
  notify();
}

export function onEditorZoomChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The font size editors use: editor.fontSize at the current zoom level. */
export function editorFontSize(fontSize: number): number {
  return zoomedFontSize(fontSize, level);
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.storageArea !== localStorage || (event.key !== null && event.key !== STORAGE_KEY)) return;
    const next = load();
    if (next === level) return;
    level = next;
    notify();
  });
}
