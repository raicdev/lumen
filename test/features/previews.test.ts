import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
  isPathInside,
  isUncOrDevicePath,
  resolveLocalPath,
  scrollAnchor,
  slugify,
  splitFrontMatter,
  zoomStep,
} from "../../src/shared/previews.ts";
import { renderMarkdown } from "../../src/mainview/features/previews/markdown-blocks.ts";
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
  assert.equal(resolveLocalPath("file://localhost/C:/other/y.png", doc), "C:\\other\\y.png");
});

test("UNC paths, device paths and file: URLs of other hosts never resolve (no SMB / NTLM)", () => {
  const doc = "C:\\proj\\docs\\README.md";
  for (const target of [
    "\\\\evil.example\\share\\a.png",
    "//evil.example/share/a.png",
    "\\\\?\\C:\\proj\\a.png",
    "\\\\.\\C:\\proj\\a.png",
    "\\\\?\\UNC\\evil.example\\share\\a.png",
    "\\??\\UNC\\evil.example\\share\\a.png",
    "/??/UNC/evil.example/share/a.png",
    "%5C%5Cevil.example%5Cshare%5Ca.png",
    "%2F%2Fevil.example/share/a.png",
    "file:////evil.example/share/a.png",
    "file://///evil.example/share/a.png",
    "file://evil.example/share/a.png",
    "file://127.0.0.1/c$/a.png",
    "file:\\\\evil.example\\share\\a.png",
    "file:///%5C%5Cevil.example%5Cshare%5Ca.png",
    "file://localhost//evil.example/share/a.png",
  ]) {
    assert.equal(resolveLocalPath(target, doc, "C:\\proj"), null, target);
    assert.deepEqual(classifyImage(target, doc, "C:\\proj"), { kind: "none" }, target);
    assert.deepEqual(classifyLink(target, doc, "C:\\proj"), { kind: "none" }, target);
  }
  // A document (or workspace) on a share resolves nothing either.
  assert.equal(resolveLocalPath("x.png", "\\\\server\\share\\doc.md"), null);
  assert.equal(resolveLocalPath("/x.png", "C:\\p\\doc.md", "\\\\server\\share"), null);
  assert.deepEqual(classifyImage("x.png", "\\\\server\\share\\doc.md"), { kind: "none" });
  assert.ok(isUncOrDevicePath("\\\\server\\share"));
  assert.ok(isUncOrDevicePath("//server/share"));
  assert.ok(isUncOrDevicePath("\\??\\C:\\x"));
  assert.equal(isUncOrDevicePath("C:\\x\\??\\y"), false);
  assert.equal(isUncOrDevicePath("/home/me/x"), false);
});

test("local images only come from the workspace or the document's folder tree", () => {
  const doc = "C:\\proj\\docs\\README.md";
  assert.deepEqual(classifyImage("img/a.png", doc), { kind: "file", path: "C:\\proj\\docs\\img\\a.png" });
  assert.deepEqual(classifyImage("../logo.png", doc, "C:\\proj"), { kind: "file", path: "C:\\proj\\logo.png" });
  assert.deepEqual(classifyImage("/assets/x.png", doc, "C:\\proj"), { kind: "file", path: "C:\\proj\\assets\\x.png" });
  assert.deepEqual(classifyImage("file:///C:/proj/docs/a.png", doc, "C:\\proj"), { kind: "file", path: "C:\\proj\\docs\\a.png" });
  assert.deepEqual(classifyImage("file:///c:/PROJ/a.png", doc, "C:\\proj"), { kind: "file", path: "c:\\PROJ\\a.png" });
  // `..` out of both roots, other folders, drives and the drive root without a workspace.
  assert.deepEqual(classifyImage("../../secret.png", doc, "C:\\proj"), { kind: "none" });
  assert.deepEqual(classifyImage("../logo.png", doc), { kind: "none" });
  assert.deepEqual(classifyImage("/assets/x.png", doc), { kind: "none" });
  assert.deepEqual(classifyImage("C:\\Users\\me\\a.png", doc, "C:\\proj"), { kind: "none" });
  assert.deepEqual(classifyImage("D:\\a.png", doc, "C:\\proj"), { kind: "none" });
  assert.deepEqual(classifyImage("file:///C:/projects/a.png", doc, "C:\\proj"), { kind: "none" });
  assert.deepEqual(classifyImage("img/../../../x.png", doc, "C:\\proj"), { kind: "none" });
  // POSIX paths are case-sensitive.
  assert.deepEqual(classifyImage("../x.png", "/home/me/p/a.md", "/home/me/p"), { kind: "none" });
  assert.deepEqual(classifyImage("sub/x.png", "/home/me/p/a.md", "/home/me/P"), { kind: "file", path: "/home/me/p/sub/x.png" });
  assert.deepEqual(classifyImage("../../x.png", "/home/me/p/docs/a.md", "/home/me/P"), { kind: "none" });
  // Untitled documents: the workspace only.
  assert.deepEqual(classifyImage("C:\\proj\\a.png", "untitled:Untitled-1", "C:\\proj"), { kind: "file", path: "C:\\proj\\a.png" });
  assert.deepEqual(classifyImage("C:\\other\\a.png", "untitled:Untitled-1", "C:\\proj"), { kind: "none" });
  assert.ok(isPathInside("C:\\proj\\a\\b.png", "c:/PROJ/"));
  assert.ok(isPathInside("C:\\proj", "C:\\proj"));
  assert.equal(isPathInside("C:\\project\\a.png", "C:\\proj"), false);
  assert.ok(isPathInside("C:\\a.png", "C:\\"));
  assert.ok(isPathInside("/a/b", "/"));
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
  const { html, lineAttribute } = renderMarkdown(source, "data-l");
  assert.equal(lineAttribute, "data-l");
  assert.deepEqual(
    [...html.matchAll(/data-l="(\d+)"/g)].map((match) => Number(match[1])),
    [3, 5, 7, 10, 14],
  );
  assert.match(html, /<h1 data-l="3">Title<\/h1>/);
  assert.match(html, /<p data-l="5">Text with <a href="https:\/\/example.com">ref<\/a>/);
  assert.match(html, /<del>old<\/del>/);
  assert.match(html, /<ul data-l="7">/);
  assert.match(html, /type="checkbox"/);
  assert.match(html, /<pre data-l="10"><code class="language-ts">/);
  assert.match(html, /<table data-l="14">/);
  assert.match(html, /align="center"/);
  assert.doesNotMatch(html, /title: Doc/);
});

