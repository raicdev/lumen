import { EditorView } from "@codemirror/view";
import { api } from "./rpc";
import { getSettings, onSettingsChange, updateSetting } from "./settings";
import { terminalService } from "./terminals";
import { clampZoomLevel, stepZoomLevel, zoomFactor } from "../../shared/window-zoom";

/**
 * Window zoom (window.zoomLevel, View: Zoom In / Zoom Out / Reset Zoom).
 *
 * The shell zooms the page natively (WebView2's ZoomFactor, like Electron's
 * zoom level): CSS pixels grow, so layout, CodeMirror's coordinates, xterm's
 * mouse selection, menus and drag & drop all stay right. Where the shell
 * cannot, CSS `zoom` on the root element stands in.
 *
 * The setting is stored with the other settings, so every window follows it.
 */

let applied: number | null = null;

function cssZoom(factor: number) {
  const root = document.documentElement;
  if (factor === 1) root.style.removeProperty("zoom");
  else root.style.setProperty("zoom", String(factor));
}

/** Editors and terminals measure their text again: their cells / line heights change with the zoom. */
function remeasure() {
  for (const element of document.querySelectorAll<HTMLElement>(".cm-editor")) EditorView.findFromDOM(element)?.requestMeasure();
  for (const instance of terminalService.getSnapshot().instances) terminalService.fit(instance.id);
}

function scheduleRemeasure() {
  // Once the page has its new size, and again after xterm noticed the new device pixel ratio.
  requestAnimationFrame(() => requestAnimationFrame(remeasure));
  setTimeout(remeasure, 250);
}

function apply() {
  const level = clampZoomLevel(getSettings()["window.zoomLevel"]);
  if (level === applied) return;
  applied = level;
  const factor = zoomFactor(level);
  void api()
    .request.windowSetZoom({ factor })
    .then(
      ({ ok }) => ok,
      () => false,
    )
    .then((native) => {
      if (applied !== level) return;
      cssZoom(native ? 1 : factor);
      scheduleRemeasure();
    });
}

let started = false;

/** Applies window.zoomLevel now and whenever it changes. */
export function startWindowZoom(): void {
  if (started) return;
  started = true;
  apply();
  onSettingsChange(apply);
}

export function windowZoomLevel(): number {
  return clampZoomLevel(getSettings()["window.zoomLevel"]);
}

export function zoomIn(): void {
  updateSetting("window.zoomLevel", stepZoomLevel(windowZoomLevel(), 1));
}

export function zoomOut(): void {
  updateSetting("window.zoomLevel", stepZoomLevel(windowZoomLevel(), -1));
}

export function zoomReset(): void {
  updateSetting("window.zoomLevel", 0);
}
