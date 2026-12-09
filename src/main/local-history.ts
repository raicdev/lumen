import { createHash, randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  LOCAL_HISTORY_SOURCE,
  type LocalHistoryEntry,
  type LocalHistoryFile,
  type LocalHistoryLimits,
  type LocalHistoryRequest,
  type LocalHistoryResponse,
} from "../shared/local-history.ts";
import { decodeBytes, normalizeEncoding } from "./exthost/features/workspace-misc/encoding.ts";
import { detectEncoding } from "./fs.ts";

/**
 * Local History (VS Code's `workbench.localHistory`): a copy of a file each
 * time Lumen saves it, so earlier contents can be compared and restored.
 * The layout follows VS Code's: <user data>/History/<hash of the file>/ holds
 * `entries.json` ({ version, resource, entries: [{ id, source, timestamp }] },
 * oldest first) and one content file per entry, named by its id.
 *
 * Nothing here may break a save: the window records an entry after the file
 * was written, and every caller swallows (and logs) failures. Operations on
 * one file's history run one after another, so quick saves do not lose
 * entries to a read-modify-write race.
 */

const INDEX = "entries.json";
const INDEX_VERSION = 1;

type Index = { version: number; resource: string; entries: LocalHistoryEntry[] };

/** The file the store keys a path by: absolute, and case-insensitive on Windows drives. */
function keyOf(path: string): string {
  const absolute = isAbsolute(path) ? resolve(path) : path;
  return /^[a-z]:[\\/]/i.test(absolute) ? absolute.toLowerCase() : absolute;
}

const resourceOf = (path: string) => pathToFileURL(resolve(path)).href;

function pathOfResource(resource: string): string | null {
  try {
    return fileURLToPath(resource);
  } catch {
    return null;
  }
}

const isEntry = (value: unknown): value is LocalHistoryEntry => {
  const entry = value as Partial<LocalHistoryEntry> | null;
  return (
    !!entry &&
    typeof entry.id === "string" &&
    /^[^\\/:]+$/.test(entry.id) &&
    entry.id !== INDEX &&
    typeof entry.source === "string" &&
    typeof entry.timestamp === "number" &&
    Number.isFinite(entry.timestamp) &&
    (entry.sourceDescription === undefined || typeof entry.sourceDescription === "string")
  );
};

const errorCode = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code;

/** The queue key of renames (not a history folder). */
const MOVE_QUEUE = "<move>";

export class LocalHistoryStore {
  readonly dir: string;
  readonly #now: () => number;
  readonly #queues = new Map<string, Promise<unknown>>();

  constructor(userData: string, options: { now?: () => number } = {}) {
    this.dir = join(userData, "History");
    this.#now = options.now ?? Date.now;
  }

  /** The history folder of a file. */
  folderOf(path: string): string {
    return join(this.dir, createHash("sha1").update(keyOf(path)).digest("hex").slice(0, 16));
  }

  /** Run `task` after the other operations on the same folder. */
  #exclusive<T>(folder: string, task: () => Promise<T>): Promise<T> {
    const previous = this.#queues.get(folder) ?? Promise.resolve();
    const run = previous.then(task, task);
    const settled = run.catch(() => undefined);
    this.#queues.set(folder, settled);
    void settled.then(() => {
      if (this.#queues.get(folder) === settled) this.#queues.delete(folder);
    });
    return run;
  }

  /**
   * The index of a history folder. A missing or unreadable entries.json is
   * rebuilt from the content files (their modification times as timestamps),
   * so a corrupt index never loses the copies. Null when the folder belongs
   * to another file (a hash collision) or nothing could be read.
   */
  async #readIndex(folder: string, path: string | null): Promise<Index | null> {
    const resource = path ? resourceOf(path) : null;
    let raw: string | null = null;
    try {
      raw = await readFile(join(folder, INDEX), "utf8");
    } catch (error) {
      if (errorCode(error) !== "ENOENT") console.warn("[local-history] cannot read", join(folder, INDEX), error);
    }
    if (raw !== null) {
      try {
        const parsed = JSON.parse(raw) as Partial<Index> | null;
        if (parsed && typeof parsed === "object" && Array.isArray(parsed.entries) && typeof parsed.resource === "string") {
          const stored = pathOfResource(parsed.resource);
          if (path && (!stored || keyOf(stored) !== keyOf(path))) return null;
          const entries = parsed.entries.filter(isEntry).sort((a, b) => a.timestamp - b.timestamp);
          return { version: INDEX_VERSION, resource: parsed.resource, entries };
        }
      } catch {
        /* corrupt: rebuilt below */
      }
      console.warn(`[local-history] ${join(folder, INDEX)} is corrupt; rebuilding it from the stored copies`);
    }
    if (!resource) return null;
    return { version: INDEX_VERSION, resource, entries: await this.#recover(folder) };
  }

