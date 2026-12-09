import { getStyleTags, tags, type Tag } from "@lezer/highlight";

/**
 * Bracket pairs ((), [], {}) for bracket pair colorization and guides, the
 * pure part: a forward scan that keeps a stack of the open brackets, and the
 * ranges of strings and comments (from the syntax tree) whose brackets do not
 * count. Works for Lezer trees and the flat token trees of TextMate grammars
 * (StreamLanguage) alike, since both carry highlighting tags.
 */

/** An open bracket on the stack: its character code and document position. */
export type OpenBracket = { readonly ch: number; readonly pos: number };

/** A document range [from, to). */
export type Span = { from: number; to: number };

/** What the scan reports for every bracket it meets. */
export type BracketVisitor = {
  /** An opening bracket at `pos` at nesting `depth` (0: outermost). */
  open?(pos: number, depth: number): void;
  /** A closing bracket matched with the opener at `openPos`, at nesting `depth`. */
  close?(pos: number, depth: number, openPos: number): void;
  /** A closing bracket with no opener of its kind. */
  unexpected?(pos: number): void;
};

const OPEN_PAREN = 40; // (
const CLOSE_PAREN = 41; // )
const OPEN_SQUARE = 91; // [
const CLOSE_SQUARE = 93; // ]
const OPEN_CURLY = 123; // {
const CLOSE_CURLY = 125; // }

/** How far down the stack a closer may look for its opener (the openers above it stay unclosed). */
const MAX_RECOVERY = 64;

/** The opener of a closing bracket's kind, 0 for anything else. */
export function openerOf(ch: number): number {
  return ch === CLOSE_PAREN ? OPEN_PAREN : ch === CLOSE_SQUARE ? OPEN_SQUARE : ch === CLOSE_CURLY ? OPEN_CURLY : 0;
}

export function isOpener(ch: number): boolean {
  return ch === OPEN_PAREN || ch === OPEN_SQUARE || ch === OPEN_CURLY;
}

/**
 * Scan `text` (starting at document offset `offset`), updating `stack` in
 * place. `excluded` are sorted string / comment ranges whose brackets are
 * skipped. A closer that does not match the innermost opener closes the
 * nearest opener of its kind (the ones above it stay unclosed); with none it
 * is unexpected and closes nothing.
 */
export function scanBrackets(text: string, offset: number, stack: OpenBracket[], excluded: readonly Span[] = [], visitor: BracketVisitor = {}): void {
  let skip = 0;
  // Ranges entirely before the text cannot matter.
  while (skip < excluded.length && excluded[skip]!.to <= offset) skip++;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    const opens = isOpener(ch);
    const opener = opens ? 0 : openerOf(ch);
    if (!opens && !opener) continue;
    const pos = offset + i;
    while (skip < excluded.length && excluded[skip]!.to <= pos) skip++;
    const range = excluded[skip];
    if (range && range.from <= pos) {
      // Jump past the excluded range.
      i = range.to - offset - 1;
      continue;
    }
    if (opens) {
      visitor.open?.(pos, stack.length);
      stack.push({ ch, pos });
      continue;
    }
    let index = stack.length - 1;
    const lowest = Math.max(0, stack.length - MAX_RECOVERY);
    while (index >= lowest && stack[index]!.ch !== opener) index--;
    if (index < lowest) {
      visitor.unexpected?.(pos);
      continue;
    }
    const open = stack[index]!;
    stack.length = index;
    visitor.close?.(pos, index, open.pos);
  }
}

/* ── strings and comments ───────────────────────────────────────────────── */

type NodeRef = Parameters<typeof getStyleTags>[0];

/** The syntax tree, as far as the scan needs it (`Tree` of @lezer/common). */
export type TreeLike = {
  readonly length: number;
  iterate(spec: { from?: number; to?: number; enter(node: NodeRef): boolean | void }): void;
};

const kindCache = new WeakMap<object, Kind>();

/** 0: code, 1: string / comment / regexp (brackets do not count), 2: escape (part of a string). */
type Kind = 0 | 1 | 2;

function tagsKind(list: readonly Tag[] | undefined): Kind {
  if (!list) return 0;
  for (const tag of list) {
    for (const parent of tag.set) {
      if (parent === tags.string || parent === tags.comment || parent === tags.regexp) return 1;
      if (parent === tags.escape) return 2;
    }
  }
  return 0;
}

function kindOf(node: NodeRef): Kind {
  // Style rules hardly ever depend on the context for strings and comments: cache by node type.
  let kind = kindCache.get(node.type);
  if (kind === undefined) {
    kind = tagsKind(getStyleTags(node)?.tags);
    kindCache.set(node.type, kind);
  }
  return kind;
}

const QUOTES = new Set(["'", '"', "`"]);

/**
 * The string, comment and regexp ranges of `tree` between `from` and `to`,
 * sorted. Code nested in a string (template literal interpolations) is left
 * out of its string's ranges. Leaf tokens starting with a quote count as
 * strings too (JSON property names, …). `charAt` reads the document.
 */
export function excludedRanges(tree: TreeLike, from: number, to: number, charAt: (pos: number) => string): Span[] {
  const out: Span[] = [];
  if (!tree.length) return out;
  tree.iterate({
    from,
    to,
    enter(ref) {
      if (ref.to <= ref.from || ref.type.isTop) return;
      const kind = kindOf(ref);
      const node = ref.node;
      if (kind !== 1) {
        if (!node.firstChild && QUOTES.has(charAt(ref.from)) && !ref.type.isError) {
          out.push({ from: ref.from, to: ref.to });
          return false;
        }
        return;
      }
      // A string or comment: everything but the code nested in it.
      let start = ref.from;
      let code = false;
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (kindOf(child) !== 0 || child.to <= child.from) continue;
        if (child.from > start) out.push({ from: start, to: child.from });
        start = child.to;
        code = true;
      }
      if (ref.to > start) out.push({ from: start, to: ref.to });
      return code ? undefined : false;
    },
  });
  out.sort((a, b) => a.from - b.from);
  return out;
}
