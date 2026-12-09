import { globToRegExp, matchGlob } from "./glob.ts";

/**
 * files.exclude / search.exclude and files.associations, the way VS Code reads them.
 * Shared by the main process (search, Quick Open walk), the extension host and the view.
 */

/** Glob → true (excluded), false (not), or `{ when: "$(basename).ts" }`: excluded only next to such a sibling. */
export type GlobExcludes = Record<string, boolean | { when?: string } | null | undefined>;

/** Whether a workspace-relative path (`/`-separated) is excluded; `siblings`: lower-cased names in its folder, for `when` rules. */
export type ExcludeTest = (relativePath: string, siblings?: ReadonlySet<string>) => boolean;

type ExcludeRule = { regex: RegExp; when?: string };

const normalizePath = (path: string) =>
  path
    .replace(/\\/g, "/")
    .replace(/^\.?\/+/, "")
    .replace(/\/+$/, "");

/** `$(basename).ts` with the file's name without its extension: is that a sibling? */
function hasSibling(when: string, name: string, siblings: ReadonlySet<string>): boolean {
  const dot = name.lastIndexOf(".");
  const basename = dot > 0 ? name.slice(0, dot) : name;
  return siblings.has(when.replace(/\$\(basename\)/g, basename).toLowerCase());
}

/**
 * One test for any number of exclude maps (a pattern set to true in any of them excludes).
 * A folder that matches excludes everything below it; null when nothing is excluded.
 */
export function compileExcludes(...maps: (GlobExcludes | null | undefined)[]): ExcludeTest | null {
  const rules: ExcludeRule[] = [];
  for (const map of maps) {
    if (!map || typeof map !== "object") continue;
    for (const [pattern, value] of Object.entries(map)) {
      const glob = normalizePath(pattern);
      if (!glob) continue;
      if (value === true) rules.push({ regex: globToRegExp(glob) });
      else if (value && typeof value === "object" && typeof value.when === "string" && value.when) rules.push({ regex: globToRegExp(glob), when: value.when });
    }
  }
  if (!rules.length) return null;
  return (relativePath, siblings) => {
    const parts = normalizePath(relativePath).split("/").filter(Boolean);
    for (let i = 1; i <= parts.length; i++) {
      const path = parts.slice(0, i).join("/");
      for (const rule of rules) {
        if (!rule.regex.test(path)) continue;
        if (!rule.when) return true;
        // Sibling rules only apply to the path itself: the siblings of its folders are not known.
        if (i === parts.length && siblings && hasSibling(rule.when, parts[i - 1]!, siblings)) return true;
      }
    }
    return false;
  };
}

/** The patterns that exclude in any of the maps, as one map (search uses files.exclude and search.exclude). */
export function unionExcludes(...maps: (GlobExcludes | null | undefined)[]): GlobExcludes {
  const out: GlobExcludes = {};
  for (const map of maps) {
    if (!map || typeof map !== "object") continue;
    for (const [pattern, value] of Object.entries(map)) if (value && (value === true || typeof value === "object")) out[pattern] = value;
  }
  return out;
}

/** `path` relative to `root` (`/`-separated), or null when it is not below it. Case-insensitive, any separators. */
export function relativeToRoot(root: string, path: string): string | null {
  const base = root.replace(/\\/g, "/").replace(/\/+$/, "");
  const full = path.replace(/\\/g, "/");
  if (full.length <= base.length || full[base.length] !== "/" || full.slice(0, base.length).toLowerCase() !== base.toLowerCase()) return null;
  return full.slice(base.length + 1);
}

/** The entries of one folder that are not excluded (`root`: the workspace folder the patterns are relative to). */
export function filterExcluded<T extends { name: string; path: string }>(entries: T[], root: string, test: ExcludeTest | null): T[] {
  if (!test || !entries.length) return entries;
  const siblings = new Set(entries.map((entry) => entry.name.toLowerCase()));
  return entries.filter((entry) => {
    const relative = relativeToRoot(root, entry.path);
    return relative === null || !test(relative, siblings);
  });
}

/** Language ids of VS Code that Lumen knows under another id. */
const LANGUAGE_ALIASES: Record<string, string> = {
  shellscript: "shell",
  typescriptreact: "typescript",
  javascriptreact: "javascript",
  jsonc: "json",
};

/**
 * files.associations: the language the user associated with a file. A pattern with a `/` matches
 * the whole path, others the file name; an exact name wins, then longer patterns before shorter ones.
 */
export function associatedLanguage(filePath: string, associations: unknown): string | undefined {
  if (!associations || typeof associations !== "object") return undefined;
  const entries = Object.entries(associations as Record<string, unknown>)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string" && !!entry[1].trim() && !!entry[0].trim())
    .sort((a, b) => b[0].length - a[0].length);
  if (!entries.length) return undefined;
  const path = filePath.replace(/\\/g, "/");
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const language = (id: string) => LANGUAGE_ALIASES[id.trim()] ?? id.trim();
  for (const [pattern, id] of entries) if (pattern.toLowerCase() === name) return language(id);
  for (const [pattern, id] of entries) {
    const glob = pattern.replace(/\\/g, "/");
    if (glob.includes("/") ? matchGlob(glob, path) : globToRegExp(glob).test(name)) return language(id);
  }
  return undefined;
}
