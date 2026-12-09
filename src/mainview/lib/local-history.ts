import { matchGlob } from "../../shared/glob";
import {
  LOCAL_HISTORY_SOURCE,
  type LocalHistoryEntry,
  type LocalHistoryLimits,
  type LocalHistoryRequest,
  type LocalHistoryResponse,
} from "../../shared/local-history";
import { isUntitled, isVirtualDocument } from "./editor";
import { t } from "./i18n";
import { api } from "./rpc";
import { getSettings } from "./settings";

/**
 * Window side of Local History (`workbench.localHistory.*`): records an entry
 * after Lumen saved a file, reads entries for the diff editor
 * (`lumen-history:<id>:<path>` documents) and tells the Timeline when a
 * file's history changed. The store is in the main process
 * (src/main/local-history.ts); the UI in features/local-history.tsx.
 */

const PREFIX = "lumen-history:";

/** A read-only document with the contents of an entry. */
export function historyUri(path: string, id: string): string {
  return `${PREFIX}${id}:${path}`;
}

export function parseHistoryUri(uri: string): { id: string; path: string } | null {
  if (!uri.startsWith(PREFIX)) return null;
  const rest = uri.slice(PREFIX.length);
  // Ids never contain a colon; the path may (`D:\repo\a.ts`).
  const colon = rest.indexOf(":");
  return colon > 0 ? { id: rest.slice(0, colon), path: rest.slice(colon + 1) } : null;
}

export async function localHistoryRequest(request: LocalHistoryRequest): Promise<LocalHistoryResponse> {
  try {
    return await api().request.localHistory(request);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** The limits of the settings, for the store. */
export function localHistoryLimits(): LocalHistoryLimits {
  const settings = getSettings();
  return {
    maxEntries: settings["workbench.localHistory.maxFileEntries"],
    maxFileSize: settings["workbench.localHistory.maxFileSize"],
    mergeWindow: settings["workbench.localHistory.mergeWindow"],
  };
}

export const localHistoryEnabled = (): boolean => getSettings()["workbench.localHistory.enabled"];

/** The patterns of `workbench.localHistory.exclude`: a glob map, also a list or comma / line separated text. */
export function excludePatterns(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string" && !!item.trim()).map((item) => item.trim());
  if (value && typeof value === "object")
    return Object.entries(value)
      .filter(([, on]) => on === true)
      .map(([glob]) => glob);
  return typeof value === "string"
    ? value
        .split(/[,\n]/)
        .map((item) => item.trim())
        .filter(Boolean)
    : [];
}

/** Files local history can keep: saved local files, not untitled editors, extension file systems or history documents. */
export function canHaveLocalHistory(path: string | null | undefined): path is string {
  if (!path || isUntitled(path) || path.startsWith(PREFIX)) return false;
  return !isVirtualDocument(path);
}

/** Should a save of `path` be recorded (enabled, a local file, not excluded)? */
export function shouldRecord(path: string): boolean {
  if (!localHistoryEnabled() || !canHaveLocalHistory(path)) return false;
  return !excludePatterns(getSettings()["workbench.localHistory.exclude"]).some((glob) => matchGlob(glob, path));
}

/* ── changes ─────────────────────────────────────────────────────────────── */

const listeners = new Set<(path: string | null) => void>();

/** A file's history changed (`null`: possibly every file's). */
export function onLocalHistoryChange(listener: (path: string | null) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyLocalHistoryChange(path: string | null): void {
  for (const listener of listeners) {
    try {
      listener(path);
    } catch (error) {
      console.error("[local-history] listener failed", error);
    }
  }
}

/**
 * Lumen saved `path`: record an entry in the background. Never awaited by the
 * save and never fails it; the store reads the file as it is on disk now.
 */
export function recordLocalHistory(path: string, source: string = LOCAL_HISTORY_SOURCE.saved): void {
  try {
    if (!shouldRecord(path)) return;
  } catch {
    return;
  }
  void localHistoryRequest({ op: "add", path, source, limits: localHistoryLimits() }).then((response) => {
    if (response.ok && response.entry) notifyLocalHistoryChange(path);
  });
}

/* ── entries ─────────────────────────────────────────────────────────────── */

/** The label of an entry: the name the user gave it, else what made it ("File Saved"). */
export function entryLabel(entry: LocalHistoryEntry): string {
  if (entry.sourceDescription) return entry.sourceDescription;
  switch (entry.source) {
    case LOCAL_HISTORY_SOURCE.saved:
      return t("File Saved");
    case LOCAL_HISTORY_SOURCE.restored:
      return t("File Restored");
    case LOCAL_HISTORY_SOURCE.renamed:
      return t("File Renamed");
    case LOCAL_HISTORY_SOURCE.moved:
      return t("File Moved");
    default:
      return entry.source || t("File Saved");
  }
}

/** A `lumen-history:` document for the diff editor (read-only), or null for other paths. */
export async function readLocalHistoryDocument(
  uri: string,
  detectLanguage: (path: string) => Promise<string>,
): Promise<{ content: string; language: string; readOnly: true } | { error: string } | null> {
  const parsed = parseHistoryUri(uri);
  if (!parsed) return null;
  const [response, language] = await Promise.all([
    localHistoryRequest({ op: "read", path: parsed.path, id: parsed.id }),
    detectLanguage(parsed.path).catch(() => "plaintext"),
  ]);
  if (!response.ok || response.content === undefined) return { error: response.error ?? t("The local history entry no longer exists.") };
  return { content: response.content, language, readOnly: true };
}