  /** Entries for the content files of a folder whose index is gone. */
  async #recover(folder: string): Promise<LocalHistoryEntry[]> {
    let names: string[];
    try {
      names = await readdir(folder);
    } catch {
      return [];
    }
    const entries: LocalHistoryEntry[] = [];
    for (const name of names) {
      if (name === INDEX || name.endsWith(".tmp")) continue;
      try {
        const info = await stat(join(folder, name));
        if (info.isFile()) entries.push({ id: name, source: LOCAL_HISTORY_SOURCE.saved, timestamp: Math.round(info.mtimeMs) });
      } catch {
        /* vanished */
      }
    }
    return entries.sort((a, b) => a.timestamp - b.timestamp);
  }

  async #writeIndex(folder: string, index: Index): Promise<void> {
    if (!index.entries.length) {
      await rm(folder, { recursive: true, force: true });
      return;
    }
    await mkdir(folder, { recursive: true });
    // Never a half-written index: write beside it, then replace.
    const file = join(folder, INDEX);
    await writeFile(`${file}.tmp`, JSON.stringify({ version: INDEX_VERSION, resource: index.resource, entries: index.entries }));
    await rename(`${file}.tmp`, file);
  }

  /** A content file name not used in the folder: 4 random characters and the file's extension, like VS Code. */
  #newId(path: string, entries: LocalHistoryEntry[]): string {
    const ext = extname(path);
    for (;;) {
      const id = `${randomBytes(3).toString("base64url").slice(0, 4)}${ext}`;
      if (id !== INDEX && !/^[-_]/.test(id) && !entries.some((entry) => entry.id.toLowerCase() === id.toLowerCase())) return id;
    }
  }

  /**
   * Record the file as it is on disk now. Null (nothing recorded) when the file
   * is too large or not a file, or a save left it the same as the last saved entry.
   * An entry of the same source within the merge window replaces the last one;
   * the oldest entries go once there are more than `maxEntries`.
   */
  async add(path: string, options: { source?: string; sourceDescription?: string; limits: LocalHistoryLimits }): Promise<LocalHistoryEntry | null> {
    const source = options.source || LOCAL_HISTORY_SOURCE.saved;
    const { limits } = options;
    const folder = this.folderOf(path);
    // Read inside the queue, so two quick saves are recorded in the order they happened.
    return await this.#exclusive(folder, async () => {
      const info = await stat(path);
      if (!info.isFile() || info.size > Math.max(0, limits.maxFileSize) * 1024) return null;
      const bytes = await readFile(path);
      const index = await this.#readIndex(folder, path);
      if (!index) return null;
      const now = this.#now();
      const last = index.entries.at(-1);
      if (last && last.source === source && !last.sourceDescription && !options.sourceDescription) {
        if (source === LOCAL_HISTORY_SOURCE.saved) {
          const previous = await readFile(join(folder, last.id)).catch(() => null);
          if (previous?.equals(bytes)) return null;
        }
        if (now - last.timestamp >= 0 && now - last.timestamp < Math.max(0, limits.mergeWindow) * 1000) {
          index.entries.pop();
          await rm(join(folder, last.id), { force: true });
        }
      }
      const entry: LocalHistoryEntry = { id: this.#newId(path, index.entries), source, timestamp: now };
      if (options.sourceDescription) entry.sourceDescription = options.sourceDescription;
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, entry.id), bytes);
      index.entries.push(entry);
      const keep = Math.max(1, Math.floor(limits.maxEntries) || 1);
      for (const old of index.entries.splice(0, Math.max(0, index.entries.length - keep))) await rm(join(folder, old.id), { force: true });
      await this.#writeIndex(folder, index);
      return entry;
    });
  }

  /** The entries of a file, oldest first. */
  async list(path: string): Promise<LocalHistoryEntry[]> {
    const folder = this.folderOf(path);
    return await this.#exclusive(folder, async () => (await this.#readIndex(folder, path))?.entries ?? []);
  }

  /** The bytes of an entry; null when there is no such entry. */
  async read(path: string, id: string): Promise<Buffer | null> {
    const folder = this.folderOf(path);
    return await this.#exclusive(folder, async () => {
      const index = await this.#readIndex(folder, path);
      if (!index?.entries.some((entry) => entry.id === id)) return null;
      try {
        return await readFile(join(folder, id));
      } catch {
        return null;
      }
    });
  }

  /** Write an entry back to its file (creating it again if it was deleted); with `limits`, then record a "File Restored" entry. */
  async restore(path: string, id: string, limits?: LocalHistoryLimits): Promise<boolean> {
    const bytes = await this.read(path, id);
    if (!bytes) return false;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
    if (limits) {
      try {
        await this.add(path, { source: LOCAL_HISTORY_SOURCE.restored, limits });
      } catch (error) {
        console.warn("[local-history] cannot record the restore of", path, error);
      }
    }
    return true;
  }

  /** Give an entry a label of its own (an empty one brings back the source's). */
  async rename(path: string, id: string, description: string): Promise<boolean> {
    const folder = this.folderOf(path);
    return await this.#exclusive(folder, async () => {
      const index = await this.#readIndex(folder, path);
      const entry = index?.entries.find((candidate) => candidate.id === id);
      if (!index || !entry) return false;
      if (description.trim()) entry.sourceDescription = description.trim();
      else delete entry.sourceDescription;
      await this.#writeIndex(folder, index);
      return true;
    });
  }

  async delete(path: string, id: string): Promise<boolean> {
    const folder = this.folderOf(path);
    return await this.#exclusive(folder, async () => {
      const index = await this.#readIndex(folder, path);
      const at = index?.entries.findIndex((entry) => entry.id === id) ?? -1;
      if (!index || at < 0) return false;
      index.entries.splice(at, 1);
      await rm(join(folder, id), { force: true });
      await this.#writeIndex(folder, index);
      return true;
    });
  }

  /** Forget the history of every file. */
  async deleteAll(): Promise<void> {
    await rm(this.dir, { recursive: true, force: true });
  }

  /** The files that have entries, most recently recorded first. */
  async files(): Promise<LocalHistoryFile[]> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return [];
    }
    const files: LocalHistoryFile[] = [];
    for (const name of names) {
      const index = await this.#readIndex(join(this.dir, name), null);
      const path = index && pathOfResource(index.resource);
      const last = index?.entries.at(-1);
      if (path && last) files.push({ path, entries: index.entries.length, timestamp: last.timestamp });
    }
    return files.sort((a, b) => b.timestamp - a.timestamp);
  }

  /**
   * A file or folder was renamed or moved: its files' histories follow them
   * (merged into what the new paths already had).
   */
  async move(oldPath: string, newPath: string): Promise<void> {
    // One move at a time (a → b then b → c must see b's history), and each folder is
    // held while it is copied, so an entry being recorded is not deleted with it.
    await this.#exclusive(MOVE_QUEUE, async () => await this.#move(oldPath, newPath));
  }

  async #move(oldPath: string, newPath: string): Promise<void> {
    const from = keyOf(oldPath);
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return;
    }
    for (const name of names) {
      const folder = join(this.dir, name);
      await this.#exclusive(folder, async () => await this.#moveFolder(folder, from, oldPath, newPath));
    }
  }

  async #moveFolder(folder: string, from: string, oldPath: string, newPath: string): Promise<void> {
    const index = await this.#readIndex(folder, null);
    const path = index && pathOfResource(index.resource);
    if (!index || !path) return;
    const key = keyOf(path);
    if (key !== from && !key.startsWith(from.endsWith(sep) ? from : from + sep)) return;
    const target = join(newPath, path.slice(resolve(oldPath).length));
    const targetFolder = this.folderOf(target);
    if (targetFolder === folder) return;
    await this.#exclusive(targetFolder, async () => {
      const existing = await this.#readIndex(targetFolder, target);
      if (!existing) return;
      await mkdir(targetFolder, { recursive: true });
      for (const entry of index.entries) {
        const id = existing.entries.some((other) => other.id.toLowerCase() === entry.id.toLowerCase()) ? this.#newId(target, existing.entries) : entry.id;
        try {
          await writeFile(join(targetFolder, id), await readFile(join(folder, entry.id)));
        } catch {
          continue;
        }
        existing.entries.push({ ...entry, id });
      }
      existing.entries.sort((a, b) => a.timestamp - b.timestamp);
      await this.#writeIndex(targetFolder, existing);
      await rm(folder, { recursive: true, force: true });
    });
  }
}

