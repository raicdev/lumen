import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_SETTINGS, SETTINGS_SCHEMA } from "../src/mainview/lib/settings.ts";
import {
  contributedSettingKeys,
  importVsCodeKeybindings,
  importVsCodeSettings,
  isValidBuiltInValue,
  mergeSettingsModels,
  keybindingForJson,
  normalizeKeybinding,
  parseKeybindingsJson,
  parseSettingsJson,
  sameKeybindings,
  sameSettingsModel,
  serializeKeybindingsJson,
  serializeSettingsJson,
  settingsJsonSchema,
  type SettingsRegistry,
} from "../src/mainview/lib/settings-json.ts";
import { dedupeExtensions, findVsCodeInstalls, parseExtensionFolderName, parseExtensionsJson, vscodeLocations } from "../src/main/vscode-import.ts";
import { jsonDiagnostics, setBuiltInJsonSchemas } from "../src/main/json-service.ts";

/**
 * settings.json / keybindings.json (Preferences: Open User Settings (JSON)) and
 * Preferences: Import Settings from VS Code.
 *
 *   node --test test/settings-json.test.ts
 */

const REGISTRY: SettingsRegistry = { defaults: DEFAULT_SETTINGS, schema: SETTINGS_SCHEMA };
const FIXTURES = resolve(import.meta.dirname, "fixtures", "vscode-import", "User");
const fixture = (name: string) => readFileSync(join(FIXTURES, name), "utf8");

/* ── settings.json ────────────────────────────────────────────────────────── */

test("settings.json: built-in settings, language sections and extension settings, with comments", () => {
  const result = parseSettingsJson(
    `// user settings
    {
      "editor.fontSize": 16,
      /* block */ "files.autoSave": "afterDelay",
      "prettier.semi": false,
      "gone.setting": null,
      "[Python][markdown]": { "editor.tabSize": 4, },
    }`,
    REGISTRY,
  );
  assert.ok(result.ok);
  assert.deepEqual(result.model, {
    user: { "editor.fontSize": 16, "files.autoSave": "afterDelay" },
    languages: { python: { "editor.tabSize": 4 }, markdown: { "editor.tabSize": 4 } },
    other: { "prettier.semi": false },
  });
  assert.deepEqual(result.problems, []);
});

test("settings.json: invalid values are left out and reported", () => {
  const result = parseSettingsJson(
    JSON.stringify({
      "editor.fontSize": "big",
      "editor.wordWrap": "bounded",
      "editor.tabSize": 99,
      "editor.insertSpaces": true,
      "[go]": { "editor.defaultFormatter": "x", "editor.tabSize": "4" },
      "[rust]": 4,
    }),
    REGISTRY,
  );
  assert.ok(result.ok);
  assert.deepEqual(result.model.user, { "editor.insertSpaces": true });
  assert.deepEqual(result.model.languages, {});
  assert.deepEqual(
    result.problems.map((problem) => `${problem.kind} ${problem.key}`),
    [
      "invalid-value editor.fontSize",
      "invalid-value editor.wordWrap",
      "invalid-value editor.tabSize",
      "not-per-language editor.defaultFormatter",
      "invalid-value editor.tabSize",
      "invalid-section [rust]",
    ],
  );
});

test("settings.json: syntax errors and a root that is not an object fail; an empty file is no settings", () => {
  assert.equal(parseSettingsJson(`{ "editor.fontSize": 14 `, REGISTRY).ok, false);
  assert.equal(parseSettingsJson(`[1, 2]`, REGISTRY).ok, false);
  const empty = parseSettingsJson("  ", REGISTRY);
  assert.ok(empty.ok);
  assert.deepEqual(empty.model, { user: {}, languages: {}, other: {} });
});

test("settings.json: written out and read back to the same settings", () => {
  const model = {
    user: { "editor.fontSize": 18, "workbench.activityBar.hidden": ["search"] },
    languages: { python: { "editor.tabSize": 4 } },
    other: { "eslint.enable": true, "python.analysis": { typeCheckingMode: "strict" } },
  };
  const text = serializeSettingsJson(model);
  assert.match(text, /"\[python\]": \{\n {4}"editor\.tabSize": 4\n {2}\}/);
  const parsed = parseSettingsJson(text, REGISTRY);
  assert.ok(parsed.ok);
  assert.ok(sameSettingsModel(parsed.model, model));
  assert.equal(serializeSettingsJson({ user: {}, languages: {}, other: {} }), "{\n}\n");
});

