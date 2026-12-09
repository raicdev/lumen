import { EditorSelection, type EditorState, type Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { StreamLanguage, highlightingFor, language, syntaxTree } from "@codemirror/language";
import { highlightTree } from "@lezer/highlight";
import { bracketColorClasses } from "./bracket-colors";
import { extensionFoldingRanges } from "./ext-folding";
import { computeStickyLines, indentScopesAt, markdownScopesAt, rangeScopesAt, treeScopesAt, type Scope, type StickyLine } from "./sticky-lines";

/**
 * Sticky scroll (editor.stickyScroll.enabled): while scrolling, the header
 * lines of the scopes around the top of the editor stay at its top, with
 * their line numbers and syntax colors; clicking one goes to it. Scopes come
 * from the extension folding provider when there is one, else the syntax
 * tree's folding (markdown: heading sections), else indentation (TextMate
 * grammars, plain text), like VS Code's folding / indentation models.
 */

/** Characters of a header line drawn (the rest is out of sight anyway). */
const MAX_RENDERED = 400;

/** The scopes around `line`, outermost first. */
export function scopesAt(state: EditorState, line: number): Scope[] {
  const doc = state.doc;
  const textOf = (n: number) => doc.line(n).text;
  const ranges = extensionFoldingRanges(state);
  if (ranges?.length) return rangeScopesAt(ranges, line, doc.lines, textOf);
  const lang = state.facet(language);
  if (lang && !(lang instanceof StreamLanguage)) {
    return lang.name === "markdown" ? markdownScopesAt(state, line) : treeScopesAt(state, line);
  }
  const indentOf = (n: number) => {
    const text = doc.line(n).text;
    const width = /^\s*/.exec(text)![0].length;
    if (width === text.length) return null;
    let column = 0;
    for (let i = 0; i < width; i++) column = text.charCodeAt(i) === 9 ? column + state.tabSize - (column % state.tabSize) : column + 1;
    return column;
  };
  return indentScopesAt(line, doc.lines, indentOf, textOf);
}

type Measured = {
  lines: StickyLine[];
  lineHeight: number;
  top: number;
  width: number;
  gutterWidth: number;
  numbers: { left: number; width: number } | null;
  /** Where column 0 of the text is, from the editor's left edge (follows horizontal scrolling). */
  textLeft: number;
  font: { family: string; size: string; gutterSize: string; gutterFamily: string };
};

class StickyScrollPlugin {
  readonly view: EditorView;
  readonly maxLines: number;
  readonly dom: HTMLElement;
  /** Height of the sticky lines (a scroll margin, so the cursor is never hidden under them). */
  height = 0;
  #scopes = new Map<number, Scope[]>();
  #rows = new Map<number, HTMLElement>();
  #rowsKey = "";

  constructor(view: EditorView, maxLines: number) {
    this.view = view;
    this.maxLines = maxLines;
    this.dom = document.createElement("div");
    this.dom.className = "cm-sticky-scroll";
    this.dom.setAttribute("aria-hidden", "true");
    this.dom.style.display = "none";
    this.dom.addEventListener("mousedown", this.onMouseDown);
    this.dom.addEventListener("wheel", this.onWheel, { passive: false });
    view.dom.appendChild(this.dom);
    view.scrollDOM.addEventListener("scroll", this.schedule, { passive: true });
    this.schedule();
  }

  update(update: ViewUpdate) {
    // The syntax tree or the extension's folding ranges (they arrive after an edit) changed.
    const treeChanged =
      syntaxTree(update.startState) !== syntaxTree(update.state) || extensionFoldingRanges(update.startState) !== extensionFoldingRanges(update.state);
    if (update.docChanged || treeChanged || update.startState.facet(language) !== update.state.facet(language)) {
      this.#scopes.clear();
      this.#rowsKey = "";
    }
    if (update.docChanged || treeChanged || update.viewportChanged || update.geometryChanged || update.transactions.some((tr) => tr.reconfigured)) {
      if (update.transactions.some((tr) => tr.reconfigured)) this.#rowsKey = "";
      this.schedule();
    }
  }

  destroy() {
    this.view.scrollDOM.removeEventListener("scroll", this.schedule);
    this.dom.remove();
  }

  readonly schedule = () => {
    this.view.requestMeasure({ key: this, read: () => this.#measure(), write: (measured) => this.#draw(measured) });
  };

  #scopesAt(line: number): readonly Scope[] {
    let scopes = this.#scopes.get(line);
    if (!scopes) {
      scopes = scopesAt(this.view.state, line);
      this.#scopes.set(line, scopes);
    }
    return scopes;
  }

  #measure(): Measured | null {
    const view = this.view;
    const { doc } = view.state;
    const scroller = view.scrollDOM;
    if (!view.dom.isConnected || scroller.clientHeight === 0) return null;
    const lineHeight = view.defaultLineHeight;
    const scrollRect = scroller.getBoundingClientRect();
    // The document position at the top of the visible area.
    const viewTop = (scrollRect.top - view.documentTop) / view.scaleY;
    if (viewTop <= 0) return null;
    const lines = computeStickyLines({
      lineAt: (y) => doc.lineAt(view.lineBlockAtHeight(viewTop + y).from).number,
      bottomOf: (line) => view.lineBlockAt(doc.line(line).to).bottom - viewTop,
      scopesAt: (line) => this.#scopesAt(line),
      lineHeight,
      maxLines: this.maxLines,
    });
    if (!lines.length) return null;
    const editorRect = view.dom.getBoundingClientRect();
    const gutters = view.dom.querySelector<HTMLElement>(".cm-gutters:not(.cm-minimap-gutter)");
    const numbers = gutters?.querySelector<HTMLElement>(".cm-lineNumbers") ?? null;
    const minimap = view.dom.querySelector<HTMLElement>(".cm-minimap-gutter");
    const origin = view.coordsAtPos(view.viewport.from, 1);
    const contentRect = view.contentDOM.getBoundingClientRect();
    const content = getComputedStyle(view.contentDOM);
    const gutterStyle = gutters ? getComputedStyle(gutters) : content;
    return {
      lines,
      lineHeight,
      top: scroller.offsetTop,
      width: scroller.clientWidth - (minimap?.offsetWidth ?? 0),
      gutterWidth: gutters?.offsetWidth ?? 0,
      numbers: numbers ? { left: (numbers.getBoundingClientRect().left - editorRect.left) / view.scaleX, width: numbers.offsetWidth } : null,
      textLeft: ((origin?.left ?? contentRect.left) - editorRect.left) / view.scaleX,
      font: { family: content.fontFamily, size: content.fontSize, gutterFamily: gutterStyle.fontFamily, gutterSize: gutterStyle.fontSize },
    };
  }

  #draw(measured: Measured | null) {
    const dom = this.dom;
    if (!measured) {
      dom.style.display = "none";
      this.height = 0;
      return;
    }
    const { lines, lineHeight, gutterWidth } = measured;
    this.height = Math.max(0, ...lines.map((line) => line.top + lineHeight));
    dom.style.display = "";
    dom.style.top = `${measured.top}px`;
    dom.style.width = `${measured.width}px`;
    dom.style.height = `${this.height}px`;
    dom.style.setProperty("--sticky-line-height", `${lineHeight}px`);
    dom.style.setProperty("--sticky-gutter-width", `${gutterWidth}px`);
    dom.style.setProperty("--sticky-text-left", `${measured.textLeft - gutterWidth}px`);
    dom.style.fontFamily = measured.font.family;
    dom.style.fontSize = measured.font.size;

    const key = `${lines.map((line) => line.line).join()}|${JSON.stringify(measured.numbers)}|${measured.font.gutterSize}|${measured.font.gutterFamily}`;
    if (key !== this.#rowsKey) {
      this.#rowsKey = key;
      this.#rows.clear();
      dom.textContent = "";
      lines.forEach((sticky, index) => {
        const row = this.#row(sticky.line, measured);
        row.style.zIndex = String(lines.length - index);
        this.#rows.set(sticky.line, row);
        dom.appendChild(row);
      });
    }
    lines.forEach((sticky, index) => {
      const row = this.#rows.get(sticky.line);
      if (row) {
        row.style.top = `${sticky.top}px`;
        row.dataset.index = String(index);
      }
    });
  }

  #row(lineNumber: number, measured: Measured): HTMLElement {
    const state = this.view.state;
    const line = state.doc.line(lineNumber);
    const row = document.createElement("div");
    row.className = "cm-sticky-line";
    row.dataset.line = String(lineNumber);

    const gutter = document.createElement("div");
    gutter.className = "cm-sticky-gutter";
    if (measured.numbers) {
      const number = document.createElement("span");
      number.className = "cm-sticky-number";
      number.textContent = String(lineNumber);
      number.style.left = `${measured.numbers.left}px`;
      number.style.width = `${measured.numbers.width}px`;
      number.style.fontFamily = measured.font.gutterFamily;
      number.style.fontSize = measured.font.gutterSize;
      gutter.appendChild(number);
    }

    const text = document.createElement("div");
    text.className = "cm-sticky-text";
    const code = document.createElement("div");
    code.className = "cm-sticky-code";
    code.style.tabSize = String(state.tabSize);
    renderHighlighted(this.view, line.from, Math.min(line.to, line.from + MAX_RENDERED), code);
    text.appendChild(code);
    row.append(text, gutter);
    return row;
  }

  readonly onMouseDown = (event: MouseEvent) => {
    event.preventDefault();
    if (event.button !== 0) return;
    const row = (event.target as HTMLElement).closest<HTMLElement>(".cm-sticky-line");
    if (!row) return;
    const view = this.view;
    const lineNumber = Number(row.dataset.line);
    if (!lineNumber || lineNumber > view.state.doc.lines) return;
    const line = view.state.doc.line(lineNumber);
    const anchor = line.from + /^\s*/.exec(line.text)![0].length;
    view.dispatch({
      selection: EditorSelection.cursor(anchor),
      // Right under the headers above it (the sticky lines' scroll margin moves it below all of them).
      effects: EditorView.scrollIntoView(anchor, { y: "start", yMargin: 0 }),
    });
    view.focus();
  };

  readonly onWheel = (event: WheelEvent) => {
    event.preventDefault();
    this.view.scrollDOM.scrollBy({ top: event.deltaY, left: event.deltaX });
  };
}

