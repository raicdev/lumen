import type { LocalHistoryEntry } from "../../shared/local-history";
import type { TimelineItemWire } from "../../shared/timeline";
import type { ContextMenuItem } from "../lib/context-menu";
import { showDialog } from "../lib/dialog";
import { relativeTime } from "../lib/git-blame";
import { t } from "../lib/i18n";
import {
  canHaveLocalHistory,
  entryLabel,
  historyUri,
  localHistoryEnabled,
  localHistoryLimits,
  localHistoryRequest,
  notifyLocalHistoryChange,
  onLocalHistoryChange,
} from "../lib/local-history";
import { basename, dirname } from "../lib/paths";
import { toast } from "../lib/toast";
import { refreshTimelineSource, registerTimelineSource } from "./timeline";
import type { ViewFeature, ViewFeatureApi } from "./types";

/**
 * Local History in the window: the "Local History" source of the Timeline
 * (entries interleaved with Git History by time), the actions on an entry
 * (Compare with File / Previous, Show Contents, Restore Contents, Rename,
 * Delete) and the Local History commands. Entries are recorded after saves
 * (lib/local-history.ts) and kept by the main process.
 */

const SOURCE = "local-history";

let featureApi: ViewFeatureApi | null = null;
/** The entries last listed per file (lower-cased path), oldest first: what the Timeline's items stand for. */
const listed = new Map<string, LocalHistoryEntry[]>();

const keyOf = (path: string) => path.toLowerCase();
const handleOf = (path: string, id: string) => `${SOURCE}\u0000${path}\u0000${id}`;
const idOf = (item: TimelineItemWire) => item.handle.slice(item.handle.lastIndexOf("\u0000") + 1);

async function entriesOf(path: string): Promise<LocalHistoryEntry[]> {
  const response = await localHistoryRequest({ op: "list", path });
  const entries = response.ok ? (response.entries ?? []) : [];
  listed.set(keyOf(path), entries);
  return entries;
}

function itemOf(path: string, entry: LocalHistoryEntry): TimelineItemWire {
  const label = entryLabel(entry);
  return {
    handle: handleOf(path, entry.id),
    source: SOURCE,
    label,
    tooltip: `${label}\n${new Date(entry.timestamp).toLocaleString()}`,
    timestamp: entry.timestamp,
    icon: { codicon: "circle-outline" },
    contextValue: "local-history:entry",
    hasCommand: true,
  };
}

/** "a.ts (File Saved • 5 minutes ago)": one side of a diff title. */
const sideTitle = (path: string, entry: LocalHistoryEntry) => t("{0} ({1} • {2})", basename(path), entryLabel(entry), relativeTime(entry.timestamp));

async function compareWithFile(api: ViewFeatureApi, path: string, entry: LocalHistoryEntry): Promise<void> {
  await api.openDiff(historyUri(path, entry.id), path, { title: `${sideTitle(path, entry)} ↔ ${basename(path)}`, preview: true });
}

function previousOf(path: string, entry: LocalHistoryEntry): LocalHistoryEntry | undefined {
  const entries = listed.get(keyOf(path)) ?? [];
  const at = entries.findIndex((candidate) => candidate.id === entry.id);
  return at > 0 ? entries[at - 1] : undefined;
}

async function compareWithPrevious(api: ViewFeatureApi, path: string, entry: LocalHistoryEntry): Promise<void> {
  const previous = previousOf(path, entry);
  if (!previous) return;
  await api.openDiff(historyUri(path, previous.id), historyUri(path, entry.id), {
    title: `${sideTitle(path, previous)} ↔ ${sideTitle(path, entry)}`,
    preview: true,
  });
}

