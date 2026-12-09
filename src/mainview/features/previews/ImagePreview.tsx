import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { fitScale, formatFileSize, imageMimeType, PIXELATION_THRESHOLD, ZOOM_LEVELS, zoomStep } from "../../../shared/previews";
import { t } from "../../lib/i18n";
import { api as rpc } from "../../lib/rpc";
import type { ViewFeatureApi } from "../types";
import { readFileBytes, samePath } from "./files";

/**
 * The image preview editor (VS Code's imagePreview.previewEditor): the image
 * centred on a checkerboard, fitted to the editor until zoomed (click, Alt+click,
 * Ctrl+wheel / pinch, + and -, 0 to fit), with its size and zoom at the bottom
 * right. It reloads when the file changes on disk.
 */

/** Images above this are not loaded (they travel base64-encoded from the main process). */
const MAX_IMAGE_BYTES = 256 * 1024 * 1024;
const MIN_SCALE = ZOOM_LEVELS[0];
const MAX_SCALE = ZOOM_LEVELS[ZOOM_LEVELS.length - 1]!;
/** Ctrl+wheel / pinch: each notch scales by this much. */
const WHEEL_FACTOR = 0.075;

type Loaded = { url: string; size: number; version: string };
type State = { status: "loading" } | { status: "error"; message: string; tooLarge?: boolean } | { status: "ready"; image: Loaded };
type Zoom = number | "fit";