/** The text of [from, to) with the syntax colors and bracket colors, into `target`. */
function renderHighlighted(view: EditorView, from: number, to: number, target: HTMLElement) {
  const state = view.state;
  const text = state.doc.sliceString(from, to);
  const classes: string[] = Array.from({ length: text.length }, () => "");
  highlightTree(
    syntaxTree(state),
    { style: (tags) => highlightingFor(state, tags) },
    (start, end, className) => {
      for (let i = Math.max(start, from); i < Math.min(end, to); i++) classes[i - from] = classes[i - from] ? `${classes[i - from]} ${className}` : className;
    },
    from,
    to,
  );
  for (const bracket of bracketColorClasses(view, from, to)) {
    const i = bracket.pos - from;
    if (i >= 0 && i < classes.length) classes[i] = classes[i] ? `${classes[i]} ${bracket.className}` : bracket.className;
  }
  let start = 0;
  for (let i = 1; i <= text.length; i++) {
    if (i < text.length && classes[i] === classes[start]) continue;
    const piece = text.slice(start, i);
    if (classes[start]) {
      const span = document.createElement("span");
      span.className = classes[start]!;
      span.textContent = piece;
      target.appendChild(span);
    } else {
      target.appendChild(document.createTextNode(piece));
    }
    start = i;
  }
}

