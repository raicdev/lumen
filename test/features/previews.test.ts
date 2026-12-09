import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  blockStartLines,
  classifyImage,
  classifyLink,
  fitScale,
  formatFileSize,
  imageMimeType,
  isImagePath,
  isMarkdownPath,
  resolveLocalPath,
  scrollAnchor,
  slugify,
  splitFrontMatter,
  zoomStep,
} from "../../src/shared/previews.ts";
import { renderMarkdownBlocks } from "../../src/mainview/features/previews/markdown-blocks.ts";
import { readFileChunk, readTextFile } from "../../src/main/fs.ts";

/**
 * The built-in preview editors: which files they open, image zoom, how links
 * and images of a Markdown file resolve, source lines of rendered blocks, and
 * the main process' binary reads.
 *
 *   node --test test/features/previews.test.ts
 */

test("images and Markdown files are recognised by extension", () => {
  for (const name of ["a.png", "B.JPG", "c.jpeg", "d.gif", "e.webp", "f.bmp", "g.ico", "h.svg", "i.avif"]) assert.ok(isImagePath(`C:\\x\\${name}`), name);
  assert.equal(isImagePath("C:\\x\\a.tiff"), false);
  assert.equal(isImagePath("C:\\x\\.png"), false);
  assert.equal(isImagePath("untitled:a.png"), false);
  assert.equal(imageMimeType("/a/b.SVG"), "image/svg+xml");
  assert.equal(imageMimeType("/a/b.txt"), undefined);
  assert.ok(isMarkdownPath("/a/README.md"));
  assert.ok(isMarkdownPath("/a/notes.markdown"));
  assert.equal(isMarkdownPath("/a/md"), false);
});

test("sizes read like VS Code's", () => {
  assert.equal(formatFileSize(512), "512 B");
  assert.equal(formatFileSize(1536), "1.5 KB");
  assert.equal(formatFileSize(10 * 1024 * 1024), "10 MB");
  assert.equal(formatFileSize(250 * 1024), "250 KB");
});

test("zoom steps through the levels and fits without enlarging", () => {
  assert.equal(zoomStep(1, 1), 1.5);
  assert.equal(zoomStep(1, -1), 0.9);
  assert.equal(zoomStep(0.42, 1), 0.5);
  assert.equal(zoomStep(0.42, -1), 0.4);
  assert.equal(zoomStep(20, 1), 20);
  assert.equal(zoomStep(0.1, -1), 0.1);
  assert.equal(fitScale(100, 50, 800, 600), 1);
  assert.equal(fitScale(1600, 600, 800, 600), 0.5);
  assert.equal(fitScale(0, 0, 800, 600), 1);
});

test("local paths resolve against the document's folder, / against the workspace", () => {
  const doc = "C:\\proj\\docs\\README.md";
  assert.equal(resolveLocalPath("img/a.png", doc), "C:\\proj\\docs\\img\\a.png");
  assert.equal(resolveLocalPath("./a%20b.png", doc), "C:\\proj\\docs\\a b.png");
  assert.equal(resolveLocalPath("../../../../x.png", doc), "C:\\x.png");
  assert.equal(resolveLocalPath("/assets/x.png", doc, "C:\\proj"), "C:\\proj\\assets\\x.png");
  assert.equal(resolveLocalPath("/assets/x.png", doc), "C:\\assets\\x.png");
  assert.equal(resolveLocalPath("file:///C:/other/y.png", doc), "C:\\other\\y.png");
  assert.equal(resolveLocalPath("javascript:alert(1)", doc), null);
  assert.equal(resolveLocalPath("D:\\z.md", doc), "D:\\z.md");
  assert.equal(resolveLocalPath("../b.md", "/home/me/p/a.md"), "/home/me/b.md");
  assert.equal(resolveLocalPath("/abs/c.md", "/home/me/p/a.md"), "/abs/c.md");
  assert.equal(resolveLocalPath("x.png", "\\\\server\\share\\doc.md"), "\\\\server\\share\\x.png");
});

test("links open headings, the browser or files; other schemes nothing", () => {
  const doc = "C:\\proj\\README.md";
  assert.deepEqual(classifyLink("#install-steps", doc), { kind: "anchor", id: "install-steps" });
  assert.deepEqual(classifyLink("https://example.com/a?b#c", doc), { kind: "external", url: "https://example.com/a?b#c" });
  assert.deepEqual(classifyLink("mailto:a@b.c", doc), { kind: "external", url: "mailto:a@b.c" });
  assert.deepEqual(classifyLink("docs/guide.md#usage", doc), { kind: "file", path: "C:\\proj\\docs\\guide.md", fragment: "usage" });
  assert.deepEqual(classifyLink("javascript:alert(1)", doc), { kind: "none" });
  assert.deepEqual(classifyLink("vscode://x", doc), { kind: "none" });
  assert.deepEqual(classifyLink("", doc), { kind: "none" });
});

