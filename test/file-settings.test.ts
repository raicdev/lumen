import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { associatedLanguage, compileExcludes, filterExcluded, relativeToRoot, unionExcludes } from "../src/shared/file-settings.ts";
import { listWorkspaceFiles, readDirTree, searchInFiles } from "../src/main/fs.ts";
import { DEFAULT_SETTINGS, getSettings, resetSetting, updateSetting } from "../src/mainview/lib/settings.ts";
import { clampZoomLevel, zoomedFontSize } from "../src/mainview/lib/editor-zoom.ts";

/**
 * files.exclude / search.exclude, files.associations and the editor font zoom.
 *
 *   node --test test/file-settings.test.ts
 */

test("exclude patterns match workspace-relative paths and everything below a matching folder", () => {
  const excluded = compileExcludes(DEFAULT_SETTINGS["files.exclude"])!;
  assert.ok(excluded(".git"));
  assert.ok(excluded("packages/app/.git"));
  assert.ok(excluded(".git/objects/ab"));
  assert.ok(excluded("sub/.DS_Store"));
  assert.ok(excluded("THUMBS.DB"), "case-insensitive");
  assert.ok(!excluded(".github/workflows/ci.yml"));
  assert.ok(!excluded("src/git.ts"));

  // A pattern without **/ is relative to the workspace folder only.
  const rooted = compileExcludes({ build: true, "out/": true, "./tmp": true })!;
  assert.ok(rooted("build"));
  assert.ok(rooted("build/a.js"));
  assert.ok(!rooted("src/build"));
  assert.ok(rooted("out/x"));
  assert.ok(rooted("tmp"));
  assert.ok(rooted("build\\win.js"), "backslashes");
});

test("false turns a pattern off; nothing to exclude gives no test", () => {
  assert.equal(compileExcludes({ "**/.git": false }), null);
  assert.equal(compileExcludes(undefined, null, {}), null);
  const excluded = compileExcludes({ "**/.git": false, "**/*.log": true })!;
  assert.ok(!excluded(".git"));
  assert.ok(excluded("logs/today.log"));
});

test("when rules exclude a file only next to a matching sibling", () => {
  const excluded = compileExcludes({ "**/*.js": { when: "$(basename).ts" } })!;
  const siblings = new Set(["app.ts", "app.js", "plain.js"]);
  assert.ok(excluded("src/app.js", siblings));
  assert.ok(!excluded("src/plain.js", siblings));
  assert.ok(!excluded("src/app.js"), "no siblings known");
});

test("search uses files.exclude and search.exclude together", () => {
  const union = unionExcludes({ "**/.git": true, "**/off": false }, { "**/node_modules": true, "**/*.min.js": { when: "$(basename).js" } });
  assert.deepEqual(Object.keys(union).sort(), ["**/*.min.js", "**/.git", "**/node_modules"]);
});

test("explorer rows are filtered relative to their workspace folder", () => {
  assert.equal(relativeToRoot("C:\\work\\app", "c:\\Work\\App\\src\\a.ts"), "src/a.ts");
  assert.equal(relativeToRoot("C:\\work\\app", "C:\\work\\apple\\a.ts"), null);
  assert.equal(relativeToRoot("memfs:/root/", "memfs:/root/dir/x"), "dir/x");
  const excluded = compileExcludes({ "**/.git": true, dist: true });
  const rows = (dir: string, names: string[]) => names.map((name) => ({ name, path: `${dir}\\${name}` }));
  assert.deepEqual(
    filterExcluded(rows("C:\\work\\app", [".git", "dist", "src"]), "C:\\work\\app", excluded).map((row) => row.name),
    ["src"],
  );
  // `dist` is relative to the workspace folder: a nested dist stays.
  assert.deepEqual(
    filterExcluded(rows("C:\\work\\app\\src", [".git", "dist"]), "C:\\work\\app", excluded).map((row) => row.name),
    ["dist"],
  );
  assert.equal(filterExcluded(rows("C:\\other", [".git"]), "C:\\work\\app", excluded).length, 1, "outside the folder: shown");
});

