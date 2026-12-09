import { classifyImage, slugify } from "../../../shared/previews";
import type { RenderedMarkdown } from "./markdown-blocks";

/**
 * Turns the preview's HTML into safe DOM. The Markdown preview renders in the
 * window itself, so everything goes through an allow-list: no scripts, styles,
 * event handlers, forms, frames, SVG or MathML; links lose their href (the
 * preview opens them itself, from `data-href`); images load only from https,
 * data:image or local files (read by the preview, `data-local-src`); `id` /
 * `name` become `data-anchor` so the document cannot clobber the window's
 * globals. Parsing happens in an inert <template> (nothing loads or runs) and
 * the nodes move from it into the page as they are (never re-serialized).
 */

export type PreviewContext = { documentPath: string; workspaceRoot: string | null };

const HTML_NS = "http://www.w3.org/1999/xhtml";

const ALLOWED_TAGS = new Set([
  "a",
  "abbr",
  "b",
  "bdi",
  "bdo",
  "blockquote",
  "br",
  "caption",
  "center",
  "cite",
  "code",
  "col",
  "colgroup",
  "dd",
  "del",
  "details",
  "dfn",
  "div",
  "dl",
  "dt",
  "em",
  "figcaption",
  "figure",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "i",
  "img",
  "input",
  "ins",
  "kbd",
  "li",
  "mark",
  "ol",
  "p",
  "pre",
  "q",
  "rp",
  "rt",
  "ruby",
  "s",
  "samp",
  "small",
  "span",
  "strike",
  "strong",
  "sub",
  "summary",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "time",
  "tr",
  "tt",
  "u",
  "ul",
  "var",
  "wbr",
]);

/** Removed with their content (the rest of the unknown tags are unwrapped: their text stays). */
const DROPPED_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "template",
  "link",
  "meta",
  "base",
  "form",
  "textarea",
  "select",
  "button",
  "noscript",
  "title",
  "head",
  "audio",
  "video",
  "canvas",
  "source",
  "track",
  "portal",
  "dialog",
]);

const GLOBAL_ATTRIBUTES = new Set(["title", "dir", "lang"]);
const TAG_ATTRIBUTES: Record<string, string[]> = {
  img: ["alt", "width", "height"],
  ol: ["start", "reversed", "type"],
  li: ["value"],
  td: ["colspan", "rowspan"],
  th: ["colspan", "rowspan", "scope"],
  col: ["span"],
  colgroup: ["span"],
  input: ["checked"],
  details: ["open"],
  time: ["datetime"],
  abbr: [],
  bdo: [],
};

const ALIGN = /^(left|center|right|justify)$/i;
/** `<img align>` also floats / aligns vertically (READMEs use it for logos). */
const IMAGE_ALIGN = /^(left|center|right|top|middle|bottom)$/i;
const ALIGNED_TAGS = new Set([
  "div",
  "p",
  "img",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "td",
  "th",
  "caption",
  "col",
  "colgroup",
  "center",
  "figure",
]);
const SIZE = /^\d{1,5}(px|%)?$/i;

