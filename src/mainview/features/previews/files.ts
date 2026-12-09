import { api } from "../../lib/rpc";

/** Reading files' bytes for the preview editors (images, Markdown images), and "Open Anyway" for binary files. */

/** Bytes per request (the main process sends at most 4 MB at a time). */
const CHUNK = 4 * 1024 * 1024;

export type FileBytes = { blob: Blob; size: number; version: string };
export type FileBytesError = { error: string; size?: number; tooLarge?: boolean };

function decodeBase64(data: string): Uint8Array<ArrayBuffer> {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** A file's bytes as a Blob of `type`; files larger than `maxBytes` are not read (`tooLarge`). */
export async function readFileBytes(path: string, type: string, maxBytes: number, opened = false): Promise<FileBytes | FileBytesError> {
  // A file rewritten while it is read is read again (twice at most).
  for (let attempt = 0; attempt < 3; attempt++) {
    const first = await api().request.readFileChunk({ path, offset: 0, length: CHUNK, opened });
    if ("error" in first) return { error: first.error };
    if (first.size > maxBytes) return { error: "File too large", size: first.size, tooLarge: true };
    const parts: Uint8Array<ArrayBuffer>[] = [decodeBase64(first.data)];
    let offset = parts[0]!.length;
    let changed = false;
    while (offset < first.size) {
      const next = await api().request.readFileChunk({ path, offset, length: CHUNK, opened });
      if ("error" in next) return { error: next.error };
      if (next.version !== first.version) {
        changed = true;
        break;
      }
      const bytes = decodeBase64(next.data);
      if (!bytes.length) break;
      parts.push(bytes);
      offset += bytes.length;
    }
    if (!changed) return { blob: new Blob(parts, { type }), size: first.size, version: first.version };
  }
  return { error: "The file keeps changing" };
}

const pathKey = (path: string) => path.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();

/** Whether two paths name the same file (the watcher and the window may spell them differently). */
export function samePath(a: string, b: string): boolean {
  return navigator.platform.startsWith("Win") ? pathKey(a) === pathKey(b) : a === b;
}

/** Binary files the user chose to open in the text editor anyway (until the window reloads). */
const openAnyway = new Set<string>();

export function allowBinaryAsText(path: string): void {
  openAnyway.add(pathKey(path));
}

/** Read this file as text even though it looks binary ("Open Anyway")? */
export function isBinaryAllowedAsText(path: string): boolean {
  return openAnyway.has(pathKey(path));
}
