import type { ExtensionManifest } from "../../shared/extensions";
import type { VsCodeInstall } from "../../shared/types";
import { DEFAULT_KEYBINDINGS } from "../lib/commands";
import { showDialog } from "../lib/dialog";
import { extensionService } from "../lib/extensions";
import { t } from "../lib/i18n";
import { loadKeybindingOverrides, saveKeybindingOverrides } from "../lib/keybindings";
import { api as rpcApi } from "../lib/rpc";
import { contributedSettingKeys, importVsCodeKeybindings, importVsCodeSettings, mergeSettingsModels } from "../lib/settings-json";
import { showProgress, toast } from "../lib/toast";
import { applySettingsModel, currentSettingsModel, SETTINGS_REGISTRY, USER_KEYBINDINGS_URI, USER_SETTINGS_URI } from "../lib/user-data";
import type { ViewFeature, ViewFeatureApi } from "./types";

/**
 * Preferences: Open User Settings (JSON) / Open Keyboard Shortcuts (JSON) (lib/user-data.ts
 * provides the documents) and Preferences: Import Settings from VS Code, with a one-time offer
 * to import when VS Code is installed.
 */

let workbench: ViewFeatureApi | null = null;

/** The Settings editor's "Open Settings (JSON)" button. */
export function openUserSettingsJson(): void {
  void workbench?.openFile(USER_SETTINGS_URI, { focus: true });
}

/* ── the import ───────────────────────────────────────────────────────────── */

/** Whether the user decided about the offer to import ("done" / "never"), or when they said "Not Now" (`later:<time>`). */
const PROMPT_KEY = "lumen.vscodeImport";
/** "Not Now" asks again on a later start, not in every window opened the same day. */
const ASK_AGAIN_AFTER_MS = 20 * 60 * 60 * 1000;
const PROMPT_DELAY_MS = 4000;

function promptState(): string | null {
  try {
    return localStorage.getItem(PROMPT_KEY);
  } catch {
    return "never";
  }
}

function setPromptState(state: string): void {
  try {
    localStorage.setItem(PROMPT_KEY, state);
  } catch {
    /* ignore */
  }
}

function shouldPrompt(): boolean {
  const state = promptState();
  if (state === "done" || state === "never") return false;
  const later = state?.startsWith("later:") ? Number(state.slice("later:".length)) : NaN;
  return !(Date.now() - later < ASK_AGAIN_AFTER_MS);
}

async function findInstalls(): Promise<VsCodeInstall[]> {
  try {
    return (await rpcApi().request.vscodeInstalls({})).installs;
  } catch {
    return [];
  }
}

const listed = (items: string[], max = 15) => (items.length > max ? `${items.slice(0, max).join(", ")}, … (+${items.length - max})` : items.join(", "));

type ExtensionOutcome = { installed: { id: string; manifest: ExtensionManifest }[]; notFound: string[]; failed: string[]; alreadyInstalled: number };

/** Lets the user pick VS Code's extensions that Lumen does not have and installs them from Open VSX. */
async function importExtensions(api: ViewFeatureApi, install: VsCodeInstall): Promise<ExtensionOutcome | null> {
  const outcome: ExtensionOutcome = { installed: [], notFound: [], failed: [], alreadyInstalled: 0 };
  const { extensions: current } = await rpcApi()
    .request.extensionsList({})
    .catch(() => ({ extensions: [] }));
  const have = new Set<string>();
  for (const extension of current) {
    have.add(extension.id.toLowerCase());
    if (extension.source?.type === "openvsx") have.add(`${extension.source.namespace}.${extension.source.name}`.toLowerCase());
  }
  const missing = install.extensions.filter((extension) => !have.has(extension.id.toLowerCase()));
  outcome.alreadyInstalled = install.extensions.length - missing.length;
  if (!missing.length) return outcome;
  const picked = await api.showQuickPick(
    missing.map((extension) => ({ label: extension.displayName ?? extension.id, description: `${extension.id} ${extension.version}`.trim(), picked: true })),
    {
      title: t("Import Extensions from {0}", install.product),
      placeholder: t("Choose the extensions to install from Open VSX"),
      canPickMany: true,
      matchOnDescription: true,
    },
  );
  if (picked === null) return null;
  const chosen = picked.map((index) => missing[index]).filter(Boolean);
  const progress = -Date.now();
  try {
    for (const [index, extension] of chosen.entries()) {
      showProgress(progress, {
        title: t("Installing extensions"),
        message: `${extension.displayName ?? extension.id} (${index + 1}/${chosen.length})`,
        percent: Math.round((index / chosen.length) * 100),
      });
      const dot = extension.id.indexOf(".");
      const result = await rpcApi()
        .request.extensionsInstallMarketplace({ namespace: extension.id.slice(0, dot), name: extension.id.slice(dot + 1) })
        .catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error), extension: undefined }));
      if (result.extension) outcome.installed.push({ id: extension.id, manifest: result.extension.manifest });
      else if (/\b404\b|not found/i.test(result.error ?? "")) outcome.notFound.push(extension.id);
      else outcome.failed.push(`${extension.id} (${result.error ?? t("unknown error")})`);
    }
  } finally {
    showProgress(progress, { done: true });
  }
  return outcome;
}

