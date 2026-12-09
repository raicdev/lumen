/**
 * Merge conflict markers in a text document, like VS Code's built-in
 * merge-conflict extension:
 *
 *   <<<<<<< HEAD            current header
 *   our lines               current content
 *   ||||||| base            common ancestors (diff3 / zdiff3 style, optional)
 *   base lines
 *   =======                 splitter
 *   their lines             incoming content
 *   >>>>>>> feature         incoming header (the footer)
 *
 * Pure: no DOM, and CodeMirror documents only as types, so tests run it under
 * Node. Offsets count UTF-16 code units of the text; `to` is exclusive.
 */

import type { ChangeSet, Text } from "@codemirror/state";

export type OffsetRange = { from: number; to: number };

export type ConflictSection = {
  /** The marker line, without its line break. */
  header: OffsetRange;
  /** The label after the marker (`HEAD`, a branch, a commit). */
  name: string;
  /** The section's lines with their line breaks (empty when there are none). */
  content: OffsetRange;
};

export type MergeConflict = {
  /** From the `<<<<<<<` line to the end of the `>>>>>>>` line, its line break included. */
  range: OffsetRange;
  current: ConflictSection;
  /** The `|||||||` sections (none without diff3-style markers). */
  commonAncestors: ConflictSection[];
  /** The `=======` line, without its line break. */
  splitter: OffsetRange;
  /** Its header is the `>>>>>>>` line. */
  incoming: ConflictSection;
};

export type ConflictChoice = "current" | "incoming" | "both";

/** One line of a document: its text without the line break, where it starts and where the next line starts. */
export type ConflictLine = { text: string; from: number; next: number };

const MARKER_SIZE = 7;

/**
 * A `<<<<<<<`, `|||||||` or `>>>>>>>` line: exactly seven marker characters,
 * then the end of the line or whitespace and a label. Longer runs are not
 * markers (git writes them for the outer conflict of a nested one).
 */
function isMarker(text: string, char: string): boolean {
  if (text.length < MARKER_SIZE) return false;
  for (let i = 0; i < MARKER_SIZE; i++) if (text[i] !== char) return false;
  return text.length === MARKER_SIZE || text[MARKER_SIZE] === " " || text[MARKER_SIZE] === "\t";
}

/** The `=======` line: nothing else on it (an underline of more `=` is not one). */
function isSplitter(text: string): boolean {
  return text.length >= MARKER_SIZE && text.trimEnd() === "=======";
}

/** Whether a line could be a marker; lines that cannot are skipped cheaply. */
export function mayBeMarkerLine(text: string): boolean {
  const first = text.charCodeAt(0);
  // < = > |
  return (first === 60 || first === 61 || first === 62 || first === 124) && text.length >= MARKER_SIZE;
}

/** The lines of a text; `\n` and `\r\n` end a line. */
export function* textLines(text: string): Generator<ConflictLine> {
  let from = 0;
  for (;;) {
    const newline = text.indexOf("\n", from);
    if (newline < 0) {
      yield { text: text.slice(from), from, next: text.length };
      return;
    }
    const end = newline > from && text.charCodeAt(newline - 1) === 13 ? newline - 1 : newline;
    yield { text: text.slice(from, end), from, next: newline + 1 };
    from = newline + 1;
  }
}

type Pending = { start: ConflictLine; ancestors: ConflictLine[]; splitter: ConflictLine | null };

const lineRange = (line: ConflictLine): OffsetRange => ({ from: line.from, to: line.from + line.text.length });
const label = (line: ConflictLine) => line.text.slice(MARKER_SIZE).trim();

function complete(pending: Pending, splitter: ConflictLine, footer: ConflictLine): MergeConflict {
  const { start, ancestors } = pending;
  const currentEnd = (ancestors[0] ?? splitter).from;
  return {
    range: { from: start.from, to: footer.next },
    current: { header: lineRange(start), name: label(start), content: { from: start.next, to: currentEnd } },
    commonAncestors: ancestors.map((line, index) => ({
      header: lineRange(line),
      name: label(line),
      content: { from: line.next, to: (ancestors[index + 1] ?? splitter).from },
    })),
    splitter: lineRange(splitter),
    incoming: { header: lineRange(footer), name: label(footer), content: { from: splitter.next, to: footer.from } },
  };
}

/**
 * The conflicts of a document, in order. Incomplete blocks are skipped: a
 * `>>>>>>>` before the `=======`, or a block the document ends in. A
 * `<<<<<<<` inside a block starts over from it, so of nested conflicts the
 * inner one is found; markers outside any block are plain text.
 */
export function parseConflictLines(lines: Iterable<ConflictLine>): MergeConflict[] {
  const conflicts: MergeConflict[] = [];
  let pending: Pending | null = null;
  for (const line of lines) {
    const text = line.text;
    if (!mayBeMarkerLine(text)) continue;
    if (isMarker(text, "<")) {
      pending = { start: line, ancestors: [], splitter: null };
    } else if (!pending) {
      continue;
    } else if (!pending.splitter) {
      if (isMarker(text, "|")) pending.ancestors.push(line);
      else if (isSplitter(text)) pending.splitter = line;
      else if (isMarker(text, ">")) pending = null;
    } else if (isMarker(text, ">")) {
      conflicts.push(complete(pending, pending.splitter, line));
      pending = null;
    }
  }
  return conflicts;
}