test("settings.json: the same settings in another order are the same; a changed value is not", () => {
  const a = { user: { "editor.fontSize": 18, "editor.tabSize": 4 }, languages: { go: {} }, other: { x: { b: 1, a: 2 } } };
  const b = { user: { "editor.tabSize": 4, "editor.fontSize": 18 }, languages: {}, other: { x: { a: 2, b: 1 } } };
  assert.ok(sameSettingsModel(a, b));
  assert.ok(!sameSettingsModel(a, { ...b, user: { ...b.user, "editor.tabSize": 2 } }));
});

test("valid values follow the registry: types, choices and ranges", () => {
  assert.ok(isValidBuiltInValue(REGISTRY, "editor.wordWrap", "on"));
  assert.ok(!isValidBuiltInValue(REGISTRY, "editor.wordWrap", "bounded"));
  assert.ok(!isValidBuiltInValue(REGISTRY, "editor.fontSize", 200));
  assert.ok(!isValidBuiltInValue(REGISTRY, "editor.fontSize", Number.NaN));
  assert.ok(isValidBuiltInValue(REGISTRY, "workbench.panel.hidden", ["problems"]));
  assert.ok(!isValidBuiltInValue(REGISTRY, "workbench.panel.hidden", "problems"));
  assert.ok(!isValidBuiltInValue(REGISTRY, "no.such.setting", 1));
  // A setting added to the registry is known without a list here.
  const extended: SettingsRegistry = { defaults: { ...DEFAULT_SETTINGS, "files.exclude": { "**/.git": true } }, schema: SETTINGS_SCHEMA };
  assert.ok(isValidBuiltInValue(extended, "files.exclude", { "**/node_modules": true }));
  assert.ok(!isValidBuiltInValue(extended, "files.exclude", ["**/node_modules"]));
});

test("merging keeps the base and lets the incoming values win, language sections per language", () => {
  const merged = mergeSettingsModels(
    { user: { "editor.fontSize": 12, "editor.tabSize": 2 }, languages: { python: { "editor.tabSize": 8, "editor.insertSpaces": false } }, other: { a: 1 } },
    { user: { "editor.fontSize": 15 }, languages: { python: { "editor.tabSize": 4 }, go: { "editor.insertSpaces": false } }, other: { b: 2 } },
  );
  assert.deepEqual(merged, {
    user: { "editor.fontSize": 15, "editor.tabSize": 2 },
    languages: { python: { "editor.tabSize": 4, "editor.insertSpaces": false }, go: { "editor.insertSpaces": false } },
    other: { a: 1, b: 2 },
  });
});

test("the settings.json schema has the built-in settings, extension settings and language sections", () => {
  const schema = settingsJsonSchema(REGISTRY, {
    describe: (key) => (key === "editor.fontSize" ? "Font size" : undefined),
    extensionProperties: { "prettier.semi": { type: "boolean" } },
  }) as { properties: Record<string, Record<string, unknown>>; patternProperties: Record<string, { properties: Record<string, unknown> }> };
  assert.deepEqual(schema.properties["editor.fontSize"], { type: "number", default: 14, description: "Font size", minimum: 6, maximum: 72 });
  assert.deepEqual(schema.properties["editor.wordWrap"].enum, ["off", "on"]);
  assert.equal(schema.properties["workbench.panel.hidden"].type, "array");
  assert.deepEqual(schema.properties["prettier.semi"], { type: "boolean" });
  assert.ok(schema.patternProperties["^\\[.+\\]$"].properties["editor.tabSize"]);
});

test("the settings.json schema checks the user's settings.json (a lumen-userdata: document)", async () => {
  setBuiltInJsonSchemas([
    {
      uri: "lumen-schema:/settings.json",
      folderUri: "lumen-userdata:/User/",
      fileMatch: ["settings.json"],
      schema: settingsJsonSchema(REGISTRY),
    },
  ]);
  try {
    // The language service normalizes paths: on Windows the slashes arrive turned around.
    for (const path of ["lumen-userdata:/User/settings.json", "lumen-userdata:\\User\\settings.json"]) {
      const diagnostics = await jsonDiagnostics(path, `{\n  // comment\n  "editor.fontSize": "big",\n  "editor.wordWrap": "on",\n}`);
      assert.equal(diagnostics.length, 1, path);
      assert.equal(diagnostics[0].startLine, 2);
    }
    // Other settings.json files (a project's .vscode folder) are not Lumen's.
    assert.deepEqual(await jsonDiagnostics("lumen-userdata:/Other/settings.json", `{ "editor.fontSize": "big" }`), []);
  } finally {
    setBuiltInJsonSchemas([]);
  }
});

/* ── keybindings.json ─────────────────────────────────────────────────────── */

