import { test } from "node:test";
import assert from "node:assert/strict";
import { EditorState, Text } from "@codemirror/state";
import {
  changeTouchesMarkers,
  conflictAt,
  conflictEdits,
  conflictPart,
  conflictResolution,
  conflictSideDocument,
  createConflictSides,
  hasConflictMarkers,
  parseDocumentConflicts,
  parseMergeConflicts,
  type ConflictChoice,
  type MergeConflict,
  type OffsetRange,
} from "../src/mainview/lib/merge-conflicts.ts";

/**
 * The merge conflict parser of the editor (src/mainview/lib/merge-conflicts.ts):
 * marker blocks, diff3 base sections, CRLF, malformed and nested markers, and
 * the text each "Accept …" action leaves.
 *
 *   node --test test/merge-conflicts.test.ts
 */

const text = (lines: string[], eol = "\n") => lines.join(eol);
const at = (source: string, range: OffsetRange) => source.slice(range.from, range.to);

/** Apply the edits of a choice to every conflict, like "Accept All …". */
function resolveAll(source: string, choice: ConflictChoice, conflicts: MergeConflict[] = parseMergeConflicts(source)): string {
  let result = source;
  for (const edit of conflictEdits(conflicts, choice, (from, to) => source.slice(from, to)).reverse()) {
    result = result.slice(0, edit.from) + edit.insert + result.slice(edit.to);
  }
  return result;
}

const PLAIN = text(["before", "<<<<<<< HEAD", "ours 1", "ours 2", "=======", "theirs", ">>>>>>> feature", "after", ""]);

test("a plain conflict: sections, labels and ranges", () => {
  const [conflict, ...rest] = parseMergeConflicts(PLAIN);
  assert.ok(conflict);
  assert.equal(rest.length, 0);
  assert.equal(conflict.current.name, "HEAD");
  assert.equal(conflict.incoming.name, "feature");
  assert.equal(at(PLAIN, conflict.current.header), "<<<<<<< HEAD");
  assert.equal(at(PLAIN, conflict.current.content), "ours 1\nours 2\n");
  assert.equal(at(PLAIN, conflict.splitter), "=======");
  assert.equal(at(PLAIN, conflict.incoming.content), "theirs\n");
  assert.equal(at(PLAIN, conflict.incoming.header), ">>>>>>> feature");
  assert.equal(at(PLAIN, conflict.range), "<<<<<<< HEAD\nours 1\nours 2\n=======\ntheirs\n>>>>>>> feature\n");
  assert.deepEqual(conflict.commonAncestors, []);
});

test("accepting current, incoming or both replaces the whole block", () => {
  assert.equal(resolveAll(PLAIN, "current"), "before\nours 1\nours 2\nafter\n");
  assert.equal(resolveAll(PLAIN, "incoming"), "before\ntheirs\nafter\n");
  assert.equal(resolveAll(PLAIN, "both"), "before\nours 1\nours 2\ntheirs\nafter\n");
});

test("an empty side removes the block and its lines", () => {
  const source = text(["a", "<<<<<<< HEAD", "=======", "added", ">>>>>>> b", "z"]);
  const [conflict] = parseMergeConflicts(source);
  assert.equal(at(source, conflict!.current.content), "");
  assert.equal(resolveAll(source, "current"), "a\nz");
  assert.equal(resolveAll(source, "incoming"), "a\nadded\nz");
});

test("diff3 style: the base section belongs to neither side", () => {
  const source = text(["<<<<<<< ours", "x = 1", "||||||| merged common ancestors", "x = 0", "=======", "x = 2", ">>>>>>> theirs", ""]);
  const [conflict] = parseMergeConflicts(source);
  assert.ok(conflict);
  assert.equal(at(source, conflict.current.content), "x = 1\n");
  assert.equal(conflict.commonAncestors.length, 1);
  assert.equal(conflict.commonAncestors[0]!.name, "merged common ancestors");
  assert.equal(at(source, conflict.commonAncestors[0]!.content), "x = 0\n");
  assert.equal(at(source, conflict.incoming.content), "x = 2\n");
  assert.equal(resolveAll(source, "current"), "x = 1\n");
  assert.equal(resolveAll(source, "both"), "x = 1\nx = 2\n");
  assert.equal(conflictPart(conflict, source.indexOf("x = 1")), "current");
  assert.equal(conflictPart(conflict, source.indexOf("x = 0")), "common");
  assert.equal(conflictPart(conflict, source.indexOf("=======")), null);
  assert.equal(conflictPart(conflict, source.indexOf("x = 2")), "incoming");
  assert.equal(conflictPart(conflict, source.indexOf(">>>>>>>")), "incoming");
});