/** Ask, then put the entry's contents back into the file (unsaved changes are discarded) and record "File Restored". */
async function restore(api: ViewFeatureApi, path: string, entry: LocalHistoryEntry): Promise<void> {
  const choice = await showDialog({
    title: t("Restore Contents"),
    message: t("Do you want to restore the contents of '{0}'?", basename(path)),
    detail: t("Restoring will discard any unsaved changes."),
    buttons: [
      { label: t("Restore Contents"), role: "primary", value: "restore" },
      { label: t("Cancel"), role: "default", value: "cancel" },
    ],
    kind: "warning",
  });
  if (choice !== "restore") return;
  // Drop unsaved changes first: the restored file is then simply reloaded, without a "changed on disk" question.
  await api.revertFile(path);
  const response = await localHistoryRequest({ op: "restore", path, id: entry.id, limits: localHistoryEnabled() ? localHistoryLimits() : undefined });
  if (!response.ok) {
    toast(t("Unable to restore '{0}': {1}", basename(path), response.error ?? t("The local history entry no longer exists.")), "error");
    return;
  }
  await api.revertFile(path);
  await api.openFile(path, { focus: true });
  notifyLocalHistoryChange(path);
}

async function rename(api: ViewFeatureApi, path: string, entry: LocalHistoryEntry): Promise<void> {
  const name = await api.showInputBox({
    title: t("Rename"),
    prompt: t("Enter the new name of the local history entry"),
    value: entryLabel(entry),
  });
  if (name === null) return;
  const response = await localHistoryRequest({ op: "rename", path, id: entry.id, description: name });
  if (response.ok) notifyLocalHistoryChange(path);
}

async function remove(path: string, entry: LocalHistoryEntry): Promise<void> {
  const choice = await showDialog({
    title: t("Delete"),
    message: t("Do you want to delete the local history entry of '{0}' from {1}?", basename(path), new Date(entry.timestamp).toLocaleString()),
    detail: t("This action is irreversible!"),
    buttons: [
      { label: t("Delete"), role: "danger", value: "delete" },
      { label: t("Cancel"), role: "default", value: "cancel" },
    ],
  });
  if (choice !== "delete") return;
  const response = await localHistoryRequest({ op: "delete", path, id: entry.id });
  if (response.ok) notifyLocalHistoryChange(path);
}

function entryOf(item: TimelineItemWire, path: string): LocalHistoryEntry | undefined {
  const id = idOf(item);
  return listed.get(keyOf(path))?.find((entry) => entry.id === id);
}

function entryMenu(api: ViewFeatureApi, path: string, entry: LocalHistoryEntry): ContextMenuItem[] {
  const run = (action: () => Promise<void>) => () => void action().catch((error: unknown) => console.error("[local-history]", error));
  return [
    { type: "item", label: t("Compare with File"), action: "compareWithFile", run: run(() => compareWithFile(api, path, entry)) },
    {
      type: "item",
      label: t("Compare with Previous"),
      action: "compareWithPrevious",
      disabled: !previousOf(path, entry),
      run: run(() => compareWithPrevious(api, path, entry)),
    },
    { type: "item", label: t("Show Contents"), action: "open", run: run(async () => void (await api.openFile(historyUri(path, entry.id), { preview: true }))) },
    { type: "separator" },
    { type: "item", label: t("Restore Contents"), action: "restore", run: run(() => restore(api, path, entry)) },
    { type: "separator" },
    { type: "item", label: t("Rename"), action: "rename", run: run(() => rename(api, path, entry)) },
    { type: "item", label: t("Delete"), action: "delete", danger: true, run: run(() => remove(path, entry)) },
  ];
}

/* ── commands ───────────────────────────────────────────────────────────── */

/** Local History: Create Entry — the active file as it is on disk, under a name the user gives. */
async function createEntry(api: ViewFeatureApi): Promise<void> {
  const path = api.activeFile();
  if (!canHaveLocalHistory(path)) {
    toast(t("Local history is only available for saved files."), "info");
    return;
  }
  const name = await api.showInputBox({
    title: t("Create Local History Entry"),
    prompt: t("Enter the new name of the local history entry for '{0}'", basename(path)),
  });
  if (name === null) return;
  const response = await localHistoryRequest({ op: "add", path, source: name.trim() || undefined, limits: localHistoryLimits() });
  if (!response.ok) toast(t("Unable to create a local history entry for '{0}': {1}", basename(path), response.error ?? ""), "error");
  else if (!response.entry) toast(t("No entry was added: '{0}' is unchanged since its last entry, or larger than the size limit.", basename(path)), "info");
  else notifyLocalHistoryChange(path);
}

