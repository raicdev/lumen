/**
 * Pure helpers of the built-in preview editors (image preview, binary file
 * placeholder, Markdown preview): which files they handle, zoom steps, sizes
 * for people, and how links and images in a Markdown file resolve.
 */

/* ── files ──────────────────────────────────────────────────────────────── */

/** Image types the window's WebView decodes, by extension. */
const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".apng": "image/apng",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".jfif": "image/jpeg",
  ".pjpeg": "image/jpeg",
  ".pjp": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
};

const MARKDOWN_EXTENSIONS = new Set([".md", ".markdown", ".mdown", ".mkd", ".mkdn", ".mdwn", ".markdn", ".mdtxt", ".mdtext", ".workbook"]);

/** The lower-case extension of a path (`.png`), or "" (dot files have none). */
export function extensionOf(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
}

export function isImagePath(path: string): boolean {
  return !path.startsWith("untitled:") && extensionOf(path) in IMAGE_TYPES;
}

/** The MIME type of an image file, or undefined when it is not one. */
export function imageMimeType(path: string): string | undefined {
  return IMAGE_TYPES[extensionOf(path)];
}

export function isMarkdownPath(path: string): boolean {
  return MARKDOWN_EXTENSIONS.has(extensionOf(path));
}

/** "1.2 MB" (binary units, as VS Code's image preview shows them). */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 100 ? Math.round(value) : Number(value.toFixed(value >= 10 ? 1 : 2))} ${units[unit]}`;
}

/* ── image zoom ─────────────────────────────────────────────────────────── */

/** The zoom levels of the image preview (VS Code's). */
export const ZOOM_LEVELS = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.5, 2, 3, 5, 7, 10, 15, 20] as const;

/** Above this scale images are drawn with hard pixel edges. */
export const PIXELATION_THRESHOLD = 3;

/** The next zoom level in or out from `scale` (which need not be a level: "fit" scales are anything). */
export function zoomStep(scale: number, direction: 1 | -1): number {
  if (direction > 0) return ZOOM_LEVELS.find((level) => level > scale + 1e-6) ?? ZOOM_LEVELS[ZOOM_LEVELS.length - 1]!;
  return [...ZOOM_LEVELS].reverse().find((level) => level < scale - 1e-6) ?? ZOOM_LEVELS[0];
}

/** The scale that fits an image into a box without enlarging it. */
export function fitScale(width: number, height: number, boxWidth: number, boxHeight: number): number {
  if (width <= 0 || height <= 0 || boxWidth <= 0 || boxHeight <= 0) return 1;
  return Math.min(1, boxWidth / width, boxHeight / height);
}

/* ── Markdown links and images ──────────────────────────────────────────── */

const SCHEME = /^([a-z][a-z0-9+.-]*):/i;
const DRIVE = /^[a-z]:[\\/]/i;

/** `path#fragment?query` → its parts (the query is dropped: local files have none). */
function splitTarget(target: string): { path: string; fragment: string } {
  const hash = target.indexOf("#");
  const beforeHash = hash >= 0 ? target.slice(0, hash) : target;
  const fragment = hash >= 0 ? target.slice(hash + 1) : "";
  const query = beforeHash.indexOf("?");
  return { path: query >= 0 ? beforeHash.slice(0, query) : beforeHash, fragment };
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Collapse `.` and `..` segments; keeps the root (`C:`, `/`, `\\server`) and the separator of `like`. */
function normalizePath(path: string, separator: string): string {
  const unc = /^[\\/]{2}/.test(path);
  const absolutePosix = !unc && path.startsWith("/") && !DRIVE.test(path.slice(1));
  const parts = path.split(/[\\/]+/);
  const out: string[] = [];
  for (const [index, part] of parts.entries()) {
    if (part === "" && index === 0) continue;
    if (part === "" || part === ".") continue;
    if (part === "..") {
      // Never climb above the root (a drive letter stays).
      if (out.length > 1 || (out.length === 1 && !/^[a-z]:$/i.test(out[0]!))) out.pop();
      continue;
    }
    out.push(part);
  }
  const joined = out.join(separator);
  if (/^[a-z]:$/i.test(joined)) return joined + separator;
  if (unc) return separator + separator + joined;
  return absolutePosix ? separator + joined : joined;
}

/** The folder of a path, with the path's own separator. */
function folderOf(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index > 0 ? path.slice(0, index) : path.slice(0, index + 1);
}

/**
 * UNC paths (`\\server\share`, `//server/share`) and Win32 device / NT paths
 * (`\\?\`, `\\.\`, `\??\`). A preview never reads or opens them: Windows would
 * connect to the server (SMB, WebDAV) and send the user's NTLM credentials,
 * and an unreachable host blocks the read for half a minute.
 */
export function isUncOrDevicePath(path: string): boolean {
  return /^[\\/]{2}/.test(path) || /^[\\/]\?\?[\\/]/.test(path);
}

/** `C:\…` or `/…`, not on a share. */
const isLocalAbsolute = (path: string) => (/^[a-z]:([\\/]|$)/i.test(path) || path.startsWith("/")) && !isUncOrDevicePath(path);

/** Paths compare case-insensitively with either separator on Windows (drive letters or backslashes). */
function pathKey(path: string): string {
  return /^[a-z]:/i.test(path) || path.includes("\\") ? path.replace(/\//g, "\\").toLowerCase() : path;
}

/** Whether `path` is `root` or inside it (both absolute). */
export function isPathInside(path: string, root: string): boolean {
  if (!root || !path) return false;
  const separator = root.includes("\\") || /^[a-z]:/i.test(root) ? "\\" : "/";
  const base = pathKey(normalizePath(root, separator));
  const target = pathKey(normalizePath(path, separator));
  return target === base || target.startsWith(base.endsWith(separator) ? base : base + separator);
}

/**
 * The local file a link or image of a Markdown file names: relative to the
 * file's folder, `/…` relative to the workspace folder (when there is one),
 * absolute paths and `file:` URLs as they are. Null for other URL schemes,
 * `file:` URLs of another host, and UNC or device paths.
 */
export function resolveLocalPath(target: string, documentPath: string, workspaceRoot?: string | null): string | null {
  // The document's separator (an untitled document has none: the workspace's).
  const separator = (/[\\/]/.test(documentPath) ? documentPath : (workspaceRoot ?? "")).includes("\\") ? "\\" : "/";
  let reference = target.trim();
  if (!reference) return null;
  let resolved: string;
  if (/^file:/i.test(reference)) {
    let url: URL;
    try {
      url = new URL(reference);
    } catch {
      return null;
    }
    // `file://server/share/x.png` is a file on another machine.
    if (url.hostname && url.hostname.toLowerCase() !== "localhost") return null;
    let pathname = decode(url.pathname);
    if (isUncOrDevicePath(pathname)) return null;
    if (/^\/[a-z]:/i.test(pathname)) pathname = pathname.slice(1);
    resolved = normalizePath(pathname, separator);
  } else {
    if (SCHEME.test(reference) && !DRIVE.test(reference)) return null;
    reference = decode(reference);
    if (isUncOrDevicePath(reference)) return null;
    if (DRIVE.test(reference)) resolved = normalizePath(reference, separator);
    else if (reference.startsWith("/") || reference.startsWith("\\")) {
      if (workspaceRoot) resolved = normalizePath(`${workspaceRoot}${separator}${reference.slice(1)}`, separator);
      else {
        // No folder: an absolute POSIX path, or the root of the document's drive.
        const drive = /^[a-z]:/i.exec(documentPath)?.[0];
        resolved = normalizePath(drive ? `${drive}${reference}` : reference, separator);
      }
    } else resolved = normalizePath(`${folderOf(documentPath)}${separator}${reference}`, separator);
  }
  // A document on a share (or a workspace there) resolves to UNC paths as well.
  return isUncOrDevicePath(resolved) ? null : resolved;
}

export type LinkTarget =
  /** A heading (or named anchor) of the same document. */
  | { kind: "anchor"; id: string }
  /** Opened by the system (browser, mail client). */
  | { kind: "external"; url: string }
  /** A local file, opened in Lumen. */
  | { kind: "file"; path: string; fragment: string }
  /** Nothing to open (`javascript:`, unknown schemes). */
  | { kind: "none" };

/** What a link in a Markdown preview opens. */
export function classifyLink(href: string, documentPath: string, workspaceRoot?: string | null): LinkTarget {
  const target = href.trim();
  if (!target) return { kind: "none" };
  if (target.startsWith("#")) return { kind: "anchor", id: decode(target.slice(1)) };
  if (/^(https?:\/\/|mailto:)/i.test(target)) return { kind: "external", url: target };
  // Before `?` cuts it short: `\??\UNC\server\share`.
  if (isUncOrDevicePath(decode(target))) return { kind: "none" };
  const { path, fragment } = splitTarget(target);
  if (!path && fragment) return { kind: "anchor", id: decode(fragment) };
  const local = resolveLocalPath(path, documentPath, workspaceRoot);
  return local ? { kind: "file", path: local, fragment: decode(fragment) } : { kind: "none" };
}

export type ImageSource =
  /** Loaded as it is (https, data:image). */
  | { kind: "url"; url: string }
  /** A local file, read through the main process. */
  | { kind: "file"; path: string }
  | { kind: "none" };

/**
 * Where an image of a Markdown preview comes from (plain http is not loaded,
 * like VS Code's strict preview security). Local images only from the
 * workspace folder or the document's own folder tree (VS Code's
 * localResourceRoots): `../../..` out of them, other drives, shares, nothing.
 */
export function classifyImage(src: string, documentPath: string, workspaceRoot?: string | null): ImageSource {
  const target = src.trim();
  if (!target) return { kind: "none" };
  if (/^https:\/\//i.test(target)) return { kind: "url", url: target };
  if (/^data:image\/[a-z0-9.+-]+(;[a-z0-9=.+-]+)*;base64,/i.test(target)) return { kind: "url", url: target };
  if (isUncOrDevicePath(decode(target))) return { kind: "none" };
  const local = resolveLocalPath(splitTarget(target).path, documentPath, workspaceRoot);
  if (!local) return { kind: "none" };
  const roots = [workspaceRoot, folderOf(documentPath)].filter((root): root is string => !!root && isLocalAbsolute(root));
  return roots.some((root) => isPathInside(local, root)) ? { kind: "file", path: local } : { kind: "none" };
}

/** GitHub's heading anchors: lower case, punctuation dropped, spaces to dashes (letters of every script kept). */
export function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
    .replace(/ /g, "-");
}

/* ── Markdown source lines ──────────────────────────────────────────────── */

/** Front matter (`---` YAML block at the very top): hidden in the preview, as VS Code does by default. */
export function splitFrontMatter(source: string): { body: string; lines: number } {
  const match = /^---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(source);
  if (!match) return { body: source, lines: 0 };
  return { body: source.slice(match[0].length), lines: match[0].split("\n").length - (match[0].endsWith("\n") ? 1 : 0) };
}

/** The 0-based first line of each block, given the blocks' raw source in order (they cover the whole text). */
export function blockStartLines(raws: readonly string[], firstLine = 0): number[] {
  const lines: number[] = [];
  let line = firstLine;
  for (const raw of raws) {
    lines.push(line);
    for (let index = raw.indexOf("\n"); index >= 0; index = raw.indexOf("\n", index + 1)) line++;
  }
  return lines;
}

/**
 * Where to scroll a preview so that source line `line` is at the top: the
 * block that holds it and how far into it (0–1), interpolated to the next block.
 */
export function scrollAnchor(blockLines: readonly number[], line: number): { index: number; fraction: number } | null {
  if (!blockLines.length) return null;
  let index = 0;
  for (let i = 0; i < blockLines.length; i++) {
    if (blockLines[i]! <= line) index = i;
    else break;
  }
  const start = blockLines[index]!;
  const next = blockLines[index + 1];
  if (line < start) return { index: 0, fraction: 0 };
  const fraction = next !== undefined && next > start ? Math.min(1, (line - start) / (next - start)) : 0;
  return { index, fraction };
}
