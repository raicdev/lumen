import type { EditorState } from "@codemirror/state";
import { foldNodeProp, syntaxTree } from "@codemirror/language";

/**
 * Sticky scroll, the pure part: which scope headers stick to the top of the
 * editor, from the scopes (folding ranges) around the lines under them, the
 * way VS Code does it. Lines are 1-based; positions are pixels relative to
 * the top of the editor's visible area.
 */

/** A scope: its header line and its last line (start < end). */
export type Scope = { start: number; end: number };

export type StickyGeometry = {
  /** The line shown at `y`. */
  lineAt(y: number): number;
  /** The bottom of `line`. */
  bottomOf(line: number): number;
  /** The scopes containing `line` (start <= line <= end), outermost first. */
  scopesAt(line: number): readonly Scope[];
  lineHeight: number;
  maxLines: number;
};

/** A sticky line: the header line and where it is drawn (pushed up while its scope ends). */
export type StickyLine = { line: number; top: number };

export function computeStickyLines(geometry: StickyGeometry): StickyLine[] {
  const { lineHeight, maxLines } = geometry;
  const out: StickyLine[] = [];
  const used = new Set<number>();
  let y = 0;
  while (out.length < maxLines) {
    const line = geometry.lineAt(y);
    // The outermost scope not stuck yet whose header has scrolled under the sticky lines.
    const scope = geometry.scopesAt(line).find((s) => s.start < line && s.end >= line && !used.has(s.start));
    if (!scope) break;
    // The scope's last line pushes its header up as it scrolls away.
    const top = Math.min(y, geometry.bottomOf(scope.end) - lineHeight);
    out.push({ line: scope.start, top });
    used.add(scope.start);
    y = top + lineHeight;
    if (y <= 0) break;
  }
  return out;
}

/** Whether a line closes a block (`}`, `]`, `)`): it belongs to the scope it closes. */
export function isClosingLine(text: string): boolean {
  return /^\s*[}\])]/.test(text);
}

function leadingWhitespace(text: string): string {
  return /^\s*/.exec(text)![0];
}

/** Lines farther than this are not searched for an indentation scope's header or end. */
const INDENT_SCAN_LIMIT = 5_000;

/**
 * Indentation scopes (for languages with no syntax tree folding, such as
 * TextMate grammars): a non-blank line whose following lines are indented more
 * heads a scope. `indentOf` gives a line's indentation (visual columns) or null
 * for a blank line.
 */
export function indentScopesAt(line: number, lineCount: number, indentOf: (line: number) => number | null, textOf: (line: number) => string): Scope[] {
  let current = indentOf(line);
  // A blank line belongs to the block of the next non-blank line.
  for (let next = line + 1; current === null && next <= Math.min(lineCount, line + INDENT_SCAN_LIMIT); next++) current = indentOf(next);
  if (current === null || current === 0) return [];
  const out: Scope[] = [];
  const lowest = Math.max(1, line - INDENT_SCAN_LIMIT);
  for (let i = line - 1; i >= lowest && current > 0; i--) {
    const indent = indentOf(i);
    if (indent === null || indent >= current) continue;
    out.push({ start: i, end: indentScopeEnd(i, indent, lineCount, indentOf, textOf) });
    current = indent;
  }
  return out.reverse();
}

function indentScopeEnd(start: number, indent: number, lineCount: number, indentOf: (line: number) => number | null, textOf: (line: number) => string): number {
  let last = start;
  const highest = Math.min(lineCount, start + INDENT_SCAN_LIMIT);
  for (let i = start + 1; i <= highest; i++) {
    const own = indentOf(i);
    if (own === null) continue;
    if (own <= indent) return own === indent && isClosingLine(textOf(i)) ? i : last;
    last = i;
  }
  return highest === lineCount ? last : highest;
}

/**
 * Scopes from folding ranges (0-based start / end lines, as extension folding
 * providers give them) around `line`, outermost first. A range usually stops
 * before its closing bracket: the closing line is included like VS Code's
 * outline-based sticky scroll does.
 */
