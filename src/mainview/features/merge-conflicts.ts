import { EditorSelection, Facet, StateField, type EditorState, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { overviewLaneStyle, overviewMarkRect } from "../lib/ext-decoration-marks";
import { t } from "../lib/i18n";
import {
  changeTouchesMarkers,
  conflictAt,
  conflictEdits,
  conflictPart,
  conflictResolution,
  createConflictSides,
  parseDocumentConflicts,
  type ConflictChoice,
  type MergeConflict,
} from "../lib/merge-conflicts";
import { basename } from "../lib/paths";
import { getSettings } from "../lib/settings";
import { refreshFeatures } from "./store";
import type { FeatureCommand, ViewFeature, ViewFeatureApi } from "./types";

/**
 * Merge conflicts in the text editor, like VS Code's built-in merge-conflict
 * extension: the `<<<<<<<` / `|||||||` / `=======` / `>>>>>>>` blocks of a
 * document are colored, get "Accept Current Change | Accept Incoming Change |
 * Accept Both Changes | Compare Changes" above them and marks in the overview
 * ruler, and the `merge-conflict.*` commands resolve the one at the cursor or
 * all of them (each one undoable edit). The parser is lib/merge-conflicts.ts.
 */

/* ── the conflicts of a document ────────────────────────────────────────── */

/** The document the editor state shows (path and language for "Compare Changes"). */
const conflictDocument = Facet.define<{ path: string; language: string }, { path: string; language: string } | null>({
  combine: (values) => values[0] ?? null,
});

type ConflictState = { conflicts: readonly MergeConflict[]; decorations: DecorationSet };

const conflictsField = StateField.define<ConflictState>({
  create: (state) => withDecorations(state, parseDocumentConflicts(state.doc)),
  update(value, tr) {
    if (tr.docChanged) {
      // Typing in a document without conflicts must stay cheap.
      if (!value.conflicts.length && !changeTouchesMarkers(tr.startState.doc, tr.state.doc, tr.changes)) return value;
      return withDecorations(tr.state, parseDocumentConflicts(tr.state.doc));
    }
    // A reconfiguration follows a settings change (editor.codeLens) or makes the document read-only.
    if (tr.reconfigured && value.conflicts.length) return withDecorations(tr.state, value.conflicts);
    return value;
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

export function conflictsOf(state: EditorState): readonly MergeConflict[] {
  return state.field(conflictsField, false)?.conflicts ?? [];
}

/* ── decorations ────────────────────────────────────────────────────────── */

/** "(Current Change)" after a header line. */
class LabelWidget extends WidgetType {
  readonly text: string;
  constructor(text: string) {
    super();
    this.text = text;
  }
  eq(other: LabelWidget) {
    return other.text === this.text;
  }
  toDOM() {
    const element = document.createElement("span");
    element.className = "cm-merge-conflict-label";
    element.textContent = this.text;
    return element;
  }
}

type InlineAction = { title: string; run: (view: EditorView, conflict: MergeConflict) => void };

/** The actions above a conflict; they find their conflict from where the widget is when clicked. */
class ActionsWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const dom = document.createElement("div");
    dom.className = "cm-ext-codelens cm-merge-conflict-actions";
    INLINE_ACTIONS.forEach((action, index) => {
      if (index) dom.appendChild(document.createTextNode(" | "));
      const item = document.createElement("span");
      item.className = "cm-ext-codelens-item";
      item.textContent = action.title;
      item.addEventListener("mousedown", (event) => event.preventDefault());
      item.addEventListener("click", (event) => {
        event.preventDefault();
        const view = EditorView.findFromDOM(dom);
        if (!view) return;
        const pos = view.posAtDOM(dom);
        const conflict = conflictsOf(view.state).find((candidate) => candidate.range.from === pos) ?? conflictAt(conflictsOf(view.state), pos);
        if (conflict) action.run(view, conflict);
      });
      dom.appendChild(item);
    });
    return dom;
  }
  ignoreEvent() {
    return false;
  }
}

const lineClass = (name: string) => Decoration.line({ class: `cm-merge-${name}` });
const LINES = {
  currentHeader: lineClass("current-header"),
  currentContent: lineClass("current-content"),
  commonHeader: lineClass("common-header"),
  commonContent: lineClass("common-content"),
  incomingHeader: lineClass("incoming-header"),
  incomingContent: lineClass("incoming-content"),
};

function withDecorations(state: EditorState, conflicts: readonly MergeConflict[]): ConflictState {
  if (!conflicts.length) return { conflicts, decorations: Decoration.none };
  const doc = state.doc;
  const ranges: Range<Decoration>[] = [];
  const lines = (from: number, to: number, decoration: Decoration) => {
    for (let pos = from; pos < to;) {
      const line = doc.lineAt(pos);
      ranges.push(decoration.range(line.from));
      pos = line.to + 1;
    }
  };
  // Read-only documents (a file at a git commit) cannot take the actions.
  const actions = getSettings()["editor.codeLens"] && !state.readOnly ? Decoration.widget({ widget: new ActionsWidget(), block: true, side: -1 }) : null;
  const currentLabel = Decoration.widget({ widget: new LabelWidget(` ${t("(Current Change)")}`), side: 1 });
  const incomingLabel = Decoration.widget({ widget: new LabelWidget(` ${t("(Incoming Change)")}`), side: 1 });
  for (const conflict of conflicts) {
    const { current, incoming } = conflict;
    if (actions) ranges.push(actions.range(current.header.from));
    ranges.push(LINES.currentHeader.range(current.header.from), currentLabel.range(current.header.to));
    lines(current.content.from, current.content.to, LINES.currentContent);
    for (const ancestor of conflict.commonAncestors) {
      ranges.push(LINES.commonHeader.range(ancestor.header.from));
      lines(ancestor.content.from, ancestor.content.to, LINES.commonContent);
    }
    lines(incoming.content.from, incoming.content.to, LINES.incomingContent);
    ranges.push(LINES.incomingHeader.range(incoming.header.from), incomingLabel.range(incoming.header.to));
  }
  return { conflicts, decorations: Decoration.set(ranges, true) };
}

/** Marks of the conflicts in the overview ruler, next to the scrollbar (like ext-decorations.ts). */
const overviewRuler = ViewPlugin.fromClass(
  class {
    readonly dom: HTMLElement;
    readonly view: EditorView;
    constructor(view: EditorView) {
      this.view = view;
      this.dom = document.createElement("div");
      this.dom.className = "cm-merge-overview-ruler";
      this.dom.setAttribute("aria-hidden", "true");
      view.dom.appendChild(this.dom);
      this.render();
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.geometryChanged || update.viewportChanged) this.render();
    }
    destroy() {
      this.dom.remove();
    }
    render() {
      const conflicts = conflictsOf(this.view.state);
      this.dom.replaceChildren();
      if (!conflicts.length) return;
      const scrollbar = Math.max(0, this.view.scrollDOM.offsetWidth - this.view.scrollDOM.clientWidth);
      this.dom.style.right = `${scrollbar}px`;
      const height = this.dom.clientHeight || this.view.dom.clientHeight;
      if (!height) return;
      const lane = overviewLaneStyle(7);
      const mark = (from: number, to: number, kind: string) => {
        const rect = overviewMarkRect(this.view.lineBlockAt(from).top, this.view.lineBlockAt(to).bottom, height, this.view.contentHeight);
        const element = document.createElement("div");
        element.className = `cm-merge-overview-mark cm-merge-overview-${kind}`;
        element.style.top = `${rect.top}px`;
        element.style.height = `${rect.height}px`;
        element.style.left = lane.left ?? "0";
        element.style.width = lane.width;
        this.dom.appendChild(element);
      };
      for (const conflict of conflicts) {
        const commonStart = conflict.commonAncestors[0]?.header.from ?? conflict.splitter.from;
        mark(conflict.current.header.from, Math.max(conflict.current.header.from, commonStart - 1), "current");
        if (commonStart < conflict.splitter.from) mark(commonStart, conflict.splitter.from - 1, "common");
        mark(conflict.splitter.from, conflict.incoming.header.to, "incoming");
      }
    }
  },
);

/** Header backgrounds are painted over the active line's (background images sit above background colors). */
const layer = (name: string) => ({ backgroundImage: `linear-gradient(var(--vscode-${name}), var(--vscode-${name}))` });

const theme = EditorView.baseTheme({
  ".cm-merge-current-header": layer("merge-currentHeaderBackground"),
  ".cm-merge-current-content": layer("merge-currentContentBackground"),
  ".cm-merge-common-header": layer("merge-commonHeaderBackground"),
  ".cm-merge-common-content": layer("merge-commonContentBackground"),
  ".cm-merge-incoming-header": layer("merge-incomingHeaderBackground"),
  ".cm-merge-incoming-content": layer("merge-incomingContentBackground"),
  ".cm-merge-conflict-label": { color: "var(--vscode-descriptionForeground)" },
  ".cm-merge-overview-ruler": { position: "absolute", top: "0", bottom: "0", width: "10px", pointerEvents: "none", zIndex: "3" },
  ".cm-merge-overview-mark": { position: "absolute" },
  ".cm-merge-overview-current": { backgroundColor: "var(--vscode-editorOverviewRuler-currentContentForeground)" },
  ".cm-merge-overview-common": { backgroundColor: "var(--vscode-editorOverviewRuler-commonContentForeground)" },
  ".cm-merge-overview-incoming": { backgroundColor: "var(--vscode-editorOverviewRuler-incomingContentForeground)" },
});

/* ── the active editor ──────────────────────────────────────────────────── */

/** Text editors showing a document, and the one the user worked in last (the commands act on it). */
const views = new Set<EditorView>();
let lastFocused: EditorView | null = null;

function activeView(): EditorView | null {
  for (const view of views) if (view.hasFocus) return view;
  if (lastFocused && views.has(lastFocused) && lastFocused.dom.isConnected) return lastFocused;
  for (const view of views) if (view.dom.isConnected) return view;
  return null;
}

const tracker = ViewPlugin.fromClass(
  class {
    readonly view: EditorView;
    count: number;
    constructor(view: EditorView) {
      this.view = view;
      this.count = conflictsOf(view.state).length;
      views.add(view);
      if (view.hasFocus || !lastFocused || !lastFocused.dom.isConnected) lastFocused = view;
      refreshFeatures();
    }
    update(update: ViewUpdate) {
      if (update.focusChanged && update.view.hasFocus) {
        lastFocused = update.view;
        refreshFeatures();
      }
      const count = conflictsOf(update.state).length;
      if (count !== this.count) {
        this.count = count;
        refreshFeatures();
      }
    }
    destroy() {
      views.delete(this.view);
      refreshFeatures();
    }
  },
);

/* ── actions ────────────────────────────────────────────────────────────── */

let featureApi: ViewFeatureApi | null = null;

const warn = (message: string) => void featureApi?.showMessage("warning", message);

/** Replace conflicts by a side (one undoable edit). */
function accept(view: EditorView, conflicts: readonly MergeConflict[], choice: ConflictChoice): void {
  if (!conflicts.length || view.state.readOnly) return;
  const before = conflictsOf(view.state).length;
  const slice = (from: number, to: number) => view.state.sliceDoc(from, to);
  view.dispatch({ changes: conflictEdits(conflicts, choice, slice), userEvent: "input.merge-conflict", scrollIntoView: true });
  view.focus();
  // The last conflict is gone: git still sees the file as conflicted until it is staged.
  const source = view.state.facet(conflictDocument);
  if (before > 0 && !conflictsOf(view.state).length && source) {
    void featureApi?.showMessage(
      "info",
      t("All merge conflicts in {0} are resolved. Save the file, then stage it in Source Control to mark it as resolved.", basename(source.path)),
    );
  }
}

/** Open the diff editor: the document with the conflict taken from each side. */
function compare(view: EditorView, conflict: MergeConflict): void {
  const source = view.state.facet(conflictDocument);
  if (!source || !featureApi) return;
  const slice = (from: number, to: number) => view.state.sliceDoc(from, to);
  const before = view.state.sliceDoc(0, conflict.range.from);
  const after = view.state.sliceDoc(conflict.range.to);
  const sides = createConflictSides(
    source.path,
    source.language,
    before + conflictResolution(conflict, "current", slice) + after,
    before + conflictResolution(conflict, "incoming", slice) + after,
  );
  const line = view.state.doc.lineAt(conflict.range.from).number - 1;
  void featureApi.openDiff(sides.current, sides.incoming, {
    title: t("{0}: Current Changes ↔ Incoming Changes", basename(source.path)),
    preview: true,
    selection: { startLine: line, startCharacter: 0, endLine: line, endCharacter: 0 },
  });
}

const INLINE_ACTIONS: InlineAction[] = [
  { title: t("Accept Current Change"), run: (view, conflict) => accept(view, [conflict], "current") },
  { title: t("Accept Incoming Change"), run: (view, conflict) => accept(view, [conflict], "incoming") },
  { title: t("Accept Both Changes"), run: (view, conflict) => accept(view, [conflict], "both") },
  { title: t("Compare Changes"), run: compare },
];

/** The conflicts the cursors are in (a message when there are none). */
function conflictsAtCursor(view: EditorView): MergeConflict[] {
  const all = conflictsOf(view.state);
  const found = new Set<MergeConflict>();
  for (const range of view.state.selection.ranges) {
    const conflict = conflictAt(all, range.head);
    if (conflict) found.add(conflict);
  }
  if (!found.size) warn(t("Editor cursor is not within a merge conflict"));
  return [...found].sort((a, b) => a.range.from - b.range.from);
}

function withView(run: (view: EditorView) => void): () => void {
  return () => {
    const view = activeView();
    if (view) run(view);
  };
}

function acceptAll(view: EditorView, choice: ConflictChoice): void {
  const conflicts = conflictsOf(view.state);
  if (!conflicts.length) return warn(t("No merge conflicts found in this file"));
  accept(view, conflicts, choice);
}

/** Accept the side the cursor is in. */
function acceptSelection(view: EditorView): void {
  const [conflict] = conflictsAtCursor(view);
  if (!conflict) return;
  const part = conflictPart(conflict, view.state.selection.main.head);
  if (part === "current" || part === "incoming") accept(view, [conflict], part);
  else warn(t('Editor cursor is within the common ancestors block, please move it to either the "current" or "incoming" block'));
}

/** Move the cursor to the next / previous conflict, wrapping around. */
function navigate(view: EditorView, direction: 1 | -1): void {
  const conflicts = conflictsOf(view.state);
  if (!conflicts.length) return warn(t("No merge conflicts found in this file"));
  const head = view.state.selection.main.head;
  const target =
    direction > 0
      ? (conflicts.find((conflict) => conflict.range.from > head) ?? conflicts[0]!)
      : ([...conflicts].reverse().find((conflict) => conflict.range.from < head) ?? conflicts[conflicts.length - 1]!);
  view.dispatch({
    selection: EditorSelection.cursor(target.range.from),
    effects: EditorView.scrollIntoView(target.range.from, { y: "center" }),
  });
  view.focus();
}

const command = (id: string, title: string, run: (view: EditorView) => void): FeatureCommand => ({
  id,
  title,
  category: "Merge Conflict",
  run: withView(run),
});

const commands: FeatureCommand[] = [
  command("merge-conflict.accept.current", "Accept Current", (view) => accept(view, conflictsAtCursor(view), "current")),
  command("merge-conflict.accept.incoming", "Accept Incoming", (view) => accept(view, conflictsAtCursor(view), "incoming")),
  command("merge-conflict.accept.both", "Accept Both", (view) => accept(view, conflictsAtCursor(view), "both")),
  command("merge-conflict.accept.selection", "Accept Selection", acceptSelection),
  command("merge-conflict.accept.all-current", "Accept All Current", (view) => acceptAll(view, "current")),
  command("merge-conflict.accept.all-incoming", "Accept All Incoming", (view) => acceptAll(view, "incoming")),
  command("merge-conflict.accept.all-both", "Accept All Both", (view) => acceptAll(view, "both")),
  command("merge-conflict.next", "Next Conflict", (view) => navigate(view, 1)),
  command("merge-conflict.previous", "Previous Conflict", (view) => navigate(view, -1)),
  command("merge-conflict.compare", "Compare Current Conflict", (view) => {
    const [conflict] = conflictsAtCursor(view);
    if (conflict) compare(view, conflict);
  }),
];

/** The number of conflicts in the active text editor (0 when it is hidden behind another kind of tab). */
function activeConflictCount(): number {
  const view = activeView();
  if (!view) return 0;
  // Decided by the active tab, not the DOM: during the render that switches tabs the old editor is still visible.
  const active = featureApi?.activeEditorPath();
  const path = view.state.facet(conflictDocument)?.path;
  if (!active || !path || active.toLowerCase() !== path.toLowerCase()) return 0;
  return conflictsOf(view.state).length;
}

export function mergeConflictExtension(path: string, language: string): Extension {
  return [conflictDocument.of({ path, language }), conflictsField, overviewRuler, tracker, theme];
}

export const mergeConflictsView: ViewFeature = {
  area: "merge-conflict",
  init: (api) => {
    featureApi = api;
  },
  commands,
  statusBarItems: [
    {
      id: "merge-conflict.count",
      side: "left",
      priority: 0,
      text: () => {
        const count = activeConflictCount();
        if (!count) return "";
        return `$(git-merge) ${count === 1 ? t("1 conflict") : t("{0} conflicts", count)}`;
      },
      tooltip: () => t("Merge conflicts in this file. Click to go to the next one."),
      command: "merge-conflict.next",
    },
  ],
  editorExtensions: (path, languageId, api) => {
    featureApi = api;
    return [mergeConflictExtension(path, languageId)];
  },
};