/**
 * Preferences: Import Settings from VS Code. Asks first; settings and keyboard shortcuts are
 * merged over Lumen's, extensions are picked and installed from Open VSX. True when it ran.
 */
async function importFromVsCode(api: ViewFeatureApi, found?: VsCodeInstall[]): Promise<boolean> {
  const installs = found ?? (await findInstalls());
  if (!installs.length) {
    toast(t("No VS Code settings or extensions were found on this computer."), "info");
    return false;
  }
  let install = installs[0];
  if (installs.length > 1) {
    const picked = await api.showQuickPick(
      installs.map((candidate) => ({ label: candidate.product, description: candidate.userDir })),
      { placeholder: t("Import from which VS Code?") },
    );
    if (!picked?.length) return false;
    install = installs[picked[0]];
  }

  const current = currentSettingsModel();
  const hasSettings = !!(Object.keys(current.user).length || Object.keys(current.languages).length || Object.keys(current.other).length);
  const hasKeybindings = Object.keys(loadKeybindingOverrides()).length > 0;
  const what = [
    install.settings !== null ? t("Settings (settings.json)") : null,
    install.keybindings !== null ? t("Keyboard shortcuts (keybindings.json)") : null,
    install.extensions.length ? t("{0} extensions: you choose which to install from Open VSX next", install.extensions.length) : null,
  ].filter((line): line is string => !!line);
  const merge =
    (install.settings !== null && hasSettings) || (install.keybindings !== null && hasKeybindings)
      ? t(
          "Lumen already has settings of yours. They are kept and the values from VS Code are merged over them: where both set the same setting or shortcut, VS Code's wins.",
        )
      : null;
  const choice = await showDialog({
    title: t("Import from {0}", install.product),
    message: t("Import from {0}?", install.userDir),
    detail: [...what.map((line) => `• ${line}`), merge, t("Only what Lumen supports is imported; the rest is listed at the end.")].filter(Boolean).join("\n"),
    buttons: [
      { label: t("Import"), role: "primary", value: "import" },
      { label: t("Cancel"), role: "default", value: "cancel" },
    ],
  });
  if (choice !== "import") return false;

  const summary: string[] = [];
  const skippedDetail: string[] = [];

  // Extensions first: the settings and commands they contribute can then be imported too.
  let extensions: ExtensionOutcome | null = null;
  if (install.extensions.length) {
    extensions = await importExtensions(api, install);
    if (extensions) {
      summary.push(t("Extensions: {0} installed, {1} already installed", extensions.installed.length, extensions.alreadyInstalled));
      if (extensions.notFound.length) skippedDetail.push(t("Not on Open VSX: {0}", listed(extensions.notFound)));
      if (extensions.failed.length) skippedDetail.push(t("Could not be installed: {0}", listed(extensions.failed)));
    }
  }
  // Read from disk, not the extension host: an import started while the host is still loading would see no extensions.
  const { extensions: installedNow } = await rpcApi()
    .request.extensionsList({})
    .catch(() => ({ extensions: [] as { manifest: ExtensionManifest }[] }));
  const newManifests = [...installedNow.map((extension) => extension.manifest), ...(extensions?.installed.map((extension) => extension.manifest) ?? [])];

  if (install.settings !== null) {
    const { platform } = await rpcApi()
      .request.getAppInfo({})
      .catch(() => ({ platform: "win32" }));
    const extensionKeys = contributedSettingKeys([...extensionService.getSnapshot().extensions.map((extension) => extension.manifest), ...newManifests]);
    const result = importVsCodeSettings(install.settings, SETTINGS_REGISTRY, { platform, extensionKeys });
    if (!result.ok) summary.push(t("Settings: settings.json could not be read ({0})", t(result.error)));
    else {
      if (result.imported) applySettingsModel(mergeSettingsModels(currentSettingsModel(), result.model));
      summary.push(t("Settings: {0} imported, {1} skipped", result.imported, result.skipped.length));
      if (result.skipped.length) skippedDetail.push(t("Settings not imported: {0}", listed(result.skipped)));
    }
  }

  if (install.keybindings !== null) {
    const contributedCommands = new Set(
      newManifests.flatMap((manifest) => [manifest.contributes?.commands ?? []].flat().map((command) => (command as { command?: string }).command ?? "")),
    );
    const isKnown = (command: string) =>
      api.hasCommand(command) || contributedCommands.has(command) || DEFAULT_KEYBINDINGS.some((binding) => binding.command === command);
    const result = importVsCodeKeybindings(install.keybindings, isKnown);
    if (!result.ok) summary.push(t("Keyboard shortcuts: keybindings.json could not be read ({0})", t(result.error)));
    else {
      if (result.imported) saveKeybindingOverrides({ ...loadKeybindingOverrides(), ...result.overrides });
      summary.push(t("Keyboard shortcuts: {0} imported, {1} skipped", result.imported, result.skipped.length));
      if (result.skipped.length) skippedDetail.push(t("Keyboard shortcuts not imported: {0}", listed(result.skipped)));
    }
  }

  setPromptState("done");
  await showDialog({
    title: t("Import from {0}", install.product),
    message: summary.length ? summary.join("\n") : t("There was nothing to import."),
    detail: skippedDetail.join("\n\n") || undefined,
    buttons: [{ label: t("OK"), role: "primary", value: "ok" }],
    kind: "info",
  });
  return true;
}