export function rangeScopesAt(ranges: readonly { start: number; end: number }[], line: number, lineCount: number, textOf: (line: number) => string): Scope[] {
  const byStart = new Map<number, Scope>();
  for (const range of ranges) {
    const start = range.start + 1;
    let end = Math.min(lineCount, range.end + 1);
    // Cheap test first: a range may only grow by its closing line.
    if (start > line || end + 1 < line || start > lineCount) continue;
    if (end < lineCount) {
      // The closing bracket of the scope itself: indented like its header.
      const next = textOf(end + 1);
      if (isClosingLine(next) && leadingWhitespace(next) === leadingWhitespace(textOf(start))) end++;
    }
    if (start >= end || start > line || end < line) continue;
    const known = byStart.get(start);
    if (!known || known.end < end) byStart.set(start, { start, end });
  }
  return nestedScopes([...byStart.values()]);
}

/** Scopes sorted outermost first, dropping ones that overlap without nesting. */
export function nestedScopes(scopes: Scope[]): Scope[] {
  scopes.sort((a, b) => a.start - b.start || b.end - a.end);
  const out: Scope[] = [];
  for (const scope of scopes) {
    const outer = out[out.length - 1];
    if (outer && (scope.start === outer.start || scope.end > outer.end)) continue;
    out.push(scope);
  }
  return out;
}

/**
 * Markdown sections around `line`: a heading's scope runs to the line before
 * the next heading of the same or a higher level. `headings` are in document
 * order.
 */
export function headingScopesAt(headings: readonly { line: number; level: number }[], line: number, lineCount: number): Scope[] {
  const stack: { line: number; level: number }[] = [];
  let index = 0;
  for (; index < headings.length && headings[index]!.line <= line; index++) {
    const heading = headings[index]!;
    while (stack.length && stack[stack.length - 1]!.level >= heading.level) stack.pop();
    stack.push(heading);
  }
  return stack
    .map((heading) => {
      let end = lineCount;
      for (let i = index; i < headings.length; i++) {
        if (headings[i]!.level <= heading.level) {
          end = headings[i]!.line - 1;
          break;
        }
      }
      return { start: heading.line, end };
    })
    .filter((scope) => scope.end > scope.start);
}

/** Foldable syntax nodes around the line (Lezer languages). */
export function treeScopesAt(state: EditorState, lineNumber: number): Scope[] {
  const doc = state.doc;
  const line = doc.line(lineNumber);
  const pos = line.from + /^\s*/.exec(line.text)![0].length;
  const scopes: Scope[] = [];
  for (let node: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null = syntaxTree(state).resolveInner(pos, 1); node; node = node.parent) {
    const fold = node.type.prop(foldNodeProp);
    if (!fold) continue;
    const range = fold(node, state);
    if (!range || range.to <= range.from) continue;
    const start = doc.lineAt(range.from).number;
    let end = doc.lineAt(range.to).number;
    // A fold that stops at the end of a line leaves its closing line out.
    if (end < doc.lines && range.to === doc.line(end).to && isClosingLine(doc.line(end + 1).text)) end++;
    if (start < end && start <= lineNumber && end >= lineNumber) scopes.push({ start, end });
  }
  return nestedScopes(scopes);
}

const headingCache = new WeakMap<object, { line: number; level: number }[]>();

/** Heading sections around the line (markdown). */
export function markdownScopesAt(state: EditorState, line: number): Scope[] {
  const tree = syntaxTree(state);
  let headings = headingCache.get(tree);
  if (!headings) {
    headings = [];
    for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
      const match = /^(?:ATX|Setext)Heading(\d)$/.exec(node.name);
      if (match) headings.push({ line: state.doc.lineAt(node.from).number, level: Number(match[1]) });
    }
    headingCache.set(tree, headings);
  }
  return headingScopesAt(headings, line, state.doc.lines);
}
