import { parseJsonc } from "../../shared/jsonc.ts";

/**
 * The user settings and keyboard shortcuts as JSON files, the way VS Code keeps them
 * (settings.json with `"[language]": {...}` sections, keybindings.json as a list of
 * `{ key, command }`), and the import of a VS Code user folder into them.
 *
 * Pure: the settings registry (DEFAULT_SETTINGS / SETTINGS_SCHEMA) and the known commands
 * come in as arguments, so settings added to the registry are picked up without a list here.
 */

/* ── the registry ─────────────────────────────────────────────────────────── */

export type SettingsRegistry = {
  /** Built-in setting → its default (the type a value must have). */
  defaults: Readonly<Record<string, unknown>>;
  /** Choices and ranges of the built-in settings (SETTINGS_SCHEMA). */
  schema: readonly { key: string; options?: readonly string[]; min?: number; max?: number }[];
};

const isPlainObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** Whether `value` is a valid value of the built-in setting `key`: its type, one of its options, inside its range. */
export function isValidBuiltInValue(registry: SettingsRegistry, key: string, value: unknown): boolean {
  if (!Object.hasOwn(registry.defaults, key)) return false;
  const base = registry.defaults[key];
  if (Array.isArray(base)) {
    if (!Array.isArray(value)) return false;
  } else if (isPlainObject(base)) {
    if (!isPlainObject(value)) return false;
  } else if (typeof value !== typeof base || value === null) return false;
  if (typeof value === "number" && !Number.isFinite(value)) return false;
  const entry = registry.schema.find((candidate) => candidate.key === key);
  if (entry?.options && typeof value === "string" && !entry.options.includes(value)) return false;
  if (typeof value === "number" && ((entry?.min !== undefined && value < entry.min) || (entry?.max !== undefined && value > entry.max))) return false;
  return true;
}

/* ── settings.json ────────────────────────────────────────────────────────── */

export type UserSettingsModel = {
  /** Built-in settings the user set. */
  user: Record<string, unknown>;
  /** `[language]` overrides of built-in settings, by lower-case language id. */
  languages: Record<string, Record<string, unknown>>;
  /** Every other key (settings of extensions), kept as written. */
  other: Record<string, unknown>;
};

export type SettingsProblem =
  /** A built-in setting with a value of the wrong type, not one of its options or out of range. */
  | { kind: "invalid-value"; key: string; language?: string }
  /** A `[language]` section holds a setting Lumen cannot set per language. */
  | { kind: "not-per-language"; key: string; language: string }
  /** `"[python]": 4`: a language section that is not an object. */
  | { kind: "invalid-section"; key: string };

export type ParseResult<T> = ({ ok: true } & T) | { ok: false; error: string };

/** `[javascript][typescript]` → the language ids (lower case); null when `key` is not a language section. */
export function languageSectionIds(key: string): string[] | null {
  if (!/^\s*(\[[^\]]+\]\s*)+$/.test(key)) return null;
  const ids = [...key.matchAll(/\[([^\]]+)\]/g)].map((match) => match[1].trim().toLowerCase()).filter(Boolean);
  return ids.length ? ids : null;
}

