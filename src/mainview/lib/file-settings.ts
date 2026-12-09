import { associatedLanguage, unionExcludes, type GlobExcludes } from "../../shared/file-settings";
import { getSettings } from "./settings";

/** files.exclude and search.exclude together: what search and Quick Open leave out. */
export function searchExcludeSettings(): GlobExcludes {
  const settings = getSettings();
  return unionExcludes(settings["files.exclude"], settings["search.exclude"]);
}

/** The language of a file: the one files.associations gives it, else `detected`. */
export function fileLanguage(path: string, detected: string): string {
  return associatedLanguage(path, getSettings()["files.associations"]) ?? detected;
}

/** A read file's result with the language files.associations gives it (errors pass through). */
export function withFileLanguage<T extends object>(path: string, result: T): T {
  if (!("language" in result) || typeof result.language !== "string") return result;
  return { ...result, language: fileLanguage(path, result.language) };
}