test("VS Code keys in Lumen's spelling", () => {
  assert.equal(normalizeKeybinding("ctrl+shift+p"), "Ctrl+Shift+P");
  assert.equal(normalizeKeybinding("shift+ctrl+alt+f12"), "Ctrl+Shift+Alt+F12");
  assert.equal(normalizeKeybinding("ctrl+k ctrl+s"), "Ctrl+K Ctrl+S");
  assert.equal(normalizeKeybinding("cmd+[KeyJ]"), "Ctrl+J");
  assert.equal(normalizeKeybinding("ctrl+[Slash]"), "Ctrl+/");
  assert.equal(normalizeKeybinding("alt+pageup"), "Alt+PageUp");
  assert.equal(normalizeKeybinding("ctrl+oem_2"), "Ctrl+/");
  assert.equal(normalizeKeybinding("ctrl+numpad1"), "Ctrl+1");
  assert.equal(normalizeKeybinding("escape"), "Escape");
  assert.equal(normalizeKeybinding("Ctrl+Shift+P"), "Ctrl+Shift+P");
  assert.equal(normalizeKeybinding("ctrl+shift"), null);
  assert.equal(normalizeKeybinding("ctrl+a ctrl+b ctrl+c"), null);
  assert.equal(normalizeKeybinding("ctrl+mediaplaypause"), null);
  assert.equal(normalizeKeybinding("ctrl+a+b"), null);
});

test("keybindings.json: keys, removed defaults and rebindings", () => {
  const result = parseKeybindingsJson(fixture("keybindings.json"));
  assert.ok(result.ok);
  assert.deepEqual(result.overrides, {
    "workbench.action.selectTheme": "",
    "workbench.view.explorer": "Ctrl+Shift+E",
    "workbench.action.quickOpen": "Ctrl+Alt+P",
    "workbench.action.togglePanel": "Ctrl+J",
    "some.unknown.command": "Ctrl+Shift+Alt+F13",
  });
  assert.deepEqual(result.problems, [{ kind: "invalid-key", key: "ctrl+k ctrl+k ctrl+k", command: "workbench.action.files.save" }]);
  const several = parseKeybindingsJson(`[{ "key": "ctrl+1", "command": "a" }, { "key": "ctrl+2", "command": "a" }, { "command": "b" }]`);
  assert.ok(several.ok);
  assert.deepEqual(several.overrides, { a: "Ctrl+2" });
  assert.deepEqual(several.problems, [
    { kind: "several-keys", command: "a" },
    { kind: "invalid-entry", index: 2 },
  ]);
  assert.equal(parseKeybindingsJson(`{ "key": "ctrl+1" }`).ok, false);
});

test("keybindings.json: written out and read back to the same overrides", () => {
  const overrides = { "workbench.action.quickOpen": "Ctrl+Alt+P", "workbench.action.selectTheme": "", "x.y": "" };
  const text = serializeKeybindingsJson(overrides, (command) => (command === "workbench.action.selectTheme" ? "Ctrl+K Ctrl+T" : undefined));
  assert.equal(
    text,
    `[\n  { "key": "ctrl+alt+p", "command": "workbench.action.quickOpen" },\n  { "key": "ctrl+k ctrl+t", "command": "-workbench.action.selectTheme" },\n  { "key": "", "command": "-x.y" }\n]\n`,
  );
  const parsed = parseKeybindingsJson(text);
  assert.ok(parsed.ok);
  assert.ok(sameKeybindings(parsed.overrides, overrides));
  assert.equal(
    serializeKeybindingsJson({}, () => undefined),
    "[\n]\n",
  );
});

/* ── import from VS Code ──────────────────────────────────────────────────── */

test("VS Code settings: what Lumen knows is imported, with VS Code values mapped to Lumen's", () => {
  const result = importVsCodeSettings(fixture("settings.json"), REGISTRY, { platform: "win32", extensionKeys: new Set(["prettier.singleQuote"]) });
  assert.ok(result.ok);
  assert.deepEqual(result.model.user, {
    "editor.fontSize": 15,
    "editor.fontFamily": "'JetBrains Mono', Consolas, monospace",
    "editor.tabSize": 4,
    "editor.cursorBlinking": true,
    "editor.wordWrap": "on",
    "editor.lineNumbers": "on",
    "editor.renderWhitespace": "all",
    "editor.minimap.enabled": false,
    "files.autoSave": "onFocusChange",
    "workbench.colorTheme": "Lumen Light",
    "workbench.iconTheme": "",
    "terminal.integrated.defaultProfile": "gitbash",
    "editor.bracketPairColorization.enabled": true,
  });
  assert.deepEqual(result.model.languages, {
    python: { "editor.tabSize": 4 },
    javascript: { "editor.formatOnSave": true },
    typescript: { "editor.formatOnSave": true },
  });
  assert.deepEqual(result.model.other, { "prettier.singleQuote": true });
  assert.equal(result.imported, 16);
  assert.deepEqual(result.skipped.sort(), [
    "[python] editor.defaultFormatter",
    "editor.fontSize.typo",
    "telemetry.telemetryLevel",
    "terminal.integrated.defaultProfile.linux",
    "terminal.integrated.fontSize",
    "update.mode",
  ]);
  // On Linux the Linux profile is the one.
  const linux = importVsCodeSettings(fixture("settings.json"), REGISTRY, { platform: "linux", extensionKeys: new Set() });
  assert.ok(linux.ok);
  assert.equal(linux.model.user["terminal.integrated.defaultProfile"], "zsh");
  assert.ok(linux.skipped.includes("prettier.singleQuote"));
});

