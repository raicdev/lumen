import { test } from "node:test";
import assert from "node:assert/strict";
import { EditorState, type Extension } from "@codemirror/state";
import { javascript } from "@codemirror/lang-javascript";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { ensureSyntaxTree } from "@codemirror/language";
import {
  computeStickyLines,
  headingScopesAt,
  indentScopesAt,
  markdownScopesAt,
  rangeScopesAt,
  treeScopesAt,
  type Scope,
} from "../src/mainview/lib/sticky-lines.ts";

/**
 * Sticky scroll: which scope headers stick, and the scopes from syntax trees,
 * folding ranges, markdown headings and indentation.
 *
 *   node --test test/sticky-scroll.test.ts
 */

const H = 20;

/** Lines of equal height, scrolled so `topLine` is at the top (offset `shift` pixels further). */
function geometry(topLine: number, scopes: Scope[], maxLines = 5, shift = 0) {
  const scrollTop = (topLine - 1) * H + shift;
  return {
    lineAt: (y: number) => Math.floor((scrollTop + y) / H) + 1,
    bottomOf: (line: number) => line * H - scrollTop,
    scopesAt: (line: number) => scopes.filter((s) => s.start <= line && s.end >= line),
    lineHeight: H,
    maxLines,
  };
}

test("headers of the scopes scrolled past stick, outermost first", () => {
  const scopes = [
    { start: 1, end: 100 },
    { start: 3, end: 50 },
    { start: 10, end: 20 },
  ];
  assert.deepEqual(computeStickyLines(geometry(1, scopes)), []);
  // Line 2 at the top: scope 1's header is hidden above.
  assert.deepEqual(computeStickyLines(geometry(2, scopes)), [{ line: 1, top: 0 }]);
  assert.deepEqual(computeStickyLines(geometry(12, scopes)), [
    { line: 1, top: 0 },
    { line: 3, top: 20 },
    { line: 10, top: 40 },
  ]);
  // A header shown in place (line 10, under the sticky lines' slot) is not repeated.
  assert.deepEqual(computeStickyLines(geometry(8, scopes)), [
    { line: 1, top: 0 },
    { line: 3, top: 20 },
  ]);
});

test("the max line count limits the sticky lines", () => {
  const scopes = [
    { start: 1, end: 100 },
    { start: 2, end: 90 },
    { start: 3, end: 80 },
  ];
  assert.deepEqual(
    computeStickyLines(geometry(50, scopes, 2)).map((s) => s.line),
    [1, 2],
  );
});

test("a header is pushed up as its scope's last line scrolls away", () => {
  const scopes = [
    { start: 1, end: 100 },
    { start: 5, end: 30 },
  ];
  // Line 29 at the top: scope 5's last line (30) ends at y = 40, its header's slot ends at 40.
  assert.deepEqual(computeStickyLines(geometry(29, scopes)), [
    { line: 1, top: 0 },
    { line: 5, top: 20 },
  ]);
  // 10px further: pushed up by 10px.
  assert.deepEqual(computeStickyLines(geometry(29, scopes, 5, 10)), [
    { line: 1, top: 0 },
    { line: 5, top: 10 },
  ]);
  // Scope 5 entirely scrolled away.
  assert.deepEqual(computeStickyLines(geometry(31, scopes)), [{ line: 1, top: 0 }]);
});

function stateOf(doc: string, extension: Extension): EditorState {
  const state = EditorState.create({ doc, extensions: extension });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state;
}

test("scopes come from the syntax tree's foldable nodes, closing lines included", () => {
  const doc = ["class A {", "  m() {", "    if (x) {", "      y();", "    }", "  }", "}", "f();"].join("\n");
  const state = stateOf(doc, javascript());
  assert.deepEqual(treeScopesAt(state, 4), [
    { start: 1, end: 7 },
    { start: 2, end: 6 },
    { start: 3, end: 5 },
  ]);
  assert.deepEqual(treeScopesAt(state, 6), [
    { start: 1, end: 7 },
    { start: 2, end: 6 },
  ]);
  assert.deepEqual(treeScopesAt(state, 8), []);
});

test("python blocks from the syntax tree", () => {
  const doc = ["def f():", "    if x:", "        y()", "    z()", "g()"].join("\n");
  const state = stateOf(doc, python());
  const scopes = treeScopesAt(state, 3);
  assert.deepEqual(
    scopes.map((s) => s.start),
    [1, 2],
  );
  assert.ok(scopes[0]!.end >= 4 && scopes[1]!.end === 3);
});

test("markdown sections from the headings", () => {
  const doc = ["# A", "text", "## B", "more", "### C", "deep", "## D", "end"].join("\n");
  const state = stateOf(doc, markdown());
  assert.deepEqual(markdownScopesAt(state, 6), [
    { start: 1, end: 8 },
    { start: 3, end: 6 },
    { start: 5, end: 6 },
  ]);
  assert.deepEqual(headingScopesAt([{ line: 1, level: 1 }], 1, 3), [{ start: 1, end: 3 }]);
});

test("indentation scopes for languages without a tree", () => {
  const lines = ["func main() {", "\tif x {", "\t\ty()", "", "\t}", "}", "other"];
  const indentOf = (n: number) => {
    const text = lines[n - 1]!;
    if (!text.trim()) return null;
    return /^\t*/.exec(text)![0].length * 4;
  };
  const textOf = (n: number) => lines[n - 1]!;
  assert.deepEqual(indentScopesAt(3, lines.length, indentOf, textOf), [
    { start: 1, end: 6 },
    { start: 2, end: 5 },
  ]);
  // A blank line belongs to the block after it.
  assert.deepEqual(indentScopesAt(4, lines.length, indentOf, textOf), [{ start: 1, end: 6 }]);
  assert.deepEqual(indentScopesAt(7, lines.length, indentOf, textOf), []);
});

test("scopes from extension folding ranges take the closing line", () => {
  const lines = ["function f() {", "  if (x) {", "    y();", "  }", "}"];
  const textOf = (n: number) => lines[n - 1]!;
  // 0-based ranges stopping before the closing brackets, as the TypeScript provider gives them.
  const ranges = [
    { start: 0, end: 3 },
    { start: 1, end: 2 },
  ];
  assert.deepEqual(rangeScopesAt(ranges, 3, lines.length, textOf), [
    { start: 1, end: 5 },
    { start: 2, end: 4 },
  ]);
});