function parseText(text: string): { value: unknown } | { error: string } {
  if (!text.trim()) return { value: undefined };
  try {
    return { value: parseJsonc(text.replace(/^\uFEFF/, "")) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** The text of settings.json → what it sets. Invalid built-in values are left out and reported. */
export function parseSettingsJson(text: string, registry: SettingsRegistry): ParseResult<{ model: UserSettingsModel; problems: SettingsProblem[] }> {
  const parsed = parseText(text);
  if ("error" in parsed) return { ok: false, error: parsed.error };
  const root = parsed.value ?? {};
  if (!isPlainObject(root)) return { ok: false, error: "settings.json must hold an object ({ ... })." };
  const model: UserSettingsModel = { user: {}, languages: {}, other: {} };
  const problems: SettingsProblem[] = [];
  for (const [key, value] of Object.entries(root)) {
    const languages = languageSectionIds(key);
    if (languages) {
      if (!isPlainObject(value)) {
        problems.push({ kind: "invalid-section", key });
        continue;
      }
      for (const [setting, raw] of Object.entries(value)) {
        const settingValue = normalizeValue(setting, raw);
        if (!Object.hasOwn(registry.defaults, setting)) {
          problems.push({ kind: "not-per-language", key: setting, language: languages.join(", ") });
          continue;
        }
        if (!isValidBuiltInValue(registry, setting, settingValue)) {
          problems.push({ kind: "invalid-value", key: setting, language: languages.join(", ") });
          continue;
        }
        for (const language of languages) model.languages[language] = { ...model.languages[language], [setting]: settingValue };
      }
      continue;
    }
    if (Object.hasOwn(registry.defaults, key)) {
      const normalized = normalizeValue(key, value);
      if (isValidBuiltInValue(registry, key, normalized)) model.user[key] = normalized;
      else problems.push({ kind: "invalid-value", key });
      continue;
    }
    // null resets an extension setting, as the Settings editor does.
    if (value !== null && value !== undefined) model.other[key] = value;
  }
  return { ok: true, model, problems };
}

/** settings.json for the model: built-in settings, then those of extensions, then the language sections. */
export function serializeSettingsJson(model: UserSettingsModel): string {
  const out: Record<string, unknown> = { ...model.user, ...model.other };
  for (const language of Object.keys(model.languages).sort()) {
    if (Object.keys(model.languages[language]).length) out[`[${language}]`] = model.languages[language];
  }
  if (!Object.keys(out).length) return "{\n}\n";
  return JSON.stringify(out, null, 2) + "\n";
}

/** JSON of a value with the keys of its objects sorted (order does not matter for settings). */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    isPlainObject(inner)
      ? Object.fromEntries(
          Object.keys(inner)
            .sort()
            .map((key) => [key, inner[key]]),
        )
      : inner,
  );
}

export function sameSettingsModel(a: UserSettingsModel, b: UserSettingsModel): boolean {
  const clean = (model: UserSettingsModel) => ({
    user: model.user,
    other: model.other,
    languages: Object.fromEntries(Object.entries(model.languages).filter(([, values]) => Object.keys(values).length)),
  });
  return canonical(clean(a)) === canonical(clean(b));
}

/** `incoming` over `base`: its values win, the rest of `base` stays (language sections merge per language). */
export function mergeSettingsModels(base: UserSettingsModel, incoming: UserSettingsModel): UserSettingsModel {
  const languages: Record<string, Record<string, unknown>> = { ...base.languages };
  for (const [language, values] of Object.entries(incoming.languages)) languages[language] = { ...languages[language], ...values };
  return { user: { ...base.user, ...incoming.user }, languages, other: { ...base.other, ...incoming.other } };
}

/**
 * JSON schema of settings.json (completions, hovers and checks in the editor): the built-in
 * settings with their types, choices and ranges, the settings extensions contribute, and the
 * built-in ones again inside `"[language]"` sections.
 */
export function settingsJsonSchema(
  registry: SettingsRegistry,
  options: { describe?: (key: string) => string | undefined; extensionProperties?: Record<string, unknown> } = {},
): Record<string, unknown> {
  const builtIn: Record<string, Record<string, unknown>> = {};
  for (const [key, value] of Object.entries(registry.defaults)) {
    const entry = registry.schema.find((candidate) => candidate.key === key);
    const property: Record<string, unknown> = { type: Array.isArray(value) ? "array" : isPlainObject(value) ? "object" : typeof value, default: value };
    const description = options.describe?.(key);
    if (description) property.description = description;
    if (entry?.options) property.enum = [...entry.options];
    if (entry?.min !== undefined) property.minimum = entry.min;
    if (entry?.max !== undefined) property.maximum = entry.max;
    // VS Code's spelling (true / false) is read too (normalizeValue).
    if (key === "editor.guides.bracketPairs") {
      delete property.type;
      property.enum = [true, false, ...(entry?.options ?? [])];
    }
    builtIn[key] = property;
  }
  return {
    type: "object",
    properties: { ...options.extensionProperties, ...builtIn },
    patternProperties: { "^\\[.+\\]$": { type: "object", properties: builtIn } },
  };
}

/** JSON schema of keybindings.json: a list of `{ "key": ..., "command": ... }`. */
export function keybindingsJsonSchema(descriptions: { key: string; command: string }): Record<string, unknown> {
  return {
    type: "array",
    items: {
      type: "object",
      required: ["key", "command"],
      properties: { key: { type: "string", description: descriptions.key }, command: { type: "string", description: descriptions.command } },
    },
  };
}

/* ── keybindings.json ─────────────────────────────────────────────────────── */

/** Lumen's names of keys (see keyFromEvent) by VS Code's name in keybindings.json. */
const NAMED_KEYS: Record<string, string> = {
  escape: "Escape",
  esc: "Escape",
  enter: "Enter",
  tab: "Tab",
  space: "Space",
  backspace: "Backspace",
  delete: "Delete",
  insert: "Insert",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  uparrow: "Up",
  downarrow: "Down",
  leftarrow: "Left",
  rightarrow: "Right",
  numpad_add: "=",
  numpad_subtract: "-",
  oem_1: ";",
  oem_plus: "=",
  oem_comma: ",",
  oem_minus: "-",
  oem_period: ".",
  oem_2: "/",
  oem_3: "`",
  oem_4: "[",
  oem_5: "\\",
  oem_6: "]",
  oem_7: "'",
};

/** Key codes (`[KeyA]`, `[Slash]`) as VS Code writes keys that depend on the keyboard layout. */
const CODE_KEYS: Record<string, string> = {
  backquote: "`",
  minus: "-",
  equal: "=",
  bracketleft: "[",
  bracketright: "]",
  backslash: "\\",
  intlyen: "\\",
  semicolon: ";",
  quote: "'",
  comma: ",",
  period: ".",
  slash: "/",
  numpadadd: "=",
  numpadsubtract: "-",
  numpadenter: "Enter",
  arrowup: "Up",
  arrowdown: "Down",
  arrowleft: "Left",
  arrowright: "Right",
};

const PUNCTUATION = new Set(["`", "-", "=", "[", "]", "\\", ";", "'", ",", ".", "/"]);

function keyName(token: string): string | null {
  const code = /^\[(\w+)\]$/.exec(token)?.[1];
  if (code) {
    const letter = /^key([a-z])$/.exec(code);
    if (letter) return letter[1].toUpperCase();
    if (code === "numpad0") return "NumPad0";
    const digit = /^(?:digit|numpad)(\d)$/.exec(code);
    if (digit) return digit[1];
    return CODE_KEYS[code] ?? keyName(code);
  }
  if (/^[a-z]$/.test(token)) return token.toUpperCase();
  if (/^\d$/.test(token)) return token;
  // Numpad 0 is its own key (keyFromEvent); the other numpad digits are the digits.
  if (token === "numpad0") return "NumPad0";
  const numpad = /^numpad(\d)$/.exec(token);
  if (numpad) return numpad[1];
  const fn = /^f(\d{1,2})$/.exec(token);
  if (fn && Number(fn[1]) >= 1 && Number(fn[1]) <= 24) return `F${Number(fn[1])}`;
  if (PUNCTUATION.has(token)) return token;
  return NAMED_KEYS[token] ?? null;
}

/** One chord part (`ctrl+shift+p`) in Lumen's spelling (`Ctrl+Shift+P`); null when Lumen cannot bind it. */
function normalizeChord(chord: string): string | null {
  const tokens = chord.toLowerCase().split("+");
  let ctrl = false;
  let shift = false;
  let alt = false;
  let key: string | null = null;
  for (const token of tokens.map((part) => part.trim())) {
    if (token === "ctrl" || token === "cmd" || token === "meta" || token === "win") ctrl = true;
    else if (token === "shift") shift = true;
    else if (token === "alt" || token === "option") alt = true;
    else {
      if (key !== null) return null;
      key = keyName(token);
      if (key === null) return null;
    }
  }
  if (key === null) return null;
  return [ctrl && "Ctrl", shift && "Shift", alt && "Alt", key].filter(Boolean).join("+");
}

/** A VS Code key (`ctrl+k ctrl+s`, `cmd+shift+[KeyP]`) → Lumen's (`Ctrl+K Ctrl+S`); null when it cannot be bound in Lumen. */
export function normalizeKeybinding(key: string): string | null {
  const chords = key.trim().split(/\s+/).filter(Boolean);
  if (!chords.length || chords.length > 2) return null;
  const parts = chords.map(normalizeChord);
  return parts.every((part): part is string => part !== null) ? parts.join(" ") : null;
}

/** Lumen's key (`Ctrl+Shift+P`) the way keybindings.json spells it (`ctrl+shift+p`). */
export function keybindingForJson(key: string): string {
  return key.toLowerCase();
}

export type KeybindingProblem =
  /** An entry that is not `{ "key": "...", "command": "..." }`. */
  | { kind: "invalid-entry"; index: number }
  /** A key Lumen cannot bind (more than two chords, an unknown key name). */
  | { kind: "invalid-key"; key: string; command: string }
  /** Several keys for one command: Lumen binds one, the last. */
  | { kind: "several-keys"; command: string };

/**
 * keybindings.json → Lumen's overrides (command → key; "" removes the command's default key).
 * `-command` entries remove the default; a key for the same command wins over them (a rebinding).
 * `when` and `args` are not taken over: a command keeps the `when` of its default binding.
 */
export function parseKeybindingsJson(text: string): ParseResult<{ overrides: Record<string, string>; problems: KeybindingProblem[] }> {
  const parsed = parseText(text);
  if ("error" in parsed) return { ok: false, error: parsed.error };
  const root = parsed.value ?? [];
  if (!Array.isArray(root)) return { ok: false, error: "keybindings.json must hold a list ([ ... ])." };
  const bound: Record<string, string> = {};
  const removed = new Set<string>();
  const problems: KeybindingProblem[] = [];
  root.forEach((entry: unknown, index) => {
    if (!isPlainObject(entry) || typeof entry.command !== "string" || !entry.command.trim() || typeof entry.key !== "string") {
      problems.push({ kind: "invalid-entry", index });
      return;
    }
    const command = entry.command.trim();
    if (command.startsWith("-")) {
      removed.add(command.slice(1));
      return;
    }
    const key = normalizeKeybinding(entry.key);
    if (!key) {
      problems.push({ kind: "invalid-key", key: entry.key, command });
      return;
    }
    if (command in bound && bound[command] !== key && !problems.some((problem) => problem.kind === "several-keys" && problem.command === command)) {
      problems.push({ kind: "several-keys", command });
    }
    bound[command] = key;
  });
  const overrides: Record<string, string> = {};
  for (const command of removed) if (!(command in bound)) overrides[command] = "";
  Object.assign(overrides, bound);
  return { ok: true, overrides, problems };
}

/** keybindings.json for the overrides; a removed default is written with the key it had (`defaultKey`). */
export function serializeKeybindingsJson(overrides: Record<string, string>, defaultKey: (command: string) => string | undefined): string {
  const entries = Object.entries(overrides).map(([command, key]) =>
    key ? { key: keybindingForJson(key), command } : { key: keybindingForJson(defaultKey(command) ?? ""), command: `-${command}` },
  );
  if (!entries.length) return "[\n]\n";
  return "[\n" + entries.map((entry) => `  { "key": ${JSON.stringify(entry.key)}, "command": ${JSON.stringify(entry.command)} }`).join(",\n") + "\n]\n";
}

export function sameKeybindings(a: Record<string, string>, b: Record<string, string>): boolean {
  return canonical(a) === canonical(b);
}

/* ── import from VS Code ──────────────────────────────────────────────────── */

/** VS Code's own color themes → the Lumen theme of the same kind (others are themes of extensions: kept). */
const VSCODE_DARK_THEMES = new Set([
  "default dark modern",
  "default dark+",
  "dark+",
  "dark+ (default dark)",
  "dark modern",
  "visual studio dark",
  "dark (visual studio)",
  "default high contrast",
  "dark high contrast",
]);
const VSCODE_LIGHT_THEMES = new Set([
  "default light modern",
  "default light+",
  "light+",
  "light+ (default light)",
  "light modern",
  "visual studio light",
  "light (visual studio)",
  "default high contrast light",
  "light high contrast",
]);

/** VS Code terminal profile names → Lumen's profile ids ("" = the first available, VS Code's "PowerShell" prefers pwsh like it). */
const TERMINAL_PROFILES: Record<string, string> = {
  powershell: "",
  "windows powershell": "powershell",
  "command prompt": "cmd",
  "git bash": "gitbash",
  wsl: "wsl",
  bash: "bash",
  zsh: "zsh",
  fish: "fish",
  sh: "sh",
};

/** Settings both have whose VS Code values Lumen spells differently (choices Lumen does not have map to the closest one). */
const VALUE_MAPS: Record<string, (value: unknown) => unknown> = {
  "editor.cursorBlinking": (value) => (typeof value === "string" ? value !== "solid" : value),
  "editor.autoClosingBrackets": (value) => (typeof value === "string" ? value !== "never" : value),
  "editor.renderLineHighlight": (value) => (typeof value === "string" ? value !== "none" : value),
  "editor.wordWrap": (value) => (value === "wordWrapColumn" || value === "bounded" ? "on" : value),
  "editor.lineNumbers": (value) => (value === "relative" || value === "interval" ? "on" : value),
  "editor.renderWhitespace": (value) => (value === "selection" ? "none" : value === "boundary" || value === "trailing" ? "all" : value),
  "files.autoSave": (value) => (value === "onWindowChange" ? "onFocusChange" : value),
  "workbench.colorTheme": (value) => {
    if (typeof value !== "string") return value;
    if (VSCODE_DARK_THEMES.has(value.toLowerCase())) return "Lumen Dark";
    if (VSCODE_LIGHT_THEMES.has(value.toLowerCase())) return "Lumen Light";
    return value;
  },
  "workbench.iconTheme": (value) => (value === null || value === "vs-seti" || value === "vs-minimal" ? "" : value),
  "workbench.productIconTheme": (value) => (value === "Default" ? "" : value),
  "editor.guides.bracketPairs": bracketPairGuides,
};

/** Values VS Code also accepts in settings.json, in Lumen's spelling. */
function normalizeValue(key: string, value: unknown): unknown {
  return key === "editor.guides.bracketPairs" ? bracketPairGuides(value) : value;
}

/** VS Code's editor.guides.bracketPairs is true / false / "active"; Lumen stores the strings "true" / "false" / "active". */
function bracketPairGuides(value: unknown): unknown {
  return typeof value === "boolean" ? String(value) : value;
}

/** Built-in settings that are about Lumen itself, not taken from VS Code. */
const NOT_IMPORTED = new Set(["update.mode", "update.channel", "locale"]);

export type VsCodeSettingsImport = {
  /** What to import (only settings Lumen or an installed extension knows). */
  model: UserSettingsModel;
  /** How many values that is. */
  imported: number;
  /** Keys left out (`[python] editor.defaultFormatter` for one in a language section). */
  skipped: string[];
};

/**
 * A VS Code settings.json → Lumen user settings: built-in settings (with VS Code values mapped
 * to Lumen's), `[language]` sections of them, and the settings of extensions in `extensionKeys`.
 */
export function importVsCodeSettings(
  text: string,
  registry: SettingsRegistry,
  options: { platform: string; extensionKeys: ReadonlySet<string> },
): ParseResult<VsCodeSettingsImport> {
  const parsed = parseText(text);
  if ("error" in parsed) return { ok: false, error: parsed.error };
  const root = parsed.value ?? {};
  if (!isPlainObject(root)) return { ok: false, error: "settings.json must hold an object ({ ... })." };
  const model: UserSettingsModel = { user: {}, languages: {}, other: {} };
  const skipped: string[] = [];
  let imported = 0;
  const platformSuffix = options.platform === "win32" ? "windows" : options.platform === "darwin" ? "osx" : "linux";

  /** The Lumen value of a built-in setting, or undefined when it cannot be imported. */
  const builtIn = (key: string, value: unknown): unknown => {
    if (NOT_IMPORTED.has(key) || !Object.hasOwn(registry.defaults, key)) return undefined;
    const mapped = VALUE_MAPS[key] ? VALUE_MAPS[key](value) : value;
    return isValidBuiltInValue(registry, key, mapped) ? mapped : undefined;
  };

  for (const [key, value] of Object.entries(root)) {
    const languages = languageSectionIds(key);
    if (languages) {
      if (!isPlainObject(value)) {
        skipped.push(key);
        continue;
      }
      for (const [setting, settingValue] of Object.entries(value)) {
        const mapped = builtIn(setting, settingValue);
        if (mapped === undefined) {
          skipped.push(`${key} ${setting}`);
          continue;
        }
        for (const language of languages) model.languages[language] = { ...model.languages[language], [setting]: mapped };
        imported++;
      }
      continue;
    }
    // terminal.integrated.defaultProfile.windows → Lumen's one setting (this platform's).
    const profile = /^terminal\.integrated\.defaultProfile\.(windows|osx|linux)$/.exec(key);
    if (profile) {
      const id = typeof value === "string" ? TERMINAL_PROFILES[value.toLowerCase()] : undefined;
      if (profile[1] === platformSuffix && id !== undefined && Object.hasOwn(registry.defaults, "terminal.integrated.defaultProfile")) {
        model.user["terminal.integrated.defaultProfile"] = id;
        imported++;
      } else skipped.push(key);
      continue;
    }
    // VS Code moved the activity bar's visibility into its location.
    if (key === "workbench.activityBar.location" && Object.hasOwn(registry.defaults, "workbench.activityBar.visible")) {
      if (value === "hidden") {
        model.user["workbench.activityBar.visible"] = false;
        imported++;
      } else skipped.push(key);
      continue;
    }
    if (Object.hasOwn(registry.defaults, key)) {
      const mapped = builtIn(key, value);
      if (mapped === undefined) skipped.push(key);
      else {
        model.user[key] = mapped;
        imported++;
      }
      continue;
    }
    if (options.extensionKeys.has(key) && value !== null && value !== undefined) {
      model.other[key] = value;
      imported++;
      continue;
    }
    skipped.push(key);
  }
  return { ok: true, model, imported, skipped };
}

export type VsCodeKeybindingsImport = {
  /** Overrides to merge over Lumen's (command → key, "" removes a default). */
  overrides: Record<string, string>;
  imported: number;
  /** Commands Lumen does not have and keys it cannot bind. */
  skipped: string[];
};

/** A VS Code keybindings.json → overrides of the commands Lumen has (`isKnownCommand`). */
export function importVsCodeKeybindings(text: string, isKnownCommand: (command: string) => boolean): ParseResult<VsCodeKeybindingsImport> {
  const parsed = parseKeybindingsJson(text);
  if (!parsed.ok) return parsed;
  const overrides: Record<string, string> = {};
  const skipped: string[] = [];
  for (const [command, key] of Object.entries(parsed.overrides)) {
    if (isKnownCommand(command)) overrides[command] = key;
    else skipped.push(command);
  }
  for (const problem of parsed.problems) if (problem.kind === "invalid-key") skipped.push(`${problem.key} (${problem.command})`);
  return { ok: true, overrides, imported: Object.keys(overrides).length, skipped };
}

/** Setting keys extensions contribute (contributes.configuration of their manifests). */
export function contributedSettingKeys(manifests: readonly { contributes?: { configuration?: unknown } }[]): Set<string> {
  const keys = new Set<string>();
  for (const manifest of manifests) {
    for (const section of [manifest.contributes?.configuration ?? []].flat()) {
      if (isPlainObject(section) && isPlainObject(section.properties)) for (const key of Object.keys(section.properties)) keys.add(key);
    }
  }
  return keys;
}
