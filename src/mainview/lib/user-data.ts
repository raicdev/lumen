import { DEFAULT_KEYBINDINGS } from "./commands";
import { extensionService } from "./extensions";
import { t } from "./i18n";
import { KEYBINDINGS_CHANGED_EVENT, loadKeybindingOverrides, OVERRIDES_KEY, saveKeybindingOverrides } from "./keybindings";
import { DEFAULT_SETTINGS, getUserSettings, onSettingsChange, replaceUserSettings, SETTINGS_SCHEMA } from "./settings";
import {
  contributedSettingKeys,
  keybindingsJsonSchema,
  parseKeybindingsJson,
  parseSettingsJson,
  sameKeybindings,
  sameSettingsModel,
  serializeKeybindingsJson,
  serializeSettingsJson,
  settingsJsonSchema,
  type KeybindingProblem,
  type SettingsProblem,
  type SettingsRegistry,
  type UserSettingsModel,
} from "./settings-json";
import { api } from "./rpc";
import { notify } from "./toast";

/**
 * The user's settings.json and keybindings.json as editor documents
 * (`lumen-userdata:/User/settings.json`), like VS Code's Preferences: Open User Settings (JSON).
 *
 * The settings stay where the Settings editor keeps them (localStorage, shared by the windows):
 * reading a document writes them out as JSON, saving one parses it and replaces them. The text
 * last saved is kept too, so comments and the order survive for as long as nothing else changes
 * the settings. Changes from the Settings editor or another window reload a clean document.
 */

const SCHEME = "lumen-userdata:";
export const USER_SETTINGS_URI = `${SCHEME}/User/settings.json`;
export const USER_KEYBINDINGS_URI = `${SCHEME}/User/keybindings.json`;

/** The text of the documents as last saved (comments, order). */
const SETTINGS_TEXT_KEY = "lumen.settings.json";
const KEYBINDINGS_TEXT_KEY = "lumen.keybindings.json";

export const SETTINGS_REGISTRY: SettingsRegistry = { defaults: DEFAULT_SETTINGS, schema: SETTINGS_SCHEMA };

export function isUserDataUri(path: string | null | undefined): path is string {
  return !!path && path.startsWith(SCHEME);
}