/** The one-time offer: only when VS Code is installed and the user has not decided yet. */
function offerImport(api: ViewFeatureApi): void {
  if (!shouldPrompt()) return;
  setTimeout(() => {
    void (async () => {
      // Another window may have asked meanwhile.
      if (!shouldPrompt()) return;
      const installs = await findInstalls();
      if (!installs.length || !shouldPrompt()) return;
      // Until answered, windows opened now do not ask as well.
      setPromptState(`later:${Date.now()}`);
      const choice = await api.showMessage("info", t("Import your settings, keyboard shortcuts and extensions from {0}?", installs[0].product), [
        t("Import"),
        t("Not Now"),
        t("Don't Ask Again"),
      ]);
      if (choice === 0) await importFromVsCode(api, installs);
      else if (choice === 2) setPromptState("never");
    })();
  }, PROMPT_DELAY_MS);
}

export const userDataView: ViewFeature = {
  area: "userData",
  init(api) {
    workbench = api;
    offerImport(api);
  },
  commands: [
    {
      id: "workbench.action.openSettingsJson",
      title: "Open User Settings (JSON)",
      category: "Preferences",
      run: (api) => api.openFile(USER_SETTINGS_URI, { focus: true }),
    },
    {
      id: "workbench.action.openGlobalKeybindingsFile",
      title: "Open Keyboard Shortcuts (JSON)",
      category: "Preferences",
      run: (api) => api.openFile(USER_KEYBINDINGS_URI, { focus: true }),
    },
    {
      id: "workbench.action.importVSCodeSettings",
      title: "Import Settings from VS Code",
      category: "Preferences",
      run: (api) => importFromVsCode(api),
    },
  ],
};