test("VS Code settings: merged over Lumen's own", () => {
  const result = importVsCodeSettings(`{ "editor.fontSize": 15, "[python]": { "editor.tabSize": 4 } }`, REGISTRY, {
    platform: "win32",
    extensionKeys: new Set(),
  });
  assert.ok(result.ok);
  const merged = mergeSettingsModels(
    { user: { "editor.fontSize": 12, "editor.wordWrap": "on" }, languages: { python: { "editor.insertSpaces": true } }, other: { "eslint.enable": false } },
    result.model,
  );
  assert.deepEqual(merged, {
    user: { "editor.fontSize": 15, "editor.wordWrap": "on" },
    languages: { python: { "editor.insertSpaces": true, "editor.tabSize": 4 } },
    other: { "eslint.enable": false },
  });
  assert.equal(importVsCodeSettings(`{ "editor.fontSize": `, REGISTRY, { platform: "win32", extensionKeys: new Set() }).ok, false);
});

test("VS Code keybindings: only commands Lumen has", () => {
  const known = new Set(["workbench.view.explorer", "workbench.action.quickOpen", "workbench.action.selectTheme", "workbench.action.togglePanel"]);
  const result = importVsCodeKeybindings(fixture("keybindings.json"), (command) => known.has(command));
  assert.ok(result.ok);
  assert.deepEqual(result.overrides, {
    "workbench.action.selectTheme": "",
    "workbench.view.explorer": "Ctrl+Shift+E",
    "workbench.action.quickOpen": "Ctrl+Alt+P",
    "workbench.action.togglePanel": "Ctrl+J",
  });
  assert.equal(result.imported, 4);
  assert.deepEqual(result.skipped, ["some.unknown.command", "ctrl+k ctrl+k ctrl+k (workbench.action.files.save)"]);
});

test("setting keys extensions contribute", () => {
  const keys = contributedSettingKeys([
    { contributes: { configuration: { properties: { "a.one": {}, "a.two": {} } } } },
    { contributes: { configuration: [{ properties: { "b.one": {} } }, { title: "no properties" }] } },
    {},
  ]);
  assert.deepEqual([...keys].sort(), ["a.one", "a.two", "b.one"]);
});

/* ── VS Code's folders ────────────────────────────────────────────────────── */

test("VS Code's folders on each platform", () => {
  const win = vscodeLocations("win32", { APPDATA: "C:\\Users\\me\\AppData\\Roaming" }, "C:\\Users\\me");
  assert.deepEqual(win[0], {
    product: "Visual Studio Code",
    userDir: "C:\\Users\\me\\AppData\\Roaming\\Code\\User",
    extensionsDir: "C:\\Users\\me\\.vscode\\extensions",
  });
  assert.equal(win[1].userDir, "C:\\Users\\me\\AppData\\Roaming\\Code - Insiders\\User");
  assert.equal(win[2].extensionsDir, "C:\\Users\\me\\.vscode-oss\\extensions");
  assert.equal(vscodeLocations("darwin", {}, "/Users/me")[0].userDir, "/Users/me/Library/Application Support/Code/User");
  assert.equal(vscodeLocations("linux", {}, "/home/me")[0].userDir, "/home/me/.config/Code/User");
  assert.equal(vscodeLocations("linux", { XDG_CONFIG_HOME: "/xdg" }, "/home/me")[2].userDir, "/xdg/VSCodium/User");
});

