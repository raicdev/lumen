import { test } from "node:test";
import assert from "node:assert/strict";
import { javascriptLanguage } from "@codemirror/lang-javascript";
import { jsonLanguage } from "@codemirror/lang-json";
import { pythonLanguage } from "@codemirror/lang-python";
import { excludedRanges, scanBrackets, type OpenBracket } from "../src/mainview/lib/bracket-scan.ts";

/**
 * Bracket pair colorization: the nesting scan and the strings / comments it
 * skips (from real Lezer trees).
 *
 *   node --test test/bracket-pairs.test.ts
 */

type Event = [kind: "open" | "close" | "unexpected", text: string, depth: number];

function scan(text: string, parser?: { parse(text: string): Parameters<typeof excludedRanges>[0] }, stack: OpenBracket[] = []): Event[] {
  const events: Event[] = [];
  const excluded = parser ? excludedRanges(parser.parse(text), 0, text.length, (pos) => text.charAt(pos)) : [];
  scanBrackets(text, 0, stack, excluded, {
    open: (pos, depth) => events.push(["open", text[pos]!, depth]),
    close: (pos, depth) => events.push(["close", text[pos]!, depth]),
    unexpected: (pos) => events.push(["unexpected", text[pos]!, -1]),
  });
  return events;
}

test("brackets are colored by nesting level across kinds", () => {
  assert.deepEqual(scan("a({[x]})"), [
    ["open", "(", 0],
    ["open", "{", 1],
    ["open", "[", 2],
    ["close", "]", 2],
    ["close", "}", 1],
    ["close", ")", 0],
  ]);
});

test("a closer without an opener is unexpected and closes nothing", () => {
  assert.deepEqual(scan("( ] )"), [
    ["open", "(", 0],
    ["unexpected", "]", -1],
    ["close", ")", 0],
  ]);
  assert.deepEqual(scan("}"), [["unexpected", "}", -1]]);
});

test("a closer closes the nearest opener of its kind, leaving the ones above it open", () => {
  const stack: OpenBracket[] = [];
  assert.deepEqual(scan("{ ( }", undefined, stack), [
    ["open", "{", 0],
    ["open", "(", 1],
    ["close", "}", 0],
  ]);
  assert.equal(stack.length, 0);
});

test("the stack carries the nesting from one scanned range to the next", () => {
  const stack: OpenBracket[] = [];
  scanBrackets("f(a, {", 0, stack);
  assert.deepEqual(
    stack.map((open) => open.pos),
    [1, 5],
  );
  const depths: number[] = [];
  scanBrackets("})", 6, stack, [], { close: (_pos, depth, openPos) => depths.push(depth, openPos) });
  assert.deepEqual(depths, [1, 5, 0, 1]);
  assert.equal(stack.length, 0);
});

test("brackets in strings, comments and regexps do not count", () => {
  const text = "f(\"(\", '[', /[(]/, `{`) // )\n/* } */ g()";
  const events = scan(text, javascriptLanguage.parser);
  assert.deepEqual(events, [
    ["open", "(", 0],
    ["close", ")", 0],
    ["open", "(", 0],
    ["close", ")", 0],
  ]);
});

test("code in template literal interpolations counts, the literal text does not", () => {
  const text = "`a(${f([1])}b]`";
  assert.deepEqual(scan(text, javascriptLanguage.parser), [
    ["open", "{", 0],
    ["open", "(", 1],
    ["open", "[", 2],
    ["close", "]", 2],
    ["close", ")", 1],
    ["close", "}", 0],
  ]);
});

test("JSON property names and Python strings are skipped", () => {
  assert.deepEqual(scan('{"a(": ["]"]}', jsonLanguage.parser), [
    ["open", "{", 0],
    ["open", "[", 1],
    ["close", "]", 1],
    ["close", "}", 0],
  ]);
  assert.deepEqual(scan("x = ['(', \"]\"]  # )\n", pythonLanguage.parser), [
    ["open", "[", 0],
    ["close", "]", 0],
  ]);
});

test("excluded ranges are sorted and only cover the requested range's nodes", () => {
  const text = 'a("x"); /* c */ b("y")';
  const ranges = excludedRanges(javascriptLanguage.parser.parse(text), 0, text.length, (pos) => text.charAt(pos));
  assert.deepEqual(
    ranges.map((range) => text.slice(range.from, range.to)),
    ['"x"', "/* c */", '"y"'],
  );
  const tail = excludedRanges(javascriptLanguage.parser.parse(text), 16, text.length, (pos) => text.charAt(pos));
  assert.deepEqual(
    tail.map((range) => text.slice(range.from, range.to)),
    ['"y"'],
  );
});