/** The main process side of the window's `localHistory` request. Failures are logged and answered, never thrown. */
export async function handleLocalHistoryRequest(store: LocalHistoryStore, request: LocalHistoryRequest): Promise<LocalHistoryResponse> {
  try {
    switch (request.op) {
      case "add":
        return { ok: true, entry: await store.add(request.path, request) };
      case "list":
        return { ok: true, entries: await store.list(request.path) };
      case "read": {
        const bytes = await store.read(request.path, request.id);
        if (!bytes) return { ok: false, error: "The local history entry no longer exists." };
        return { ok: true, content: decodeBytes(bytes, normalizeEncoding(request.encoding) ?? detectEncoding(bytes)) };
      }
      case "restore":
        return { ok: await store.restore(request.path, request.id, request.limits) };
      case "rename":
        return { ok: await store.rename(request.path, request.id, request.description) };
      case "delete":
        return { ok: await store.delete(request.path, request.id) };
      case "deleteAll":
        await store.deleteAll();
        return { ok: true };
      case "files":
        return { ok: true, files: await store.files() };
    }
    return { ok: false, error: "Unknown local history request" };
  } catch (error) {
    // A file that is gone or unreadable is no reason to log: there is just nothing to record.
    if (!(request.op === "add" && errorCode(error) === "ENOENT")) console.warn(`[local-history] ${request.op} failed:`, error);
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