test("CRLF documents keep their line endings", () => {
  const source = text(["a", "<<<<<<< HEAD", "ours", "=======", "theirs", ">>>>>>> main", "b", ""], "\r\n");
  const [conflict] = parseMergeConflicts(source);
  assert.ok(conflict);
  assert.equal(at(source, conflict.current.header), "<<<<<<< HEAD");
  assert.equal(conflict.current.name, "HEAD");
  assert.equal(at(source, conflict.splitter), "=======");
  assert.equal(at(source, conflict.current.content), "ours\r\n");
  assert.equal(resolveAll(source, "incoming"), "a\r\ntheirs\r\nb\r\n");
  assert.equal(resolveAll(source, "both"), "a\r\nours\r\ntheirs\r\nb\r\n");
});

test("a conflict that ends the document without a line break resolves without one", () => {
  const source = text(["a", "<<<<<<< HEAD", "ours", "=======", "theirs", ">>>>>>> main"]);
  assert.equal(resolveAll(source, "current"), "a\nours");
  assert.equal(resolveAll(source, "both"), "a\nours\ntheirs");
  const crlf = text(["<<<<<<< HEAD", "ours", "=======", "theirs", ">>>>>>> main"], "\r\n");
  assert.equal(resolveAll(crlf, "incoming"), "theirs");
});

test("several conflicts are found in order and resolved in one go", () => {
  const source = text(["<<<<<<< HEAD", "a1", "=======", "b1", ">>>>>>> x", "mid", "<<<<<<< HEAD", "a2", "=======", "b2", ">>>>>>> x", "end", ""]);
  const conflicts = parseMergeConflicts(source);
  assert.equal(conflicts.length, 2);
  assert.ok(conflicts[0]!.range.to <= conflicts[1]!.range.from);
  assert.equal(resolveAll(source, "current"), "a1\nmid\na2\nend\n");
  assert.equal(resolveAll(source, "incoming"), "b1\nmid\nb2\nend\n");
  // Only the second one.
  assert.equal(resolveAll(source, "incoming", [conflicts[1]!]), "<<<<<<< HEAD\na1\n=======\nb1\n>>>>>>> x\nmid\nb2\nend\n");
});

test("the conflict at a position spans from its first marker to the end of its last", () => {
  const source = text(["x", "<<<<<<< HEAD", "a", "=======", "b", ">>>>>>> y", "z"]);
  const conflicts = parseMergeConflicts(source);
  assert.equal(conflictAt(conflicts, 0), null);
  assert.equal(conflictAt(conflicts, source.indexOf("<<<<<<<")), conflicts[0]);
  assert.equal(conflictAt(conflicts, source.indexOf(">>>>>>> y") + ">>>>>>> y".length), conflicts[0]);
  assert.equal(conflictAt(conflicts, source.indexOf("z")), null);
});

test("malformed blocks are skipped", () => {
  // Never closed.
  assert.deepEqual(parseMergeConflicts(text(["<<<<<<< HEAD", "a", "=======", "b"])), []);
  // No splitter.
  assert.deepEqual(parseMergeConflicts(text(["<<<<<<< HEAD", "a", ">>>>>>> x"])), []);
  // A footer before the splitter drops the block; the rest is plain text.
  assert.deepEqual(parseMergeConflicts(text(["<<<<<<< HEAD", "a", ">>>>>>> x", "=======", "b", ">>>>>>> y"])), []);
  // Markers with other lengths, or text right after them, are not markers.
  assert.deepEqual(parseMergeConflicts(text(["<<<<<<<< HEAD", "a", "=======", "b", ">>>>>>>> x"])), []);
  assert.deepEqual(parseMergeConflicts(text(["<<<<<<<HEAD", "a", "=======", "b", ">>>>>>> x"])), []);
  assert.deepEqual(parseMergeConflicts(text(["<<<<<<< HEAD", "a", "========", "b", ">>>>>>> x"])), []);
  // A stray footer or splitter outside a block is ignored, and a later block is still found.
  const source = text([">>>>>>> stray", "=======", "<<<<<<< HEAD", "a", "=======", "b", ">>>>>>> x"]);
  assert.equal(parseMergeConflicts(source).length, 1);
});