function storedText(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storeText(key: string, text: string): void {
  try {
    localStorage.setItem(key, text);
  } catch {
    /* storage full or unavailable: the settings themselves are saved */
  }
}

/* ── settings.json ────────────────────────────────────────────────────────── */

/** Every user setting: built-in ones, `[language]` overrides and those of extensions. */
export function currentSettingsModel(): UserSettingsModel {
  const { user, languages } = getUserSettings();
  return { user, languages, other: extensionService.config().user };
}

/** Replace every user setting with `model` (what is not in it goes back to its default). */
export function applySettingsModel(model: UserSettingsModel): void {
  replaceUserSettings(model.user, model.languages);
  const current = extensionService.config().user;
  for (const key of Object.keys(current)) if (!(key in model.other)) extensionService.updateConfiguration(key, undefined);
  for (const [key, value] of Object.entries(model.other)) {
    if (JSON.stringify(current[key]) !== JSON.stringify(value)) extensionService.updateConfiguration(key, value);
  }
}

function settingsText(): string {
  const model = currentSettingsModel();
  const saved = storedText(SETTINGS_TEXT_KEY);
  if (saved !== null) {
    const parsed = parseSettingsJson(saved, SETTINGS_REGISTRY);
    if (parsed.ok && sameSettingsModel(parsed.model, model)) return saved;
  }
  return serializeSettingsJson(model);
}

function settingsProblemText(problem: SettingsProblem): string {
  switch (problem.kind) {
    case "invalid-value":
      return problem.language ? t("{0} in [{1}]: invalid value", problem.key, problem.language) : t("{0}: invalid value", problem.key);
    case "not-per-language":
      return t("{0} in [{1}]: cannot be set per language", problem.key, problem.language);
    case "invalid-section":
      return t("{0}: a language section must be an object", problem.key);
  }
}

function saveSettingsText(text: string): { success: boolean; error?: string } {
  const parsed = parseSettingsJson(text, SETTINGS_REGISTRY);
  if (!parsed.ok) return { success: false, error: t("settings.json was not saved: {0}", t(parsed.error)) };
  storeText(SETTINGS_TEXT_KEY, text);
  applySettingsModel(parsed.model);
  if (parsed.problems.length) {
    void notify(
      "warning",
      t("Some settings were not applied: {0}", parsed.problems.slice(0, 5).map(settingsProblemText).join("; ") + (parsed.problems.length > 5 ? " …" : "")),
    );
  }
  // Settings of extensions that are not installed (or misspelled): kept, like VS Code does.
  const known = contributedSettingKeys(extensionService.getSnapshot().extensions.map((extension) => extension.manifest));
  const unknown = Object.keys(parsed.model.other).filter((key) => !known.has(key));
  if (unknown.length) {
    void notify(
      "info",
      t(
        "Lumen and the enabled extensions do not know {0}. The values are kept for extensions that may use them.",
        unknown.slice(0, 5).join(", ") + (unknown.length > 5 ? " …" : ""),
      ),
    );
  }
  return { success: true };
}

/* ── keybindings.json ─────────────────────────────────────────────────────── */

function defaultKey(command: string): string | undefined {
  return DEFAULT_KEYBINDINGS.find((binding) => binding.command === command)?.key;
}

function keybindingsText(): string {
  const overrides = loadKeybindingOverrides();
  const saved = storedText(KEYBINDINGS_TEXT_KEY);
  if (saved !== null) {
    const parsed = parseKeybindingsJson(saved);
    if (parsed.ok && sameKeybindings(parsed.overrides, overrides)) return saved;
  }
  return serializeKeybindingsJson(overrides, defaultKey);
}

function keybindingProblemText(problem: KeybindingProblem): string {
  switch (problem.kind) {
    case "invalid-entry":
      return t("entry {0} needs a key and a command", problem.index + 1);
    case "invalid-key":
      return t("{0} ({1}): not a key Lumen can bind", problem.key, problem.command);
    case "several-keys":
      return t("{0}: Lumen binds one key per command, the last one is used", problem.command);
  }
}

function saveKeybindingsText(text: string): { success: boolean; error?: string } {
  const parsed = parseKeybindingsJson(text);
  if (!parsed.ok) return { success: false, error: t("keybindings.json was not saved: {0}", t(parsed.error)) };
  storeText(KEYBINDINGS_TEXT_KEY, text);
  saveKeybindingOverrides(parsed.overrides);
  if (parsed.problems.length) {
    void notify(
      "warning",
      t(
        "Some keyboard shortcuts were not applied: {0}",
        parsed.problems.slice(0, 5).map(keybindingProblemText).join("; ") + (parsed.problems.length > 5 ? " …" : ""),
      ),
    );
  }
  return { success: true };
}

/* ── the documents ────────────────────────────────────────────────────────── */

/** The text last handed out per document; a change of the settings reloads the documents whose text changed. */
const shown = new Map<string, string>();

function documentText(path: string): string | null {
  if (path === USER_SETTINGS_URI) return settingsText();
  if (path === USER_KEYBINDINGS_URI) return keybindingsText();
  return null;
}

/** Completions, hovers and checks for the documents: schemas of the settings Lumen and the enabled extensions have. */
function sendSchemas(): void {
  const describe = (key: string) => {
    const entry = SETTINGS_SCHEMA.find((candidate) => candidate.key === key);
    return entry ? t(entry.description) : undefined;
  };
  const extensionProperties = Object.fromEntries(extensionService.contributedSettings().map((setting) => [setting.key, setting.property]));
  void api()
    .request.jsonSetBuiltInSchemas({
      schemas: [
        {
          uri: "lumen-schema:/settings.json",
          folderUri: `${SCHEME}/User/`,
          fileMatch: ["settings.json"],
          schema: settingsJsonSchema(SETTINGS_REGISTRY, { describe, extensionProperties }),
        },
        {
          uri: "lumen-schema:/keybindings.json",
          folderUri: `${SCHEME}/User/`,
          fileMatch: ["keybindings.json"],
          schema: keybindingsJsonSchema({
            key: t("The key or chord, such as ctrl+shift+p or ctrl+k ctrl+s."),
            command: t("The command to run. -command removes the command's default key."),
          }),
        },
      ],
    })
    .catch(() => {});
}

/** readDocument for `lumen-userdata:` documents. */
export function readUserDataDocument(path: string): { content: string; language: string } | { error: string } {
  const content = documentText(path);
  if (content === null) return { error: t("Cannot open {0}: {1}", path, t("no such file")) };
  shown.set(path, content);
  listen();
  sendSchemas();
  return { content, language: "json" };
}

/** writeDocument for `lumen-userdata:` documents: invalid JSON fails (the editor stays dirty). */
export function writeUserDataDocument(path: string, content: string): { success: boolean; error?: string } {
  const text = content.replace(/\r\n/g, "\n");
  const result = path === USER_SETTINGS_URI ? saveSettingsText(text) : path === USER_KEYBINDINGS_URI ? saveKeybindingsText(text) : null;
  if (!result) return { success: false, error: t("Cannot save {0}: {1}", path, t("no such file")) };
  if (result.success) shown.set(path, text);
  return result;
}

let refreshTimer: ReturnType<typeof setTimeout> | null = null;

/** Reload the open documents whose text changed (the app reloads clean editors, keeps unsaved changes). */
function scheduleRefresh(): void {
  if (!shown.size || refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    const paths = [...shown].filter(([path, text]) => documentText(path) !== text).map(([path]) => path);
    if (paths.length) window.dispatchEvent(new CustomEvent("lumen:ext-virtual-changed", { detail: { paths, changes: [] } }));
  }, 50);
}

let listening = false;

/** Follow changes once a document was shown (not at load: lib/extensions and this module import each other through the features). */
function listen(): void {
  if (listening) return;
  listening = true;
  onSettingsChange(scheduleRefresh);
  let settingsVersion = extensionService.getSnapshot().settingsVersion;
  extensionService.subscribe(() => {
    const next = extensionService.getSnapshot().settingsVersion;
    if (next === settingsVersion) return;
    settingsVersion = next;
    scheduleRefresh();
  });
  window.addEventListener(KEYBINDINGS_CHANGED_EVENT, scheduleRefresh);
  window.addEventListener("storage", (event) => {
    if (event.storageArea !== localStorage) return;
    if (event.key === null || event.key === OVERRIDES_KEY || event.key === SETTINGS_TEXT_KEY || event.key === KEYBINDINGS_TEXT_KEY) scheduleRefresh();
  });
}
