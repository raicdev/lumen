import type { Language } from "@codemirror/language";
import { highlightCode, type Highlighter } from "@lezer/highlight";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { themeHighlighter } from "../../lib/theme";

/**
 * Syntax colors for fenced code in the Markdown preview, with the parsers the
 * editor already ships (Lezer) and the active theme's token colors.
 */

type Parser = Language["parser"];

const PARSERS: Record<string, () => Parser> = {
  javascript: () => javascript({ jsx: true }).language.parser,
  typescript: () => javascript({ typescript: true, jsx: true }).language.parser,
  json: () => json().language.parser,
  html: () => html().language.parser,
  css: () => css().language.parser,
  markdown: () => markdown().language.parser,
  python: () => python().language.parser,
  rust: () => rust().language.parser,
};

/** Fence info strings → the parsers above. */
const ALIASES: Record<string, string> = {
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  javascript: "javascript",
  node: "javascript",
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  typescript: "typescript",
  json: "json",
  jsonc: "json",
  json5: "json",
  html: "html",
  htm: "html",
  xml: "html",
  svg: "html",
  vue: "html",
  xhtml: "html",
  css: "css",
  scss: "css",
  less: "css",
  md: "markdown",
  markdown: "markdown",
  py: "python",
  python: "python",
  python3: "python",
  rs: "rust",
  rust: "rust",
};

const cache = new Map<string, Parser>();

function parserFor(language: string): Parser | null {
  const id = ALIASES[language.toLowerCase()];
  if (!id) return null;
  let parser = cache.get(id);
  if (!parser) {
    parser = PARSERS[id]!();
    cache.set(id, parser);
  }
  return parser;
}

/** Longer blocks stay plain (highlighting runs on every edit). */
const MAX_HIGHLIGHT = 100_000;

/** Color the fenced code blocks (`pre > code[data-lang]`) below `root` (the theme's token classes; lib/theme.ts styles them). */
export function highlightCodeBlocks(root: ParentNode): void {
  const blocks = root.querySelectorAll<HTMLElement>("pre > code[data-lang]");
  if (!blocks.length) return;
  const highlighter: Highlighter = themeHighlighter();
  for (const code of blocks) {
    const parser = parserFor(code.dataset.lang ?? "");
    const text = code.textContent ?? "";
    if (!parser || !text || text.length > MAX_HIGHLIGHT) continue;
    const out = document.createDocumentFragment();
    try {
      highlightCode(
        text,
        parser.parse(text),
        highlighter,
        (piece, classes) => {
          if (!classes) {
            out.append(piece);
            return;
          }
          const span = document.createElement("span");
          span.className = classes;
          span.textContent = piece;
          out.append(span);
        },
        () => out.append("\n"),
      );
    } catch {
      continue;
    }
    code.replaceChildren(out);
  }
}