const stickyTheme = EditorView.baseTheme({
  ".cm-sticky-scroll": {
    position: "absolute",
    left: "0",
    zIndex: "250",
    overflow: "hidden",
    backgroundColor: "var(--vscode-editorStickyScroll-background, var(--vscode-editor-background))",
    boxShadow: "var(--vscode-editorStickyScroll-shadow) 0 4px 2px -2px",
    color: "var(--vscode-editor-foreground)",
    cursor: "pointer",
  },
  ".cm-sticky-line": {
    position: "absolute",
    left: "0",
    right: "0",
    height: "var(--sticky-line-height)",
    lineHeight: "var(--sticky-line-height)",
    backgroundColor: "var(--vscode-editorStickyScroll-background, var(--vscode-editor-background))",
    overflow: "hidden",
    whiteSpace: "pre",
  },
  ".cm-sticky-line:hover": { backgroundColor: "var(--vscode-editorStickyScrollHover-background)" },
  ".cm-sticky-gutter": {
    position: "absolute",
    left: "0",
    top: "0",
    bottom: "0",
    width: "var(--sticky-gutter-width)",
    backgroundColor: "inherit",
  },
  ".cm-sticky-number": {
    position: "absolute",
    top: "0",
    boxSizing: "border-box",
    padding: "0 8px 0 4px",
    textAlign: "right",
    color: "var(--vscode-editorLineNumber-foreground)",
  },
  ".cm-sticky-text": {
    position: "absolute",
    top: "0",
    bottom: "0",
    left: "var(--sticky-gutter-width)",
    right: "0",
    overflow: "hidden",
  },
  ".cm-sticky-code": {
    position: "absolute",
    top: "0",
    left: "var(--sticky-text-left)",
    whiteSpace: "pre",
  },
});

/** The editor extension for the settings (none when sticky scroll is off). */
export function stickyScrollExtension(enabled: boolean, maxLineCount: number): Extension {
  if (!enabled) return [];
  const maxLines = Math.max(1, Math.min(20, Math.round(maxLineCount) || 5));
  const plugin = ViewPlugin.define((view) => new StickyScrollPlugin(view, maxLines), {
    provide: (plugin) => EditorView.scrollMargins.of((view) => ({ top: view.plugin(plugin)?.height ?? 0 })),
  });
  return [plugin, stickyTheme];
}