test("images load from https, data:image or local files only", () => {
  const doc = "/p/README.md";
  assert.deepEqual(classifyImage("https://img.shields.io/x.svg", doc), { kind: "url", url: "https://img.shields.io/x.svg" });
  assert.deepEqual(classifyImage("data:image/png;base64,AAAA", doc), { kind: "url", url: "data:image/png;base64,AAAA" });
  assert.deepEqual(classifyImage("http://insecure/x.png", doc), { kind: "none" });
  assert.deepEqual(classifyImage("data:text/html;base64,AAAA", doc), { kind: "none" });
  assert.deepEqual(classifyImage("media/logo.png?raw=1", doc), { kind: "file", path: "/p/media/logo.png" });
});

test("heading anchors follow GitHub's", () => {
  assert.equal(slugify("Getting Started!"), "getting-started");
  assert.equal(slugify("  API: v2.0 (beta) "), "api-v20-beta");
  assert.equal(slugify("日本語 の 見出し"), "日本語-の-見出し");
  assert.equal(slugify("snake_case-name"), "snake_case-name");
});

test("front matter is hidden and lines are counted past it", () => {
  assert.deepEqual(splitFrontMatter("---\ntitle: x\n---\n# A\n"), { body: "# A\n", lines: 3 });
  assert.deepEqual(splitFrontMatter("# A\n---\n"), { body: "# A\n---\n", lines: 0 });
  assert.deepEqual(blockStartLines(["# A\n", "\n", "text\nmore\n", "\n", "- x\n"], 2), [2, 3, 4, 6, 7]);
});

test("scroll anchors interpolate between blocks", () => {
  assert.deepEqual(scrollAnchor([0, 4, 10], 0), { index: 0, fraction: 0 });
  assert.deepEqual(scrollAnchor([0, 4, 10], 2), { index: 0, fraction: 0.5 });
  assert.deepEqual(scrollAnchor([0, 4, 10], 7), { index: 1, fraction: 0.5 });
  assert.deepEqual(scrollAnchor([0, 4, 10], 50), { index: 2, fraction: 0 });
  assert.deepEqual(scrollAnchor([3, 4], 1), { index: 0, fraction: 0 });
  assert.equal(scrollAnchor([], 3), null);
});

test("Markdown renders GitHub-flavored blocks with their source lines", () => {
  const source = [
    "---",
    "title: Doc",
    "---",
    "# Title",
    "",
    "Text with [ref][a] and ~~old~~.",
    "",
    "- [ ] todo",
    "- [x] done",
    "",
    "```ts",
    "const a = 1;",
    "```",
    "",
    "| a | b |",
    "|:-:|--:|",
    "| 1 | 2 |",
    "",
    "[a]: https://example.com",
  ].join("\n");
  const blocks = renderMarkdownBlocks(source);
  assert.deepEqual(
    blocks.map((block) => block.line),
    [3, 5, 7, 10, 14],
  );
  assert.match(blocks[0]!.html, /<h1>Title<\/h1>/);
  assert.match(blocks[1]!.html, /<a href="https:\/\/example.com">ref<\/a>/);
  assert.match(blocks[1]!.html, /<del>old<\/del>/);
  assert.match(blocks[2]!.html, /type="checkbox"/);
  assert.match(blocks[3]!.html, /class="language-ts"/);
  assert.match(blocks[4]!.html, /<table>/);
  assert.match(blocks[4]!.html, /align="center"/);
});

test("binary files are refused as text unless forced, and read in chunks", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lumen-previews-test-"));
  try {
    const png = join(dir, "a.png");
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 4, 5]);
    writeFileSync(png, bytes);
    const refused = await readTextFile(png);
    assert.ok("error" in refused && refused.binary);
    const blob = join(dir, "data.bin2");
    writeFileSync(blob, Buffer.from([1, 0, 2, 0]));
    const sniffed = await readTextFile(blob);
    assert.ok("error" in sniffed && sniffed.binary);
    const forced = await readTextFile(blob, undefined, true);
    assert.ok(!("error" in forced));

    const whole = await readFileChunk(png);
    assert.ok(!("error" in whole));
    assert.equal(whole.size, bytes.length);
    assert.deepEqual(Buffer.from(whole.data, "base64"), bytes);
    const part = await readFileChunk(png, 4, 3);
    assert.ok(!("error" in part));
    assert.deepEqual([...Buffer.from(part.data, "base64")], [0, 1, 2]);
    assert.equal(part.version, whole.version);
    const past = await readFileChunk(png, 100, 10);
    assert.ok(!("error" in past) && past.data === "");
    const missing = await readFileChunk(join(dir, "missing.png"));
    assert.deepEqual(missing, { error: "File not found" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
