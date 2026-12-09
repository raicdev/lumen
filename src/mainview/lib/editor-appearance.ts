import type { Extension } from "@codemirror/state";
import { EditorView, layer, type LayerMarker } from "@codemirror/view";
import type { Settings } from "./settings";

/**
 * Editor settings that only change how the text looks: editor.rulers, editor.fontLigatures,
 * editor.cursorStyle and editor.smoothScrolling (`fontSize`: editor.fontSize at the zoom level).
 */
export function appearanceExtensions(s: Settings, fontSize: number): Extension[] {
  const ligatures = s["editor.fontLigatures"] === true;
  return [
    rulers(rulerColumns(s["editor.rulers"])),
    EditorView.theme({
      // VS Code turns ligatures off unless asked: fonts like Cascadia Code have them on by default.
      ".cm-content": ligatures
        ? { fontVariantLigatures: "normal", fontFeatureSettings: '"liga" on, "calt" on' }
        : { fontVariantLigatures: "none", fontFeatureSettings: '"liga" off, "calt" off' },
      // `ch` in the cursor styles is a character of the editor font.
      ".cm-cursorLayer": { fontSize: `${fontSize}px` },
      ...cursorStyle(s["editor.cursorStyle"]),
      ...(s["editor.smoothScrolling"] ? { ".cm-scroller": { scrollBehavior: "smooth" } } : {}),
    }),
  ];
}

const CURSOR_COLOR = "var(--vscode-editorCursor-foreground)";

/**
 * The cursor rules are `!important` and one class more specific than the 1.5px line in
 * styles/core/editor.css (itself `!important` to beat CodeMirror's base theme).
 */
const CURSOR = "& .cm-cursorLayer .cm-cursor";

function cursorStyle(style: Settings["editor.cursorStyle"]): Record<string, Record<string, string>> {
  const box = { borderLeft: "none !important", marginLeft: "0", width: "1ch", boxSizing: "border-box" };
  switch (style) {
    case "line-thin":
      return { [CURSOR]: { borderLeftWidth: "1px !important", marginLeft: "-0.5px" } };
    case "block":
      // Half transparent, so the character under it stays readable in light and dark themes.
      return { [CURSOR]: { ...box, backgroundColor: CURSOR_COLOR, opacity: "0.5" } };
    case "block-outline":
      return { [CURSOR]: { ...box, border: `1px solid ${CURSOR_COLOR} !important` } };
    case "underline":
      return { [CURSOR]: { ...box, borderBottom: `2px solid ${CURSOR_COLOR} !important` } };
    case "underline-thin":
      return { [CURSOR]: { ...box, borderBottom: `1px solid ${CURSOR_COLOR} !important` } };
    default:
      return {};
  }
}

type Ruler = { column: number; color?: string };

/** editor.rulers: numbers, or `{ column, color }` objects as VS Code also accepts in settings.json. */
export function rulerColumns(value: unknown): Ruler[] {
  if (!Array.isArray(value)) return [];
  const rulers: Ruler[] = [];
  for (const item of value as unknown[]) {
    const column = typeof item === "number" ? item : (item as { column?: unknown } | null)?.column;
    if (typeof column !== "number" || !Number.isFinite(column) || column < 0) continue;
    const color = (item as { color?: unknown } | null)?.color;
    rulers.push({ column: Math.round(column), ...(typeof color === "string" && color ? { color } : {}) });
  }
  return rulers;
}

class RulerMarker implements LayerMarker {
  readonly left: number;
  readonly height: number;
  readonly color: string | undefined;

  constructor(left: number, height: number, color: string | undefined) {
    this.left = left;
    this.height = height;
    this.color = color;
  }

  eq(other: LayerMarker): boolean {
    return other instanceof RulerMarker && other.left === this.left && other.height === this.height && other.color === this.color;
  }

  draw(): HTMLElement {
    const element = document.createElement("div");
    element.className = "cm-ruler";
    this.adjust(element);
    return element;
  }

  update(element: HTMLElement, previous: LayerMarker): boolean {
    if (!(previous instanceof RulerMarker)) return false;
    this.adjust(element);
    return true;
  }

  private adjust(element: HTMLElement): void {
    element.style.left = `${this.left}px`;
    element.style.height = `${this.height}px`;
    element.style.borderLeftColor = this.color ?? "";
  }
}

const rulerTheme = EditorView.baseTheme({
  ".cm-ruler": { position: "absolute", top: "0", width: "0", borderLeft: "1px solid", pointerEvents: "none" },
  "&dark .cm-ruler": { borderLeftColor: "var(--vscode-editorRuler-foreground, #5a5a5a)" },
  "&light .cm-ruler": { borderLeftColor: "var(--vscode-editorRuler-foreground, #d3d3d3)" },
});

/** Vertical lines at character columns, behind the text, scrolling with it. */
function rulers(columns: Ruler[]): Extension {
  if (!columns.length) return [];
  return [
    rulerTheme,
    layer({
      above: false,
      class: "cm-rulers",
      update: (update) => update.geometryChanged || update.viewportChanged || update.docChanged,
      markers(view) {
        const scroller = view.scrollDOM.getBoundingClientRect();
        const base = scroller.left - view.scrollDOM.scrollLeft * view.scaleX;
        // Column 0 is where a line's text starts, after the line's own padding.
        const line = view.contentDOM.querySelector<HTMLElement>(".cm-line");
        const padding = line ? parseFloat(getComputedStyle(line).paddingLeft) || 0 : 0;
        const start = (view.contentDOM.getBoundingClientRect().left - base) / view.scaleX + padding;
        const height = Math.max(view.contentHeight, view.scrollDOM.clientHeight);
        return columns.map(({ column, color }) => new RulerMarker(Math.round(start + column * view.defaultCharacterWidth), height, color));
      },
    }),
  ];
}
