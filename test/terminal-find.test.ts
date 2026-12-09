import { test } from "node:test";
import assert from "node:assert/strict";
import { findResultSummary, opaqueColor } from "../src/shared/terminal-find.ts";

/**
 * Find in the terminal: the result count of the find widget and the highlight
 * colors handed to xterm's search addon.
 *
 *   node --test test/terminal-find.test.ts
 */

test("the result count: nothing without a term, No results, n of m, and m+ past the highlight limit", () => {
  assert.deepEqual(findResultSummary("", -1, 0, 1000), { kind: "empty" });
  assert.deepEqual(findResultSummary("foo", -1, 0, 1000), { kind: "none" });
  assert.deepEqual(findResultSummary("foo", 0, 3, 1000), { kind: "position", position: "1", total: "3" });
  assert.deepEqual(findResultSummary("foo", 2, 3, 1000), { kind: "position", position: "3", total: "3" });
  // Matches but none selected (e.g. the output changed): the position is unknown.
  assert.deepEqual(findResultSummary("foo", -1, 3, 1000), { kind: "position", position: "?", total: "3" });
  assert.deepEqual(findResultSummary("foo", 4, 1000, 1000), { kind: "position", position: "5", total: "1000+" });
});

test("theme colors with alpha are blended over the terminal background into #rrggbb", () => {
  assert.equal(opaqueColor("#a8ac94", "#1e1e1e"), "#a8ac94");
  assert.equal(opaqueColor("#ff000080", "#000000"), "#800000");
  assert.equal(opaqueColor("#ff000080", "#ffffff"), "#ff7f7f");
  assert.equal(opaqueColor("#f00", "#000"), "#ff0000");
  assert.equal(opaqueColor("#f008", "#000"), "#880000");
  assert.equal(opaqueColor("#ffffff00", "#123456"), "#123456");
  // Without a (hex) background, over black.
  assert.equal(opaqueColor("#ff000080", undefined), "#800000");
  assert.equal(opaqueColor("#ff000080", "rgb(1, 2, 3)"), "#800000");
  // Colors that are not hex are left to the caller's fallback.
  assert.equal(opaqueColor("rgba(255, 0, 0, 0.5)", "#000000"), undefined);
  assert.equal(opaqueColor(undefined, "#000000"), undefined);
});