test("VS Code's extension list", () => {
  assert.deepEqual(parseExtensionFolderName("ms-python.python-2024.2.1-win32-x64"), {
    id: "ms-python.python",
    version: "2024.2.1",
    folder: "ms-python.python-2024.2.1-win32-x64",
  });
  assert.equal(parseExtensionFolderName("esbenp.prettier-vscode-10.1.0")?.id, "esbenp.prettier-vscode");
  assert.equal(parseExtensionFolderName(".obsolete"), null);
  assert.equal(parseExtensionFolderName("extensions.json"), null);
  const listed = parseExtensionsJson(
    JSON.stringify([
      { identifier: { id: "dbaeumer.vscode-eslint", uuid: "x" }, version: "3.0.10", relativeLocation: "dbaeumer.vscode-eslint-3.0.10" },
      { identifier: { id: "bad id" }, version: "1.0.0" },
      { version: "1.0.0" },
    ]),
  );
  assert.deepEqual(listed, [{ id: "dbaeumer.vscode-eslint", version: "3.0.10", folder: "dbaeumer.vscode-eslint-3.0.10" }]);
  assert.deepEqual(parseExtensionsJson("not json"), []);
  const deduped = dedupeExtensions(
    [
      { id: "A.b", version: "1.10.0", folder: "a.b-1.10.0" },
      { id: "a.b", version: "1.9.0", folder: "a.b-1.9.0" },
      { id: "c.d", version: "2.0.0", folder: "c.d-2.0.0" },
    ],
    new Set(["c.d-2.0.0"]),
  );
  assert.deepEqual(deduped, [{ id: "A.b", version: "1.10.0", folder: "a.b-1.10.0" }]);
});

test("VS Code installs are found with their settings, keybindings and extensions", async () => {
  const home = mkdtempSync(join(tmpdir(), "lumen-vscode-import-"));
  try {
    const appData = process.platform === "darwin" ? join(home, "Library", "Application Support") : join(home, "AppData");
    mkdirSync(join(appData, "Code", "User"), { recursive: true });
    writeFileSync(join(appData, "Code", "User", "settings.json"), fixture("settings.json"));
    const extensions = join(home, ".vscode", "extensions");
    mkdirSync(join(extensions, "esbenp.prettier-vscode-10.1.0"), { recursive: true });
    writeFileSync(join(extensions, "esbenp.prettier-vscode-10.1.0", "package.json"), JSON.stringify({ displayName: "%name%" }));
    writeFileSync(join(extensions, "esbenp.prettier-vscode-10.1.0", "package.nls.json"), JSON.stringify({ name: "Prettier - Code formatter" }));
    mkdirSync(join(extensions, "old.one-1.0.0"));
    writeFileSync(join(extensions, ".obsolete"), JSON.stringify({ "old.one-1.0.0": true }));
    // Insiders: only an extension folder, no extensions.json.
    mkdirSync(join(home, ".vscode-insiders", "extensions", "rust-lang.rust-analyzer-0.3.1-win32-x64"), { recursive: true });

    const installs = await findVsCodeInstalls(process.platform, { APPDATA: appData, XDG_CONFIG_HOME: appData }, home);
    assert.deepEqual(
      installs.map(({ product, settings, keybindings, extensions: list }) => ({ product, settings: settings !== null, keybindings, extensions: list })),
      [
        {
          product: "Visual Studio Code",
          settings: true,
          keybindings: null,
          extensions: [{ id: "esbenp.prettier-vscode", version: "10.1.0", displayName: "Prettier - Code formatter" }],
        },
        {
          product: "Visual Studio Code - Insiders",
          settings: false,
          keybindings: null,
          extensions: [{ id: "rust-lang.rust-analyzer", version: "0.3.1", displayName: undefined }],
        },
      ],
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("editor.guides.bracketPairs: VS Code's booleans are read as Lumen's strings", () => {
  const parsed = parseSettingsJson('{ "editor.guides.bracketPairs": true, "[go]": { "editor.guides.bracketPairs": false } }', REGISTRY);
  assert.ok(parsed.ok);
  assert.equal(parsed.model.user["editor.guides.bracketPairs"], "true");
  assert.equal(parsed.model.languages.go?.["editor.guides.bracketPairs"], "false");
  const imported = importVsCodeSettings('{ "editor.guides.bracketPairs": true }', REGISTRY, { platform: "win32", extensionKeys: new Set() });
  assert.ok(imported.ok);
  assert.equal(imported.model.user["editor.guides.bracketPairs"], "true");
});

test("keybindings.json: numpad 0 is its own key, as keyFromEvent reports it", () => {
  assert.equal(normalizeKeybinding("ctrl+numpad0"), "Ctrl+NumPad0");
  assert.equal(normalizeKeybinding("ctrl+numpad5"), "Ctrl+5");
  assert.equal(normalizeKeybinding(keybindingForJson("Ctrl+NumPad0")), "Ctrl+NumPad0");
});
