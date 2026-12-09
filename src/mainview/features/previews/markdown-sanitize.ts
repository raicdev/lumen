import { classifyImage, slugify } from "../../../shared/previews";
import type { MarkdownBlock } from "./markdown-blocks";

/**
 * Turns the preview's HTML into safe DOM. The Markdown preview renders in the
 * window itself, so everything goes through an allow-list: no scripts, styles,
 * event handlers, forms, frames, SVG or MathML; links lose their href (the
 * preview opens them itself, from `data-href`); images load only from https,
 * data:image or local files (read by the preview, `data-local-src`); `id` /
 * `name` become `data-anchor` so the document cannot clobber the window's
 * globals. Parsing happens in an inert <template> (nothing loads or runs).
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
const SIZE = /^\d{1,5}(px|%)?$/i;

function cleanAttributes(element: Element, tag: string, context: PreviewContext): void {
  for (const attribute of [...element.attributes]) {
    const name = attribute.name.toLowerCase();
    const value = attribute.value;
    if (name === "id" || name === "name") {
      element.removeAttribute(attribute.name);
      if (value.trim() && !element.hasAttribute("data-anchor")) element.setAttribute("data-anchor", value.trim());
      continue;
    }
    if (tag === "a" && name === "href") {
      element.removeAttribute("href");
      element.setAttribute("data-href", value);
      continue;
    }
    if (tag === "img" && name === "src") {
      element.removeAttribute("src");
      const source = classifyImage(value, context.documentPath, context.workspaceRoot);
      if (source.kind === "url") element.setAttribute("src", source.url);
      else if (source.kind === "file") element.setAttribute("data-local-src", source.path);
      continue;
    }
    if (tag === "code" && name === "class") {
      element.removeAttribute(attribute.name);
      const language = /(?:^|\s)language-([\w+#.-]+)/.exec(value)?.[1];
      if (language) element.setAttribute("data-lang", language.toLowerCase());
      continue;
    }
    if (name === "align" && ALIGN.test(value)) continue;
    if ((name === "width" || name === "height") && !SIZE.test(value.trim())) {
      element.removeAttribute(attribute.name);
      continue;
    }
    if (tag === "input" && name === "type") continue;
    if (GLOBAL_ATTRIBUTES.has(name) || TAG_ATTRIBUTES[tag]?.includes(name)) continue;
    element.removeAttribute(attribute.name);
  }
}

function clean(parent: ParentNode, context: PreviewContext): void {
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
    if (!ALLOWED_TAGS.has(tag)) {
      clean(element, context);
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
    clean(element, context);
  }
}

/** The preview's DOM: one `div.md-block[data-line]` per block, sanitized, headings anchored like GitHub's. */
export function buildPreviewDom(blocks: readonly MarkdownBlock[], context: PreviewContext): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const template = document.createElement("template");
  for (const block of blocks) {
    template.innerHTML = block.html;
    const content = template.content;
    clean(content, context);
    const wrapper = document.createElement("div");
    wrapper.className = "md-block";
    wrapper.dataset.line = String(block.line);
    wrapper.append(...content.childNodes);
    fragment.append(wrapper);
  }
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
