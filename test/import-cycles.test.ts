import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

/**
 * The window's services are singletons made when their module loads
 * (`export const webviewService = new WebviewService()` uses extensionService).
 * lib/extensions.ts loads the view features (features/registry.ts) and must
 * finish first, so nothing it imports may import lib/webviews.ts back: in the
 * bundle that leaves extensionService undefined and the window stuck on its
 * splash. Node tests never load these modules the way the bundle does, so the
 * static imports are checked here.
 */

const ROOT = resolve(import.meta.dirname, "..");
const IMPORT = /^\s*(?:import|export)\s+(?!type\b)(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']/gm;

function resolveImport(from: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = resolve(dirname(from), specifier);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")])
    if (existsSync(candidate) && /\.tsx?$/.test(candidate)) return candidate;
  return null;
}

/** The import chain from `from` to `to` (static, non-type imports), or null. */
function importPath(from: string, to: string): string[] | null {
  const previous = new Map<string, string | null>([[from, null]]);
  const queue = [from];
  while (queue.length) {
    const file = queue.shift()!;
    if (file === to) {
      const chain: string[] = [];
      for (let at: string | null = file; at; at = previous.get(at) ?? null) chain.unshift(relative(ROOT, at));
      return chain;
    }
    for (const match of readFileSync(file, "utf8").matchAll(IMPORT)) {
      const next = resolveImport(file, match[1]!);
      if (next && !previous.has(next)) {
        previous.set(next, file);
        queue.push(next);
      }
    }
  }
  return null;
}

test("lib/extensions.ts does not import lib/webviews.ts back (it would load before the extension service)", () => {
  const chain = importPath(join(ROOT, "src/mainview/lib/extensions.ts"), join(ROOT, "src/mainview/lib/webviews.ts"));
  assert.equal(chain, null, `import cycle: ${chain?.join(" → ")}`);
});
