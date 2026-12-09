/**
 * Pure parts of the terminal's find widget (lib/terminal-find.ts): the result
 * count it shows and the highlight colors xterm accepts.
 */

/** What the result count shows: nothing (no search term), "No results", or "<position> of <total>". */
export type FindResultSummary = { kind: "empty" } | { kind: "none" } | { kind: "position"; position: string; total: string };

/**
 * From the search addon's onDidChangeResults: `index` is -1 when no match is
 * selected (or the count went past the highlight limit), `count` stops at `limit`.
 */
export function findResultSummary(query: string, index: number, count: number, limit: number): FindResultSummary {
  if (!query) return { kind: "empty" };
  if (count <= 0) return { kind: "none" };
  return {
    kind: "position",
    position: index >= 0 ? String(index + 1) : "?",
    total: count >= limit ? `${limit}+` : String(count),
  };
}

function parseHex(color: string): [number, number, number, number] | null {
  const match = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(color.trim());
  if (!match) return null;
  let hex = match[1]!;
  if (hex.length <= 4) hex = [...hex].map((digit) => digit + digit).join("");
  const value = (offset: number) => Number.parseInt(hex.slice(offset, offset + 2), 16);
  return [value(0), value(2), value(4), hex.length === 8 ? value(6) / 255 : 1];
}

/**
 * xterm's search decorations take only `#rrggbb`: a theme color with alpha
 * (`#ea5c0080`) is blended over the terminal's background, as VS Code does.
 * Undefined for colors that are not hex.
 */
export function opaqueColor(color: string | undefined, background: string | undefined): string | undefined {
  const top = color ? parseHex(color) : null;
  if (!top) return undefined;
  const base = (background ? parseHex(background) : null) ?? [0, 0, 0, 1];
  const alpha = top[3];
  const channel = (index: 0 | 1 | 2) =>
    Math.round(top[index] * alpha + base[index] * (1 - alpha))
      .toString(16)
      .padStart(2, "0");
  return `#${channel(0)}${channel(1)}${channel(2)}`;
}