test("HTML that wraps Markdown stays one piece of HTML (centered READMEs, <details>)", () => {
  const centered = renderMarkdown(
    ['<div align="center">', "", '<img src="logo.png" width="120">', "", "# Name", "", "</div>", "", "After"].join("\n"),
    "data-l",
  );
  // One string, in order: the <div> holds the image and the heading once parsed.
  assert.match(
    centered.html,
    /^<div data-l="0" align="center">\s*<img data-l="2" src="logo.png" width="120">\s*<h1 data-l="4">Name<\/h1>\s*<\/div>\s*<p data-l="8">After<\/p>/,
  );
  const details = renderMarkdown(["<details>", "<summary>More</summary>", "", "- **one**", "- two", "", "</details>"].join("\n"), "data-l");
  assert.match(
    details.html,
    /^<details data-l="0">\s*<summary>More<\/summary>\s*<ul data-l="3">\s*<li><strong>one<\/strong><\/li>\s*<li>two<\/li>\s*<\/ul>\s*<\/details>/,
  );
  // Comments and text-first HTML blocks get no marker; the default marker is random.
  assert.doesNotMatch(renderMarkdown("<!-- note -->\n\ntext", "data-l").html, /<!--[^>]*data-l/);
  const first = renderMarkdown("x").lineAttribute;
  assert.match(first, /^data-lumen-line-[a-z0-9]+$/);
  assert.notEqual(first, renderMarkdown("x").lineAttribute);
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
    const folder = await readFileChunk(dir);
    assert.deepEqual(folder, { error: "Not a file" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readFileChunk refuses UNC, device and relative paths before touching the file system", async () => {
  // TEST-NET-1 (192.0.2.0/24) is never routed; the refusal happens before any connection anyway.
  for (const path of [
    "\\\\192.0.2.1\\share\\a.png",
    "//192.0.2.1/share/a.png",
    "\\\\?\\UNC\\192.0.2.1\\share\\a.png",
    "\\\\?\\C:\\a.png",
    "\\\\.\\PhysicalDrive0",
    "\\??\\UNC\\192.0.2.1\\share\\a.png",
    "a.png",
  ]) {
    const started = Date.now();
    const result = await readFileChunk(path);
    assert.ok("error" in result, path);
    assert.ok(Date.now() - started < 1000, path);
  }
  if (process.platform === "win32") {
    assert.ok("error" in (await readFileChunk("C:\\proj\\CON")));
    assert.ok("error" in (await readFileChunk("C:\\proj\\nul.png")));
    assert.ok("error" in (await readFileChunk("\\proj\\a.png")));
  }
});

test("readFileChunk refuses symbolic links that lead to a share", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "lumen-previews-link-"));
  try {
    mkdirSync(join(dir, "real"));
    writeFileSync(join(dir, "real", "a.png"), Buffer.from([1, 2, 3]));
    // A link to a local folder (a junction on Windows: no privilege needed) is followed.
    symlinkSync(join(dir, "real"), join(dir, "local"), "junction");
    const local = await readFileChunk(join(dir, "local", "a.png"));
    assert.ok(!("error" in local));
    assert.equal(local.size, 3);
    try {
      symlinkSync("\\\\192.0.2.1\\share\\a.png", join(dir, "remote.png"), "file");
      symlinkSync("//192.0.2.1/share", join(dir, "remote-dir"), "dir");
    } catch {
      t.skip("symbolic links to a share cannot be created here (Windows without Developer Mode)");
      return;
    }
    const started = Date.now();
    assert.deepEqual(await readFileChunk(join(dir, "remote.png")), { error: "Network and device paths are not read" });
    assert.deepEqual(await readFileChunk(join(dir, "remote-dir", "a.png")), { error: "Network and device paths are not read" });
    // Through the local link to the link to the share.
    symlinkSync(join(dir, "remote.png"), join(dir, "real", "again.png"), "file");
    assert.deepEqual(await readFileChunk(join(dir, "local", "again.png")), { error: "Network and device paths are not read" });
    assert.ok(Date.now() - started < 1000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
