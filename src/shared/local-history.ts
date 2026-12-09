/**
 * Local History (VS Code's `workbench.localHistory`): a copy of a file each
 * time it is saved in Lumen, kept under <user data>/History. Shared between
 * the store in the main process (src/main/local-history.ts) and the window
 * (src/mainview/lib/local-history.ts).
 */

/** Where an entry came from (VS Code's save source ids); any other string is a name the user gave ("Create Entry"). */
export const LOCAL_HISTORY_SOURCE = {
  saved: "default.source",
  restored: "restore.source",
  renamed: "renamed.source",
  moved: "moved.source",
} as const;

export type LocalHistoryEntry = {
  /** Name of the content file in the resource's history folder (`AbCd.ts`). */
  id: string;
  source: string;
  /** A label the user gave the entry (Rename). */
  sourceDescription?: string;
  /** Milliseconds since the epoch. */
  timestamp: number;
};

/** The `workbench.localHistory.*` limits that apply when an entry is added. */
export type LocalHistoryLimits = {
  /** workbench.localHistory.maxFileEntries */
  maxEntries: number;
  /** workbench.localHistory.maxFileSize, in KB: larger files are not recorded. */
  maxFileSize: number;
  /** workbench.localHistory.mergeWindow, in seconds: an entry of the same source added within it replaces the last one. */
  mergeWindow: number;
};

/** A file that has local history (Find Entry to Restore). */
export type LocalHistoryFile = { path: string; entries: number; timestamp: number };

/** Window -> main: one `localHistory` request. */
export type LocalHistoryRequest =
  | { op: "add"; path: string; source?: string; sourceDescription?: string; limits: LocalHistoryLimits }
  | { op: "list"; path: string }
  | { op: "read"; path: string; id: string; encoding?: string }
  /** Write the entry back to the file; with `limits`, then record a "File Restored" entry. */
  | { op: "restore"; path: string; id: string; limits?: LocalHistoryLimits }
  | { op: "rename"; path: string; id: string; description: string }
  | { op: "delete"; path: string; id: string }
  | { op: "deleteAll" }
  | { op: "files" };

export type LocalHistoryResponse = {
  ok: boolean;
  error?: string;
  /** add: the new entry (null: nothing recorded — too large, unchanged, …). */
  entry?: LocalHistoryEntry | null;
  /** list: oldest first. */
  entries?: LocalHistoryEntry[];
  /** read: the entry's text. */
  content?: string;
  files?: LocalHistoryFile[];
};