function cleanAttributes(element: Element, tag: string, context: PreviewContext): void {
  // Attributes the preview sets itself are applied last, so that the document's own
  // `data-*` attributes (removed here) can never overwrite them.
  const derived: [string, string][] = [];
  for (const attribute of [...element.attributes]) {
    const name = attribute.name.toLowerCase();
    const value = attribute.value;
    if (name === "align" && ALIGNED_TAGS.has(tag) && (tag === "img" ? IMAGE_ALIGN : ALIGN).test(value.trim())) continue;
    if (name === "width" || name === "height") {
      if (TAG_ATTRIBUTES[tag]?.includes(name) && SIZE.test(value.trim())) continue;
    } else if ((tag === "input" && name === "type") || GLOBAL_ATTRIBUTES.has(name) || TAG_ATTRIBUTES[tag]?.includes(name)) continue;
    element.removeAttribute(attribute.name);
    if (name === "id" || name === "name") {
      if (value.trim()) derived.push(["data-anchor", value.trim()]);
      continue;
    }
    if (tag === "a" && name === "href") {
      derived.push(["data-href", value]);
      continue;
    }
    if (tag === "img" && name === "src") {
      const source = classifyImage(value, context.documentPath, context.workspaceRoot);
      if (source.kind === "url") derived.push(["src", source.url]);
      else if (source.kind === "file") derived.push(["data-local-src", source.path]);
      continue;
    }
    if (tag === "code" && name === "class") {
      const language = /(?:^|\s)language-([\w+#.-]+)/.exec(value)?.[1];
      if (language) derived.push(["data-lang", language.toLowerCase()]);
    }
  }
  for (const [name, value] of derived) if (!element.hasAttribute(name)) element.setAttribute(name, value);
}

/** Cleans `parent`'s children in place; `lineAttribute` (the renderer's source-line marker) becomes `data-line`. */
function clean(parent: ParentNode, context: PreviewContext, lineAttribute: string): void {
  for (const child of [...parent.childNodes]) {
    if (child.nodeType === Node.TEXT_NODE) continue;
    if (child.nodeType !== Node.ELEMENT_NODE) {
      child.remove();
      continue;
    }
    const element = child as Element;
    const tag = element.localName.toLowerCase();
    if (element.namespaceURI !== HTML_NS || DROPPED_TAGS.has(tag)) {
      element.remove();
      continue;
    }
    const line = element.getAttribute(lineAttribute);
    if (!ALLOWED_TAGS.has(tag)) {
      // Unwrapped: its source line goes to its first element.
      const first = element.firstElementChild;
      if (line !== null && first && !first.hasAttribute(lineAttribute)) first.setAttribute(lineAttribute, line);
      clean(element, context, lineAttribute);
      element.replaceWith(...element.childNodes);
      continue;
    }
    if (tag === "input" && element.getAttribute("type")?.toLowerCase() !== "checkbox") {
      element.remove();
      continue;
    }
    cleanAttributes(element, tag, context);
    if (tag === "input") element.setAttribute("disabled", "");
    if (tag === "img" && !element.hasAttribute("src") && !element.hasAttribute("data-local-src")) {
      const alt = element.getAttribute("alt");
      if (alt) element.replaceWith(document.createTextNode(alt));
      else element.remove();
      continue;
    }
    if (line !== null && /^\d{1,9}$/.test(line)) element.setAttribute("data-line", line);
    clean(element, context, lineAttribute);
  }
}

/**
 * The preview's DOM: the whole document sanitized at once (so raw HTML that
 * wraps Markdown nests as written), the first element of each top-level block
 * with its `data-line`, headings anchored like GitHub's.
 */
export function buildPreviewDom(rendered: RenderedMarkdown, context: PreviewContext): DocumentFragment {
  const template = document.createElement("template");
  template.innerHTML = rendered.html;
  const content = template.content;
  clean(content, context, rendered.lineAttribute);
  const fragment = document.createDocumentFragment();
  fragment.append(...content.childNodes);
  // Heading anchors (`#my-heading`), numbered when repeated.
  const seen = new Map<string, number>();
  for (const heading of fragment.querySelectorAll("h1, h2, h3, h4, h5, h6")) {
    if (heading.hasAttribute("data-anchor")) continue;
    const base = slugify(heading.textContent ?? "");
    if (!base) continue;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    heading.setAttribute("data-anchor", count ? `${base}-${count}` : base);
  }
  return fragment;
}

/** The elements that start a source line, in document order with increasing lines (scroll sync). */
export function lineAnchors(root: ParentNode): { lines: number[]; elements: HTMLElement[] } {
  const lines: number[] = [];
  const elements: HTMLElement[] = [];
  for (const element of root.querySelectorAll<HTMLElement>("[data-line]")) {
    const line = Number(element.dataset.line);
    // Markup the HTML parser moved around (foster-parented out of a table) is skipped.
    if (!Number.isInteger(line) || (lines.length && line <= lines[lines.length - 1]!)) continue;
    lines.push(line);
    elements.push(element);
  }
  return { lines, elements };
}
