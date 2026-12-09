import { countColumn, RangeSetBuilder, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, RectangleMarker, ViewPlugin, layer, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { language, syntaxTree } from "@codemirror/language";
import { excludedRanges, scanBrackets, type BracketVisitor, type OpenBracket } from "./bracket-scan";
import { themeColor } from "./theme";

/**
 * Bracket pair colorization (editor.bracketPairColorization.enabled) and
 * bracket pair guides (editor.guides.bracketPairs), like VS Code: (), [] and
 * {} are colored by nesting level, cycling through the theme's
 * editorBracketHighlight.foreground1..6 colors (transparent ones are skipped),
 * closers without an opener get editorBracketHighlight.unexpectedBracket.foreground.
 * Brackets in strings and comments do not count.
 *
 * Only the viewport is decorated. The nesting at its start comes from
 * checkpoints (the open bracket stack every CHECKPOINT_LINES lines), scanned
 * once and kept until an edit before them, so scrolling and typing never
 * rescan the whole document.
 */

export type BracketPairsOptions = { colorize: boolean; guides: "false" | "active" | "true" };

const CHECKPOINT_LINES = 128;
/** How far the closer of the cursor's pair is looked for. */
const MAX_PAIR_SCAN = 500_000;
const PAIR_SCAN_CHUNK = 16_384;
const COLOR_COUNT = 6;

type Checkpoint = { pos: number; stack: OpenBracket[]; /** Scanned with the syntax tree covering it. */ exact: boolean };

/** A bracket pair guide: from the line after `openLine` to the line before `closeLine` (null: past the viewport). */
type Guide = { openPos: number; closePos: number | null; depth: number; active: boolean };

function isTransparent(color: string | undefined): boolean {
  if (!color) return true;
  const value = color.trim().toLowerCase();
  if (value === "transparent") return true;
  if (/^#[0-9a-f]{4}$/.test(value)) return value[4] === "0";
  if (/^#[0-9a-f]{8}$/.test(value)) return value.endsWith("00");
  const rgb = /^rgba?\((.*)\)$/.exec(value);
  if (!rgb) return false;
  const parts = rgb[1]!.split(/[\s,/]+/).filter(Boolean);
  return parts.length === 4 && parseFloat(parts[3]!) === 0;
}

/** The bracket colors of the active theme: the indexes (1-based) of the non-transparent ones. */
function themeBracketColors(): number[] {
  const out: number[] = [];
  for (let i = 1; i <= COLOR_COUNT; i++) if (!isTransparent(themeColor(`editorBracketHighlight.foreground${i}`))) out.push(i);
  return out;
}

const colorMarks = Array.from({ length: COLOR_COUNT }, (_, i) => Decoration.mark({ class: `cm-bracket-c${i + 1}` }));
const unexpectedMark = Decoration.mark({ class: "cm-bracket-unexpected" });

class BracketPlugin {
  decorations: DecorationSet = Decoration.none;
  guides: Guide[] = [];
  /** All the pairs of the viewport (editor.guides.bracketPairs: true). */
  #viewportGuides: Guide[] = [];
  #checkpoints: Checkpoint[] = [{ pos: 0, stack: [], exact: true }];
  #colors: number[] = themeBracketColors();
  /** The cursor's pair, kept while the cursor stays in it. */
  #activePair: { openPos: number; closePos: number | null; depth: number } | null = null;
  readonly view: EditorView;
  readonly options: BracketPairsOptions;

  constructor(view: EditorView, options: BracketPairsOptions) {
    this.view = view;
    this.options = options;
    this.#rebuild();
  }

  update(update: ViewUpdate) {
    const oldTree = syntaxTree(update.startState);
    const tree = syntaxTree(update.state);
    let dirty = update.viewportChanged;
    if (update.docChanged) {
      let first = Infinity;
      update.changes.iterChangedRanges((fromA) => (first = Math.min(first, fromA)));
      this.#checkpoints = this.#checkpoints.filter((cp) => cp.pos <= first);
      this.#activePair = null;
      dirty = true;
    } else if (oldTree !== tree) {
      // Another language: everything again. More of the document parsed: what was scanned without the tree.
      if (oldTree.type !== tree.type || update.startState.facet(language) !== update.state.facet(language)) {
        this.#checkpoints = [{ pos: 0, stack: [], exact: true }];
        dirty = true;
      } else {
        // The parse reached checkpoints scanned without it: those and everything after them again.
        const stale = this.#checkpoints.findIndex((cp) => !cp.exact && cp.pos <= tree.length);
        if (stale > 0) this.#checkpoints.length = stale;
        if (stale > 0 || oldTree.length < update.view.viewport.to) dirty = true;
      }
      if (dirty) this.#activePair = null;
    }
    const colors = themeBracketColors();
    if (colors.join() !== this.#colors.join()) {
      this.#colors = colors;
      dirty = true;
    }
    if (dirty) this.#rebuild();
    else if (update.selectionSet && this.options.guides !== "false") this.#markActive();
  }

  destroy() {
    if (bracketPlugins.get(this.view) === this) bracketPlugins.delete(this.view);
  }

  /** Whether the document has brackets to color at all (plain text has no language). */
  get #active(): boolean {
    return !!this.view.state.facet(language);
  }

  /** The viewport's decorations and guides. */
  #rebuild() {
    const view = this.view;
    this.#viewportGuides = [];
    if (!this.#active) {
      this.decorations = Decoration.none;
      this.guides = [];
      return;
    }
    const colors = this.#colors;
    const colorize = this.options.colorize && colors.length > 0;
    const all = this.options.guides === "true";
    const builder = new RangeSetBuilder<Decoration>();
    if (colorize || all) {
      const { from, to } = view.viewport;
      const guides = this.#viewportGuides;
      const mark = (pos: number, depth: number) => builder.add(pos, pos + 1, colorMarks[colors[depth % colors.length]! - 1]!);
      const stack = this.stackAt(from);
      // Pairs opened before the viewport and closed in it are reported by `close` too.
      this.#scan(from, to, stack, {
        open: colorize ? mark : undefined,
        close: (pos, depth, openPos) => {
          if (colorize) mark(pos, depth);
          if (all) guides.push({ openPos, closePos: pos, depth, active: false });
        },
        unexpected: colorize ? (pos) => builder.add(pos, pos + 1, unexpectedMark) : undefined,
      });
      if (all) stack.forEach((open, depth) => guides.push({ openPos: open.pos, closePos: null, depth, active: false }));
    }
    this.decorations = builder.finish();
    this.#markActive();
  }

  /** The guides with the cursor's pair marked active. */
  #markActive() {
    const guides = this.#viewportGuides.map((guide) => ({ ...guide }));
    const pair = this.options.guides !== "false" && this.#active ? this.#cursorPair() : null;
    if (pair) {
      const same = guides.find((guide) => guide.openPos === pair.openPos);
      if (same) same.active = true;
      else guides.push({ ...pair, active: true });
    }
    this.guides = guides;
  }

  /** Scan [from, to) with the syntax tree's strings and comments left out. */
  #scan(from: number, to: number, stack: OpenBracket[], visitor?: BracketVisitor) {
    if (to <= from) return;
    const state = this.view.state;
    const excluded = excludedRanges(syntaxTree(state), from, to, (pos) => state.doc.sliceString(pos, pos + 1));
    scanBrackets(state.doc.sliceString(from, to), from, stack, excluded, visitor);
  }

  /** The open brackets before `pos` (outermost first), from the nearest checkpoint. */
  stackAt(pos: number): OpenBracket[] {
    const state = this.view.state;
    const doc = state.doc;
    let index = this.#checkpoints.length - 1;
    while (index > 0 && this.#checkpoints[index]!.pos > pos) index--;
    const checkpoint = this.#checkpoints[index]!;
    const stack = checkpoint.stack.slice();
    let cursor = checkpoint.pos;
    let line = Math.floor((doc.lineAt(cursor).number - 1) / CHECKPOINT_LINES + 1) * CHECKPOINT_LINES + 1;
    const treeLength = syntaxTree(state).length;
    while (line <= doc.lines) {
      const next = doc.line(line).from;
      if (next > pos) break;
      this.#scan(cursor, next, stack);
      this.#checkpoints.splice(++index, 0, { pos: next, stack: stack.slice(), exact: next <= treeLength });
      cursor = next;
      line += CHECKPOINT_LINES;
    }
    this.#scan(cursor, pos, stack);
    return stack;
  }

  /** The innermost pair around the cursor (its closer null when not found). */
  #cursorPair(): { openPos: number; closePos: number | null; depth: number } | null {
    const state = this.view.state;
    const head = state.selection.main.head;
    const stack = this.stackAt(head);
    const open = stack[stack.length - 1];
    if (!open) return (this.#activePair = null);
    if (this.#activePair?.openPos === open.pos) return this.#activePair;
    // Look for its closer after the cursor, a chunk at a time.
    const pending: OpenBracket[] = [open];
    let closePos: number | null = null;
    const visitor: BracketVisitor = {
      close: (pos, depth) => {
        if (depth === 0 && closePos === null) closePos = pos;
      },
    };
    const end = Math.min(state.doc.length, head + MAX_PAIR_SCAN);
    for (let from = head; from < end && closePos === null && pending.length; from += PAIR_SCAN_CHUNK) {
      this.#scan(from, Math.min(end, from + PAIR_SCAN_CHUNK), pending, visitor);
    }
    return (this.#activePair = { openPos: open.pos, closePos, depth: stack.length - 1 });
  }

  /** Color classes of the brackets in [from, to) (for lines drawn elsewhere: sticky scroll). */
  bracketClasses(from: number, to: number): { pos: number; className: string }[] {
    const out: { pos: number; className: string }[] = [];
    const colors = this.#colors;
    if (!this.options.colorize || !colors.length || !this.#active) return out;
    const stack = this.stackAt(from);
    const color = (depth: number) => `cm-bracket-c${colors[depth % colors.length]}`;
    this.#scan(from, to, stack, {
      open: (pos, depth) => out.push({ pos, className: color(depth) }),
      close: (pos, depth) => out.push({ pos, className: color(depth) }),
      unexpected: (pos) => out.push({ pos, className: "cm-bracket-unexpected" }),
    });
    return out;
  }

  colorClass(depth: number): string {
    const colors = this.#colors;
    return colors.length ? `cm-bracket-c${colors[depth % colors.length]}` : "";
  }
}

const bracketPlugins = new WeakMap<EditorView, BracketPlugin>();

/** The bracket colors of [from, to) in `view`, if colorization is on. */
export function bracketColorClasses(view: EditorView, from: number, to: number): { pos: number; className: string }[] {
  return bracketPlugins.get(view)?.bracketClasses(from, to) ?? [];
}

/** The visual column of a bracket pair guide: the smaller indentation of the pair's two lines. */
export function guideColumn(state: EditorState, openPos: number, closePos: number | null): number {
  const indent = (pos: number) => {
    const line = state.doc.lineAt(pos);
    const text = line.text;
    const width = /^\s*/.exec(text)![0].length;
    return countColumn(text, state.tabSize, width);
  };
  return closePos === null ? indent(openPos) : Math.min(indent(openPos), indent(closePos));
}

/** The guides: 1px lines behind the text, in the pair's color (other pairs faded). */
function guidesLayer(): Extension {
  return layer({
    above: false,
    class: "cm-bracket-guides",
    update: (update) =>
      update.docChanged ||
      update.selectionSet ||
      update.viewportChanged ||
      update.geometryChanged ||
      update.transactions.some((tr) => tr.reconfigured) ||
      syntaxTree(update.startState) !== syntaxTree(update.state),
    markers(view) {
      const plugin = bracketPlugins.get(view);
      if (!plugin?.guides.length) return [];
      const { doc } = view.state;
      const rect = view.scrollDOM.getBoundingClientRect();
      const baseLeft = rect.left - view.scrollDOM.scrollLeft * view.scaleX;
      const baseTop = rect.top - view.scrollDOM.scrollTop * view.scaleY;
      // Column 0 of the text, from the first line in the viewport.
      const origin = view.coordsAtPos(view.viewport.from, 1);
      if (!origin) return [];
      const left0 = (origin.left - baseLeft) / view.scaleX;
      const top0 = (view.documentTop - baseTop) / view.scaleY;
      const viewportBottom = view.lineBlockAt(view.viewport.to).bottom;
      const markers: RectangleMarker[] = [];
      for (const guide of plugin.guides) {
        const openLine = doc.lineAt(guide.openPos);
        const closeLine = guide.closePos === null ? null : doc.lineAt(guide.closePos);
        if (closeLine && closeLine.number - openLine.number < 2) continue;
        const top = view.lineBlockAt(openLine.to).bottom;
        const bottom = closeLine ? view.lineBlockAt(closeLine.from).top : viewportBottom;
        if (bottom <= top) continue;
        const column = guideColumn(view.state, guide.openPos, guide.closePos);
        const className = `cm-bracket-guide ${plugin.colorClass(guide.depth)}${guide.active ? " cm-bracket-guide-active" : ""}`;
        markers.push(new RectangleMarker(className, left0 + column * view.defaultCharacterWidth, top0 + top, 1, bottom - top));
      }
      return markers;
    },
  });
}

const colorRules: Record<string, Record<string, string>> = {};
for (let i = 1; i <= COLOR_COUNT; i++) {
  const color = `var(--vscode-editorBracketHighlight-foreground${i})`;
  // Over the token colors of the bracket (and of anything a mark nests inside it).
  colorRules[`.cm-bracket-c${i}, .cm-bracket-c${i} *`] = { color: `${color} !important` };
  colorRules[`.cm-bracket-guide.cm-bracket-c${i}`] = { backgroundColor: color };
}

const bracketTheme = EditorView.baseTheme({
  ...colorRules,
  ".cm-bracket-unexpected, .cm-bracket-unexpected *": { color: "var(--vscode-editorBracketHighlight-unexpectedBracket-foreground) !important" },
  ".cm-bracket-guide": { opacity: "0.3", pointerEvents: "none" },
  ".cm-bracket-guide.cm-bracket-guide-active": { opacity: "1" },
});

/** The editor extensions for the two settings (none when both are off). */
export function bracketPairsExtension(options: BracketPairsOptions): Extension {
  if (!options.colorize && options.guides === "false") return [];
  const plugin = ViewPlugin.define(
    (view) => {
      const instance = new BracketPlugin(view, options);
      bracketPlugins.set(view, instance);
      return instance;
    },
    { decorations: (plugin) => plugin.decorations },
  );
  return [plugin, bracketTheme, options.guides !== "false" ? guidesLayer() : []];
}
