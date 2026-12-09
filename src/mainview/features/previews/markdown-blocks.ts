import { Marked, type Token, type TokensList } from "marked";
import { blockStartLines, splitFrontMatter } from "../../../shared/previews.ts";

/**
 * Markdown → HTML for the preview, GitHub-flavored: tables, task lists,
 * strikethrough, autolinks. The document is one HTML string (raw HTML that
 * wraps Markdown, such as `<div align="center">` … `</div>` or `<details>`,
 * spans several top-level blocks); the first element of each top-level block
 * carries its source line in `lineAttribute` (scroll sync). The HTML is NOT
 * safe yet: raw HTML of the document passes through, and markdown-sanitize.ts
 * cleans it before it reaches the page.
 */

const marked = new Marked({ gfm: true, breaks: false, async: false });

export type RenderedMarkdown = {
  html: string;
  /** The attribute that holds the 0-based source line of a block's first element (random: the document cannot forge it). */
  lineAttribute: string;
};

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");

/** A fresh, unguessable attribute name for the source lines. */
export function newLineAttribute(): string {
  return `data-lumen-line-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
}

/** `html` with `attribute="line"` added to its first tag, when it starts with an element. */
function markFirstElement(html: string, attribute: string, line: number): string {
  return html.replace(/^(\s*<[a-zA-Z][a-zA-Z0-9-]*)(?=[\s/>])/, `$1 ${attribute}="${line}"`);
}

export function renderMarkdown(source: string, lineAttribute = newLineAttribute()): RenderedMarkdown {
  const { body, lines } = splitFrontMatter(source);
  let tokens: TokensList;
  try {
    tokens = marked.lexer(body);
  } catch {
    return { html: `<pre ${lineAttribute}="${lines}">${escapeHtml(body)}</pre>`, lineAttribute };
  }
  const starts = blockStartLines(
    tokens.map((token) => token.raw ?? ""),
    lines,
  );
  const parts: string[] = [];
  tokens.forEach((token: Token, index) => {
    if (token.type === "space" || token.type === "def") return;
    // Reference links ([text][ref]) resolve against the definitions of the whole document.
    const single = Object.assign([token], { links: tokens.links });
    let html: string;
    try {
      html = marked.parser(single);
    } catch {
      html = `<pre>${escapeHtml(token.raw)}</pre>`;
    }
    parts.push(markFirstElement(html, lineAttribute, starts[index]!));
  });
  return { html: parts.join(""), lineAttribute };
}