/** Local History: Find Entry to Restore — a file with history, then one of its entries. */
async function restoreViaPicker(api: ViewFeatureApi): Promise<void> {
  const response = await localHistoryRequest({ op: "files" });
  const files = response.files ?? [];
  if (!files.length) {
    toast(t("There is no local history yet."), "info");
    return;
  }
  const active = api.activeFile();
  // The active file first, like VS Code.
  const ordered = active
    ? [...files.filter((file) => keyOf(file.path) === keyOf(active)), ...files.filter((file) => keyOf(file.path) !== keyOf(active))]
    : files;
  const fileIndex = await api.showQuickPick(
    ordered.map((file) => ({ label: basename(file.path), description: dirname(file.path), detail: relativeTime(file.timestamp) })),
    { title: t("Find Entry to Restore"), placeholder: t("Select the file to show local history for"), matchOnDescription: true },
  );
  const file = fileIndex?.length ? ordered[fileIndex[0]!] : undefined;
  if (!file) return;
  const entries = [...(await entriesOf(file.path))].reverse();
  if (!entries.length) return;
  const entryIndex = await api.showQuickPick(
    entries.map((entry) => ({ label: entryLabel(entry), description: `${relativeTime(entry.timestamp)} · ${new Date(entry.timestamp).toLocaleString()}` })),
    { title: basename(file.path), placeholder: t("Select the local history entry to restore") },
  );
  const entry = entryIndex?.length ? entries[entryIndex[0]!] : undefined;
  if (entry) await restore(api, file.path, entry);
}

/** Local History: Delete All. */
async function deleteAll(): Promise<void> {
  const choice = await showDialog({
    title: t("Delete All"),
    message: t("Do you want to delete all entries of all files in local history?"),
    detail: t("This action is irreversible!"),
    buttons: [
      { label: t("Delete All"), role: "danger", value: "delete" },
      { label: t("Cancel"), role: "default", value: "cancel" },
    ],
  });
  if (choice !== "delete") return;
  const response = await localHistoryRequest({ op: "deleteAll" });
  if (!response.ok) toast(t("Unable to delete the local history: {0}", response.error ?? ""), "error");
  listed.clear();
  notifyLocalHistoryChange(null);
}

export const localHistoryView: ViewFeature = {
  area: "localHistory",

  init: (api) => {
    featureApi = api;
    registerTimelineSource({
      id: SOURCE,
      label: t("Local History"),
      available: (path) => localHistoryEnabled() && canHaveLocalHistory(path),
      provide: async (path) => (await entriesOf(path)).map((entry) => itemOf(path, entry)),
      open: (item, path) => {
        const entry = entryOf(item, path);
        if (entry && featureApi) void compareWithFile(featureApi, path, entry);
      },
      menu: (item, path) => {
        const entry = entryOf(item, path);
        return entry && featureApi ? entryMenu(featureApi, path, entry) : [];
      },
    });
    onLocalHistoryChange((path) => refreshTimelineSource(SOURCE, path));
    // Turning the setting on or off shows or hides the source.
    let enabled = localHistoryEnabled();
    api.onSettingsChange(() => {
      if (enabled === localHistoryEnabled()) return;
      enabled = localHistoryEnabled();
      notifyLocalHistoryChange(null);
    });
  },

  commands: [
    { id: "workbench.action.localHistory.create", title: "Create Entry", category: "Local History", run: (api) => createEntry(api) },
    { id: "workbench.action.localHistory.restoreViaPicker", title: "Find Entry to Restore", category: "Local History", run: (api) => restoreViaPicker(api) },
    { id: "workbench.action.localHistory.deleteAll", title: "Delete All", category: "Local History", run: () => deleteAll() },
  ],
};
