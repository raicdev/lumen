import { Marked, type Token, type TokensList } from "marked";
import { blockStartLines, splitFrontMatter } from "../../../shared/previews.ts";

/**
 * Markdown → HTML for the preview, one top-level block at a time so each one
 * knows its first source line (scroll sync). GitHub-flavored: tables, task
 * lists, strikethrough, autolinks. The HTML is NOT safe yet: raw HTML of the
 * document passes through, and markdown-sanitize.ts cleans it before it
 * reaches the page.
 */

const marked = new Marked({ gfm: true, breaks: false, async: false });

export type MarkdownBlock = {
  /** 0-based line of the source where the block starts. */
  line: number;
  html: string;
};

export function renderMarkdownBlocks(source: string): MarkdownBlock[] {
  const { body, lines } = splitFrontMatter(source);
  let tokens: TokensList;
  try {
    tokens = marked.lexer(body);
  } catch {
    return [{ line: 0, html: `<pre>${body.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</pre>` }];
  }
  const starts = blockStartLines(
    tokens.map((token) => token.raw ?? ""),
    lines,
  );
  const blocks: MarkdownBlock[] = [];
  tokens.forEach((token: Token, index) => {
    if (token.type === "space" || token.type === "def") return;
    // Reference links ([text][ref]) resolve against the definitions of the whole document.
    const single = Object.assign([token], { links: tokens.links });
    let html: string;
    try {
      html = marked.parser(single);
    } catch {
      html = `<pre>${token.raw.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</pre>`;
    }
    blocks.push({ line: starts[index]!, html });
  });
  return blocks;
}