const clampScale = (scale: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

export function ImagePreview({ path, api }: { path: string; api: ViewFeatureApi }) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [broken, setBroken] = useState(false);
  const [zoom, setZoom] = useState<Zoom>("fit");
  const [box, setBox] = useState({ width: 0, height: 0 });
  const containerRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  /** The point under the pointer (fractions of the image and its screen position) kept in place by the next zoom. */
  const anchor = useRef<{ fx: number; fy: number; x: number; y: number } | null>(null);
  const urlRef = useRef<string | null>(null);
  const versionRef = useRef<string | null>(null);

  const load = useCallback(
    async (reload: boolean) => {
      if (!reload) setState({ status: "loading" });
      // The user opened this image: it is read even from a network share (a Markdown file's images are not).
      const result = await readFileBytes(path, imageMimeType(path) ?? "application/octet-stream", MAX_IMAGE_BYTES, true);
      if ("error" in result) {
        setState(
          result.tooLarge
            ? { status: "error", message: t("The image is too large to display ({0}).", formatFileSize(result.size ?? 0)), tooLarge: true }
            : { status: "error", message: t("The image could not be loaded: {0}", result.error) },
        );
        return;
      }
      if (reload && result.version === versionRef.current) return;
      versionRef.current = result.version;
      const url = URL.createObjectURL(result.blob);
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = url;
      setBroken(false);
      setState({ status: "ready", image: { url, size: result.size, version: result.version } });
    },
    [path],
  );

  useEffect(() => {
    void load(false);
    const unsubscribe = api.onFilesChanged((paths) => {
      if (paths.some((changed) => samePath(changed, path))) void load(true);
    });
    return () => {
      unsubscribe();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
      versionRef.current = null;
    };
  }, [api, path, load]);

  // The editor's size (the fitted scale follows it).
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(() => setBox({ width: container.clientWidth, height: container.clientHeight }));
    observer.observe(container);
    return () => observer.disconnect();
  }, [state.status]);

  const sized = !!natural && natural.width > 0 && natural.height > 0;
  const fit = sized ? fitScale(natural.width, natural.height, Math.max(0, box.width - 2), Math.max(0, box.height - 2)) : 1;
  const scale = zoom === "fit" ? fit : zoom;

  const zoomTo = useCallback((next: Zoom, at?: { x: number; y: number }) => {
    const image = imageRef.current;
    const container = containerRef.current;
    if (image && container) {
      const rect = image.getBoundingClientRect();
      const view = container.getBoundingClientRect();
      const x = at?.x ?? view.left + view.width / 2;
      const y = at?.y ?? view.top + view.height / 2;
      anchor.current = rect.width && rect.height ? { fx: (x - rect.left) / rect.width, fy: (y - rect.top) / rect.height, x, y } : null;
    }
    setZoom(next === "fit" ? "fit" : clampScale(next));
  }, []);

  // Keep the anchored point under the pointer after a zoom.
  useLayoutEffect(() => {
    const point = anchor.current;
    anchor.current = null;
    const image = imageRef.current;
    const container = containerRef.current;
    if (!point || !image || !container) return;
    const rect = image.getBoundingClientRect();
    container.scrollLeft += rect.left + point.fx * rect.width - point.x;
    container.scrollTop += rect.top + point.fy * rect.height - point.y;
  }, [scale]);

  const step = (direction: 1 | -1, at?: { x: number; y: number }) => zoomTo(zoomStep(scale, direction), at);

  // Ctrl+wheel (and touchpad pinch, which arrives as one) zooms; a non-passive listener so the page does not zoom.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const delta = Math.sign(event.deltaY);
      if (!delta) return;
      zoomTo(scale * (1 - delta * WHEEL_FACTOR), { x: event.clientX, y: event.clientY });
    };
    container.addEventListener("wheel", onWheel, { passive: false });
    return () => container.removeEventListener("wheel", onWheel);
  }, [scale, zoomTo, state.status]);

  const pickZoom = async () => {
    const levels = [...ZOOM_LEVELS];
    const picked = await api.showQuickPick([{ label: t("Whole Image") }, ...levels.map((level) => ({ label: `${Math.round(level * 100)}%` }))], {
      placeholder: t("Select zoom level"),
    });
    const index = picked?.[0];
    if (index === undefined) return;
    zoomTo(index === 0 ? "fit" : levels[index - 1]!);
    containerRef.current?.focus();
  };

  if (state.status !== "ready") {
    return (
      <div className="preview-message">
        {state.status === "loading" ? (
          <p className="muted">{t("Loading…")}</p>
        ) : (
          <>
            <p>{state.message}</p>
            {state.tooLarge && (
              <button type="button" className="preview-message-button" onClick={() => void rpc().request.showInFolder({ path })}>
                {t("Reveal in File Explorer")}
              </button>
            )}
          </>
        )}
      </div>
    );
  }

  const width = sized ? Math.max(1, Math.round(natural.width * scale)) : undefined;
  const height = sized ? Math.max(1, Math.round(natural.height * scale)) : undefined;
  const zoomLabel = zoom === "fit" ? t("Whole Image ({0}%)", Math.round(scale * 100)) : `${Math.round(scale * 100)}%`;

  return (
    <div className="image-preview-editor">
      <div
        ref={containerRef}
        className={`image-preview${zoom === "fit" ? " fit" : ""}${scale >= PIXELATION_THRESHOLD ? " pixelated" : ""}`}
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.ctrlKey || event.metaKey || event.altKey) return;
          if (event.key === "+" || event.key === "=") step(1);
          else if (event.key === "-" || event.key === "_") step(-1);
          else if (event.key === "0") zoomTo("fit");
          else return;
          event.preventDefault();
          event.stopPropagation();
        }}
        onMouseDown={(event) => {
          // Keep the keyboard focus here for + / - (the click itself zooms on mouse up).
          if (event.button === 0) containerRef.current?.focus({ preventScroll: true });
        }}
        onClick={(event) => {
          if (event.button !== 0 || event.target !== imageRef.current) return;
          step(event.altKey ? -1 : 1, { x: event.clientX, y: event.clientY });
        }}
      >
        {broken ? (
          <p className="preview-message muted">{t("The image could not be displayed.")}</p>
        ) : (
          <img
            ref={imageRef}
            key={state.image.url}
            src={state.image.url}
            alt={path}
            draggable={false}
            className={`image-preview-image${sized ? "" : " unsized"}${cursorClass(scale)}`}
            style={width && height ? { width, height } : undefined}
            onLoad={(event) => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
            onError={() => setBroken(true)}
          />
        )}
      </div>
      <div className="image-preview-status">
        {sized && <span>{`${natural.width} × ${natural.height}`}</span>}
        <span>{formatFileSize(state.image.size)}</span>
        <button type="button" className="image-preview-zoom" title={t("Select zoom level")} onClick={() => void pickZoom()}>
          {zoomLabel}
        </button>
      </div>
    </div>
  );
}

/** Zoom-in cursor until the largest level. */
function cursorClass(scale: number): string {
  return scale >= MAX_SCALE - 1e-6 ? "" : " zoom-in";
}