export function parseMergeConflicts(text: string): MergeConflict[] {
  // Most documents have no conflict at all.
  if (!text.includes("<<<<<<<")) return [];
  return parseConflictLines(textLines(text));
}

/* ── CodeMirror documents ─────────────────────────────────────────────── */

/** The conflicts of an editor document (its lines are read in place, the text is not joined). */
export function parseDocumentConflicts(doc: Text): MergeConflict[] {
  return parseConflictLines(documentMarkerLines(doc));
}

/** The lines of a document that may be markers, with their offsets (a line break counts as one character). */
function* documentMarkerLines(doc: Text): Generator<ConflictLine> {
  let from = 0;
  for (const text of doc.iterLines()) {
    const next = Math.min(doc.length, from + text.length + 1);
    if (mayBeMarkerLine(text)) yield { text, from, next };
    from = next;
  }
}

/** Whether a line from `from` to `to` could be a marker. */
function rangeHasMarkerLine(doc: Text, from: number, to: number): boolean {
  for (let pos = from; ;) {
    const line = doc.lineAt(pos);
    if (mayBeMarkerLine(line.text)) return true;
    if (line.to >= to || line.number === doc.lines) return false;
    pos = line.to + 1;
  }
}

/**
 * Whether an edit could add or remove a conflict: it touches a line that is
 * or was a marker. A document without conflicts keeps none after other edits
 * (the parser only looks at marker lines).
 */
export function changeTouchesMarkers(before: Text, after: Text, changes: ChangeSet): boolean {
  let touched = false;
  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    touched ||= rangeHasMarkerLine(before, fromA, toA) || rangeHasMarkerLine(after, fromB, toB);
  });
  return touched;
}

/** Whether a file's text still has conflict markers (what VS Code's git checks before staging). */
export function hasConflictMarkers(text: string): boolean {
  // Whole conflicts only: a ======= line alone is a heading underline in RST / setext Markdown.
  return parseMergeConflicts(text).length > 0;
}

/** The conflict a position is in (from its `<<<<<<<` line to the end of its `>>>>>>>` line). */
export function conflictAt(conflicts: readonly MergeConflict[], pos: number): MergeConflict | null {
  return conflicts.find((conflict) => pos >= conflict.range.from && pos <= conflict.incoming.header.to) ?? null;
}

/** Which part of its conflict a position is in: the splitter line counts as neither side. */
export function conflictPart(conflict: MergeConflict, pos: number): "current" | "incoming" | "common" | null {
  if (pos < (conflict.commonAncestors[0]?.header.from ?? conflict.splitter.from)) return "current";
  if (pos < conflict.splitter.from) return "common";
  if (pos > conflict.splitter.to) return "incoming";
  return null;
}

/** The text that replaces a conflict (its `range`) for a choice. */
export function conflictResolution(conflict: MergeConflict, choice: ConflictChoice, slice: (from: number, to: number) => string): string {
  const current = slice(conflict.current.content.from, conflict.current.content.to);
  const incoming = slice(conflict.incoming.content.from, conflict.incoming.content.to);
  const text = choice === "current" ? current : choice === "incoming" ? incoming : current + incoming;
  // The footer ended the document without a line break: so does the resolution.
  return conflict.range.to === conflict.incoming.header.to ? text.replace(/\r?\n$/, "") : text;
}

/** The edits that resolve conflicts (non-overlapping, in document order). */
export function conflictEdits(
  conflicts: readonly MergeConflict[],
  choice: ConflictChoice,
  slice: (from: number, to: number) => string,
): { from: number; to: number; insert: string }[] {
  return conflicts.map((conflict) => ({ from: conflict.range.from, to: conflict.range.to, insert: conflictResolution(conflict, choice, slice) }));
}

/* ── side documents for "Compare Changes" ─────────────────────────────── */

/**
 * Read-only documents of the diff editor's sides: `lumen-merge:<id>:<side>:<path>`.
 * They live in memory; the window reads them like a file (App's readDocument).
 */
const PREFIX = "lumen-merge:";
const KEEP = 20;
const sides = new Map<string, { content: string; language: string }>();
let sequence = 0;

export function createConflictSides(path: string, language: string, current: string, incoming: string): { current: string; incoming: string } {
  const id = ++sequence;
  const result = { current: `${PREFIX}${id}:current:${path}`, incoming: `${PREFIX}${id}:incoming:${path}` };
  sides.set(result.current, { content: current, language });
  sides.set(result.incoming, { content: incoming, language });
  for (const key of sides.keys()) {
    if (sides.size <= KEEP) break;
    sides.delete(key);
  }
  return result;
}

/** A side document's content (`null` for other paths, or one that is gone). */
export function conflictSideDocument(path: string): { content: string; language: string; readOnly: true } | null {
  if (!path.startsWith(PREFIX)) return null;
  const side = sides.get(path);
  return side ? { ...side, readOnly: true } : null;
}