test("a second start marker inside a block starts over: the inner conflict of a nested one is found", () => {
  const source = text(["<<<<<<< outer", "keep", "<<<<<<< inner", "a", "=======", "b", ">>>>>>> inner", "=======", "c", ">>>>>>> outer", ""]);
  const conflicts = parseMergeConflicts(source);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0]!.current.name, "inner");
  assert.equal(at(source, conflicts[0]!.current.content), "a\n");
  assert.equal(resolveAll(source, "incoming"), "<<<<<<< outer\nkeep\nb\n=======\nc\n>>>>>>> outer\n");
  // Once the inner one is resolved, the outer one is a conflict again.
  assert.equal(parseMergeConflicts(resolveAll(source, "incoming")).length, 1);
});

test("a splitter-like line in the incoming side is content", () => {
  const source = text(["<<<<<<< HEAD", "a", "=======", "b", "=======", "c", ">>>>>>> x", ""]);
  const [conflict] = parseMergeConflicts(source);
  assert.equal(at(source, conflict!.incoming.content), "b\n=======\nc\n");
});

test("resolution text of a single conflict", () => {
  const [conflict] = parseMergeConflicts(PLAIN);
  const slice = (from: number, to: number) => PLAIN.slice(from, to);
  assert.equal(conflictResolution(conflict!, "current", slice), "ours 1\nours 2\n");
  assert.equal(conflictResolution(conflict!, "incoming", slice), "theirs\n");
});

test("files with conflict markers are detected before staging", () => {
  assert.equal(hasConflictMarkers(PLAIN), true);
  assert.equal(hasConflictMarkers(PLAIN.replace(/\n/g, "\r\n")), true);
  // A heading underline (RST, setext Markdown) is not a conflict.
  assert.equal(hasConflictMarkers("Title\r\n=======\r\n"), false);
  assert.equal(hasConflictMarkers("no markers\n  <<<<<<< indented\n"), false);
});

test("compare sides are kept in memory and read like files", () => {
  const sides = createConflictSides("C:\\repo\\a.ts", "typescript", "left", "right");
  assert.deepEqual(conflictSideDocument(sides.current), { content: "left", language: "typescript", readOnly: true });
  assert.equal(conflictSideDocument(sides.incoming)?.content, "right");
  assert.equal(conflictSideDocument("C:\\repo\\a.ts"), null);
  // Only the latest ones are kept.
  for (let i = 0; i < 30; i++) createConflictSides("b.ts", "plaintext", "", "");
  assert.equal(conflictSideDocument(sides.current), null);
});

test("editor documents: same conflicts as the text, and edits that cannot change them are recognized", () => {
  const source = text(["x", "<<<<<<< HEAD", "a", "||||||| base", "o", "=======", "b", ">>>>>>> y", "z"]);
  assert.deepEqual(parseDocumentConflicts(Text.of(source.split("\n"))), parseMergeConflicts(source));
  assert.deepEqual(parseDocumentConflicts(Text.of(["plain", "text"])), []);

  const state = EditorState.create({ doc: text(["one", "<<<<<<< HEAD", "two", ">>>>>>> x", "three"]) });
  const touches = (spec: { from: number; to?: number; insert?: string }) => {
    const tr = state.update({ changes: spec });
    return changeTouchesMarkers(state.doc, tr.state.doc, tr.changes);
  };
  // Typing in an ordinary line.
  assert.equal(touches({ from: 1, insert: "x" }), false);
  assert.equal(touches({ from: state.doc.line(5).from, insert: "more\nlines" }), false);
  // A splitter typed on its own line completes the block.
  assert.equal(touches({ from: state.doc.line(3).to, insert: "\n=======" }), true);
  // Deleting a marker line.
  const footer = state.doc.line(4);
  assert.equal(touches({ from: footer.from, to: footer.to + 1 }), true);
  // Editing a marker line.
  assert.equal(touches({ from: state.doc.line(2).to, insert: " main" }), true);
});
