import { existsSync } from "fs";
import { readdir, readFile } from "fs/promises";
import { homedir } from "os";
import { posix, win32 } from "path";
import type { VsCodeInstall } from "../shared/types.ts";

/**
 * Finds the user folders of VS Code (and Insiders / VSCodium) for Preferences: Import Settings
 * from VS Code: settings.json, keybindings.json and the installed extensions. The window turns
 * them into Lumen settings (src/mainview/lib/settings-json.ts).
 */

export type VsCodeLocation = { product: string; userDir: string; extensionsDir: string };

const PRODUCTS = [
  { product: "Visual Studio Code", dataFolder: "Code", extensionsFolder: ".vscode" },
  { product: "Visual Studio Code - Insiders", dataFolder: "Code - Insiders", extensionsFolder: ".vscode-insiders" },
  { product: "VSCodium", dataFolder: "VSCodium", extensionsFolder: ".vscode-oss" },
];

/**
 * Where each product keeps its User folder and extensions:
 * `%APPDATA%\Code\User`, `~/Library/Application Support/Code/User`, `~/.config/Code/User`,
 * extensions in `~/.vscode/extensions`.
 */
export function vscodeLocations(platform: string, env: Record<string, string | undefined>, home: string): VsCodeLocation[] {
  const path = platform === "win32" ? win32 : posix;
  const appData =
    platform === "win32"
      ? (env.APPDATA ?? path.join(home, "AppData", "Roaming"))
      : platform === "darwin"
        ? path.join(home, "Library", "Application Support")
        : (env.XDG_CONFIG_HOME ?? path.join(home, ".config"));
  return PRODUCTS.map(({ product, dataFolder, extensionsFolder }) => ({
    product,
    userDir: path.join(appData, dataFolder, "User"),
    extensionsDir: path.join(home, extensionsFolder, "extensions"),
  }));
}

export type VsCodeExtensionRef = { id: string; version: string; folder?: string };

/** `ms-python.python-2024.2.1-win32-x64` → id and version; null for other folders (`.obsolete`, …). */
export function parseExtensionFolderName(name: string): VsCodeExtensionRef | null {
  const match = /^([\w-]+\.[\w.-]+?)-(\d+\.\d+\.\d+(?:[-+][\w.-]*)?)$/.exec(name);
  if (!match) return null;
  return { id: match[1], version: match[2].replace(/-(?:win32|linux|darwin|alpine|web)-[\w]+$/, ""), folder: name };
}

/** The list VS Code keeps of its extensions (`extensions/extensions.json`). */
export function parseExtensionsJson(text: string): VsCodeExtensionRef[] {
  let entries: unknown;
  try {
    entries = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(entries)) return [];
  const out: VsCodeExtensionRef[] = [];
  for (const entry of entries as { identifier?: { id?: unknown }; version?: unknown; relativeLocation?: unknown }[]) {
    const id = entry?.identifier?.id;
    if (typeof id !== "string" || !/^[\w-]+\.[\w.-]+$/.test(id)) continue;
    out.push({
      id,
      version: typeof entry.version === "string" ? entry.version : "",
      folder: typeof entry.relativeLocation === "string" ? entry.relativeLocation : undefined,
    });
  }
  return out;
}

function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  const pb = b.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/** One entry per extension (case-insensitive id), the newest version; folders VS Code marked obsolete are left out. */
export function dedupeExtensions(list: VsCodeExtensionRef[], obsolete: ReadonlySet<string> = new Set()): VsCodeExtensionRef[] {
  const byId = new Map<string, VsCodeExtensionRef>();
  for (const extension of list) {
    if (extension.folder && obsolete.has(extension.folder)) continue;
    const key = extension.id.toLowerCase();
    const previous = byId.get(key);
    if (!previous || compareVersions(extension.version, previous.version) > 0) byId.set(key, extension);
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

async function readText(path: string): Promise<string | null> {
  try {
    // Windows editors may save settings.json with a byte order mark, which JSON.parse rejects.
    return (await readFile(path, "utf8")).replace(/^\uFEFF/, "");
  } catch {
    return null;
  }
}

/** The extension's display name from its package.json (`%displayName%` through package.nls.json). */
async function displayNameOf(folder: string): Promise<string | undefined> {
  const manifest = await readText(`${folder}/package.json`);
  if (!manifest) return undefined;
  try {
    const { displayName } = JSON.parse(manifest) as { displayName?: unknown };
    if (typeof displayName !== "string") return undefined;
    const placeholder = /^%(.+)%$/.exec(displayName);
    if (!placeholder) return displayName;
    const nls = JSON.parse((await readText(`${folder}/package.nls.json`)) ?? "{}") as Record<string, unknown>;
    const value = nls[placeholder[1]];
    return typeof value === "string"
      ? value
      : typeof (value as { message?: unknown })?.message === "string"
        ? (value as { message: string }).message
        : undefined;
  } catch {
    return undefined;
  }
}

async function installedExtensions(extensionsDir: string): Promise<VsCodeInstall["extensions"]> {
  if (!existsSync(extensionsDir)) return [];
  let obsolete = new Set<string>();
  try {
    obsolete = new Set(Object.keys(JSON.parse((await readText(`${extensionsDir}/.obsolete`)) ?? "{}") as Record<string, unknown>));
  } catch {
    /* none */
  }
  const listed = await readText(`${extensionsDir}/extensions.json`);
  let refs = listed ? parseExtensionsJson(listed) : [];
  if (!refs.length) {
    const names = await readdir(extensionsDir).catch(() => [] as string[]);
    refs = names.map(parseExtensionFolderName).filter((ref): ref is VsCodeExtensionRef => !!ref);
  }
  const extensions = dedupeExtensions(refs, obsolete);
  return await Promise.all(
    extensions.map(async (extension) => ({
      id: extension.id,
      version: extension.version,
      displayName: extension.folder ? await displayNameOf(`${extensionsDir}/${extension.folder}`) : undefined,
    })),
  );
}

/** The VS Code installs with anything to import. */
export async function findVsCodeInstalls(
  platform: string = process.platform,
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
): Promise<VsCodeInstall[]> {
  const installs: VsCodeInstall[] = [];
  for (const location of vscodeLocations(platform, env, home)) {
    const [settings, keybindings, extensions] = await Promise.all([
      readText(`${location.userDir}/settings.json`),
      readText(`${location.userDir}/keybindings.json`),
      installedExtensions(location.extensionsDir),
    ]);
    if (settings === null && keybindings === null && !extensions.length) continue;
    installs.push({ product: location.product, userDir: location.userDir, settings, keybindings, extensions });
  }
  return installs;
}