test("search, Quick Open and the explorer listing honour the patterns", () => {
  const dir = mkdtempSync(join(tmpdir(), "lumen-excludes-"));
  try {
    mkdirSync(join(dir, "generated"));
    mkdirSync(join(dir, "src"));
    mkdirSync(join(dir, "node_modules"));
    writeFileSync(join(dir, "generated", "out.ts"), "needle\n");
    writeFileSync(join(dir, "src", "app.ts"), "needle\n");
    writeFileSync(join(dir, "src", "app.js"), "needle\n");
    writeFileSync(join(dir, "node_modules", "dep.js"), "needle\n");

    const exclude = { "**/generated": true, "**/*.js": { when: "$(basename).ts" } };
    assert.deepEqual(listWorkspaceFiles(dir, 100, exclude), ["src/app.ts"]);
    assert.deepEqual(listWorkspaceFiles(dir).sort(), ["generated/out.ts", "src/app.js", "src/app.ts"]);

    const found = searchInFiles(dir, "needle", { excludeGlobs: exclude }).matches.map((match) => match.relativePath);
    assert.deepEqual(found, ["src/app.ts"]);

    // The explorer lists everything (node_modules too) and hides files.exclude matches itself.
    assert.ok(!readDirTree(dir, 0).some((entry) => entry.name === "node_modules"));
    assert.ok(readDirTree(dir, 0, true).some((entry) => entry.name === "node_modules"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("files.associations: exact names first, then longer patterns; path patterns match the whole path", () => {
  const associations = { "*.foo": "html", "special.foo": "markdown", "**/templates/*.html": "jinja", Jenkinsfile: "groovy", "*.sh2": "shellscript" };
  assert.equal(associatedLanguage("C:\\x\\page.foo", associations), "html");
  assert.equal(associatedLanguage("C:\\x\\Special.foo", associations), "markdown");
  assert.equal(associatedLanguage("/srv/site/templates/index.html", associations), "jinja");
  assert.equal(associatedLanguage("/srv/site/index.html", associations), undefined);
  assert.equal(associatedLanguage("/repo/Jenkinsfile", associations), "groovy");
  assert.equal(associatedLanguage("/repo/run.sh2", associations), "shell", "VS Code ids Lumen knows under another id");
  assert.equal(associatedLanguage("/repo/a.ts", { "*.ts": 3 }), undefined, "values must be language ids");
  assert.equal(associatedLanguage("/repo/a.ts", undefined), undefined);
});

test("object settings add to their defaults and store only what differs", () => {
  resetSetting("files.exclude");
  const before = getSettings()["files.exclude"];
  // Turning a default pattern off and adding one: the other defaults stay.
  updateSetting("files.exclude", { ...before, "**/.git": false, "**/dist": true });
  const merged = getSettings()["files.exclude"];
  assert.equal(merged["**/.git"], false);
  assert.equal(merged["**/dist"], true);
  assert.equal(merged["**/.svn"], true);

  // A value that only drops a default pattern keeps it (defaults are merged in, like VS Code).
  updateSetting("files.exclude", { "**/dist": true } as never);
  assert.equal(getSettings()["files.exclude"]["**/.hg"], true);
  assert.equal(getSettings()["files.exclude"]["**/.git"], true);

  // Unrelated changes keep the object's identity (listeners compare by identity).
  const identity = getSettings()["files.exclude"];
  updateSetting("editor.tabSize", 7);
  assert.equal(getSettings()["files.exclude"], identity);
  resetSetting("editor.tabSize");

  // Back to the defaults: nothing stored.
  updateSetting("files.exclude", { ...DEFAULT_SETTINGS["files.exclude"] });
  assert.deepEqual(getSettings()["files.exclude"], DEFAULT_SETTINGS["files.exclude"]);
  resetSetting("files.exclude");

  updateSetting("files.associations", { "*.foo": "html" });
  assert.deepEqual(getSettings()["files.associations"], { "*.foo": "html" });
  updateSetting("files.associations", {});
  assert.deepEqual(getSettings()["files.associations"], {});
});

test("editor font zoom is a level on top of editor.fontSize", () => {
  assert.equal(zoomedFontSize(14, 0), 14);
  assert.equal(zoomedFontSize(14, 1), 15.4);
  assert.equal(zoomedFontSize(20, -5), 10);
  assert.equal(clampZoomLevel(99), 20);
  assert.equal(clampZoomLevel(-99), -5);
  assert.equal(clampZoomLevel(Number.NaN), 0);
});

test("Quick Open skips node_modules and dot-folders unless an exclude turns them off", () => {
  const dir = mkdtempSync(join(tmpdir(), "lumen-reinclude-"));
  try {
    for (const file of ["node_modules/pkg/index.js", ".github/workflows/ci.yml", "src/a.ts"]) {
      mkdirSync(join(dir, file, ".."), { recursive: true });
      writeFileSync(join(dir, file), "x");
    }
    assert.deepEqual(listWorkspaceFiles(dir).sort(), ["src/a.ts"]);
    assert.deepEqual(listWorkspaceFiles(dir, 100, { "**/node_modules": false, ".github": false }).sort(), [
      ".github/workflows/ci.yml",
      "node_modules/pkg/index.js",
      "src/a.ts",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
