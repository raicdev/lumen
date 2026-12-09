import { useEffect, useRef, useState, type MouseEvent } from "react";
import { classifyLink, imageMimeType, isUncOrDevicePath, scrollAnchor } from "../../../shared/previews";
import { t } from "../../lib/i18n";
import { api as rpc } from "../../lib/rpc";
import type { ViewFeatureApi } from "../types";
import { readFileBytes, samePath } from "./files";
import { highlightCodeBlocks } from "./highlight";
import { renderMarkdown } from "./markdown-blocks";
import { buildPreviewDom, lineAnchors } from "./markdown-sanitize";

/**
 * The Markdown preview (VS Code's markdown.showPreview): the document's text as
 * edited — unsaved changes included — rendered GitHub-style, following the
 * source editor's scrolling. Links: `#heading` scrolls, http(s) / mailto open
 * in the browser, local files open in Lumen. Local images are read through the
 * main process.
 */

/** Typing re-renders after this pause. */
const RENDER_DELAY = 120;
/** Local images above this are not shown. */
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
/** A local image that could not be read is tried again after this long (by the next render). */
const FAILED_IMAGE_RETRY = 5000;
/** A preview restored before its document (window reload): how long, and how often, to look for the document's text. */
const DOCUMENT_WAIT = 30_000;
const DOCUMENT_POLL = 300;

type CachedImage = { url: string | null; loading: boolean; failedAt?: number };

/** What a rendered top-level node looks like, source lines left out (they move as lines are added above). */
function nodeKey(node: ChildNode): string {
  if (node.nodeType !== Node.ELEMENT_NODE) return `#${node.nodeType}:${node.textContent ?? ""}`;
  const clone = node.cloneNode(true) as Element;
  clone.removeAttribute("data-line");
  for (const element of clone.querySelectorAll("[data-line]")) element.removeAttribute("data-line");
  return clone.outerHTML;
}

/** `to` (same markup as `from`) takes `from`'s source lines. */
function copyLines(from: ChildNode, to: ChildNode): void {
  if (from.nodeType !== Node.ELEMENT_NODE || to.nodeType !== Node.ELEMENT_NODE) return;
  const source = [from as Element, ...(from as Element).querySelectorAll("*")];
  const target = [to as Element, ...(to as Element).querySelectorAll("*")];
  if (source.length !== target.length) return;
  source.forEach((element, index) => {
    const line = element.getAttribute("data-line");
    if (line === null) target[index]!.removeAttribute("data-line");
    else target[index]!.setAttribute("data-line", line);
  });
}

/**
 * Put a fresh rendering into `body`, keeping the top-level nodes that did not
 * change at its start and end: typing re-renders the whole document, and the
 * untouched parts keep their images, opened <details> and layout.
 */
function patchChildren(body: HTMLElement, fresh: DocumentFragment, keys: WeakMap<ChildNode, string>): void {
  const next = [...fresh.childNodes];
  const nextKeys = next.map(nodeKey);
  const old = [...body.childNodes];
  let start = 0;
  while (start < old.length && start < next.length && keys.get(old[start]!) === nextKeys[start]) {
    copyLines(next[start]!, old[start]!);
    start++;
  }
  let oldEnd = old.length;
  let nextEnd = next.length;
  while (oldEnd > start && nextEnd > start && keys.get(old[oldEnd - 1]!) === nextKeys[nextEnd - 1]) {
    copyLines(next[nextEnd - 1]!, old[oldEnd - 1]!);
    oldEnd--;
    nextEnd--;
  }
  const before = old[oldEnd] ?? null;
  for (const node of old.slice(start, oldEnd)) node.remove();
  for (let index = start; index < nextEnd; index++) {
    const node = next[index]!;
    keys.set(node, nextKeys[index]!);
    body.insertBefore(node, before);
  }
}

export function MarkdownPreview({ path, api }: { path: string; api: ViewFeatureApi }) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  /** First source line of each rendered block, and the block elements (scroll sync). */
  const blocks = useRef<{ lines: number[]; elements: HTMLElement[] }>({ lines: [], elements: [] });
  const images = useRef(new Map<string, CachedImage>());

  useEffect(() => {
    let disposed = false;
    let sequence = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    /** The next scheduled render happens even if the text did not change (theme, images). */
    let pendingForce = false;
    let documentPoll: ReturnType<typeof setInterval> | null = null;
    /** The text on screen. */
    let shown: string | null = null;
    const imageCache = images.current;
    const keys = new WeakMap<ChildNode, string>();

    const stopDocumentPoll = () => {
      if (documentPoll) clearInterval(documentPoll);
      documentPoll = null;
    };

    /** Show a local image's bytes in every <img> that names it (now, or once read). */
    const showImages = (root: ParentNode) => {
      for (const image of root.querySelectorAll<HTMLImageElement>("img[data-local-src]")) {
        const file = image.dataset.localSrc!;
        if (isUncOrDevicePath(file)) continue;
        const cached = imageCache.get(file);
        if (cached?.url) {
          image.src = cached.url;
          continue;
        }
        if (cached && (cached.loading || Date.now() - (cached.failedAt ?? 0) < FAILED_IMAGE_RETRY)) continue;
        imageCache.set(file, { url: null, loading: true });
        void readFileBytes(file, imageMimeType(file) ?? "application/octet-stream", MAX_IMAGE_BYTES).then((result) => {
          if (disposed) return;
          if ("error" in result) {
            // Not kept for good: a later render tries again (the file may appear or come back).
            imageCache.set(file, { url: null, loading: false, failedAt: Date.now() });
            return;
          }
          const url = URL.createObjectURL(result.blob);
          imageCache.set(file, { url, loading: false });
          for (const shownImage of bodyRef.current?.querySelectorAll<HTMLImageElement>("img[data-local-src]") ?? []) {
            if (shownImage.dataset.localSrc === file) shownImage.src = url;
          }
        });
      }
    };

    const render = (text: string) => {
      const body = bodyRef.current;
      const scroller = scrollerRef.current;
      if (!body) return;
      const fragment = buildPreviewDom(renderMarkdown(text), { documentPath: path, workspaceRoot: api.workspaceRoot() });
      highlightCodeBlocks(fragment);
      showImages(fragment);
      const scrollTop = scroller?.scrollTop ?? 0;
      patchChildren(body, fragment, keys);
      if (scroller && scroller.scrollTop !== scrollTop) scroller.scrollTop = scrollTop;
      blocks.current = lineAnchors(body);
      shown = text;
    };

    const refresh = async (force: boolean) => {
      const run = ++sequence;
      let text = api.documentText(path);
      const fromDisk = text === null;
      if (text === null) {
        try {
          text = await api.readFile(path);
        } catch (cause) {
          if (!disposed && run === sequence) setError(cause instanceof Error ? cause.message : String(cause));
          return;
        }
      }
      if (disposed || run !== sequence) return;
      setError(null);
      if (force || text !== shown) render(text);
      if (!fromDisk) stopDocumentPoll();
    };

    const schedule = (force = false) => {
      pendingForce ||= force;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const forced = pendingForce;
        pendingForce = false;
        void refresh(forced);
      }, RENDER_DELAY);
    };

    void refresh(true);
    // After a window reload the preview can come back before its document: it shows the
    // file on disk until the document (with its restored unsaved text) is there.
    if (api.documentText(path) === null) {
      const started = Date.now();
      documentPoll = setInterval(() => {
        if (Date.now() - started > DOCUMENT_WAIT) stopDocumentPoll();
        else if (api.documentText(path) !== null) {
          stopDocumentPoll();
          schedule();
        }
      }, DOCUMENT_POLL);
    }
    const unsubscribers = [
      api.onDocumentChange((changed) => {
        if (samePath(changed, path)) schedule();
      }),
      api.onFilesChanged((paths) => {
        let imagesChanged = false;
        for (const changed of paths) {
          for (const [file, cached] of imageCache) {
            if (!samePath(file, changed)) continue;
            if (cached.url) URL.revokeObjectURL(cached.url);
            imageCache.delete(file);
            imagesChanged = true;
          }
        }
        if (imagesChanged) schedule(true);
        // A file that is not open is read from disk: follow its changes there.
        else if (api.documentText(path) === null && paths.some((changed) => samePath(changed, path))) schedule();
      }),
      // Token colors follow the theme.
      api.theme.onChange(() => schedule(true)),
      api.onEditorScroll((scrolled, line) => {
        if (samePath(scrolled, path)) scrollToLine(line);
      }),
    ];
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      stopDocumentPoll();
      for (const unsubscribe of unsubscribers) unsubscribe();
      for (const cached of imageCache.values()) if (cached.url) URL.revokeObjectURL(cached.url);
      imageCache.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, api]);

  /** Scroll so that source line `line` (0-based) is at the top. */
  const scrollToLine = (line: number) => {
    const scroller = scrollerRef.current;
    const body = bodyRef.current;
    if (!scroller || !body) return;
    if (line <= 0) {
      scroller.scrollTop = 0;
      return;
    }
    const { lines, elements } = blocks.current;
    const anchor = scrollAnchor(lines, line);
    const element = anchor ? elements[anchor.index] : undefined;
    if (!anchor || !element) return;
    const origin = body.getBoundingClientRect().top;
    const top = element.getBoundingClientRect().top - origin;
    const next = elements[anchor.index + 1];
    const bottom = next ? next.getBoundingClientRect().top - origin : top + element.getBoundingClientRect().height;
    scroller.scrollTop = body.offsetTop + top + anchor.fraction * (bottom - top);
  };

  const scrollToAnchor = (id: string) => {
    const body = bodyRef.current;
    if (!body) return;
    const wanted = id.toLowerCase();
    const target = [...body.querySelectorAll<HTMLElement>("[data-anchor]")].find((element) => {
      const anchor = element.dataset.anchor ?? "";
      return anchor === id || anchor.toLowerCase() === wanted;
    });
    target?.scrollIntoView({ block: "start" });
  };

  const onClick = (event: MouseEvent) => {
    const link = (event.target as Element).closest<HTMLElement>("a[data-href]");
    if (!link) return;
    event.preventDefault();
    // UNC / device paths and file: URLs of other hosts classify as "none": never opened.
    const target = classifyLink(link.dataset.href ?? "", path, api.workspaceRoot());
    switch (target.kind) {
      case "anchor":
        scrollToAnchor(target.id);
        break;
      case "external":
        void rpc().request.openExternal({ url: target.url });
        break;
      case "file":
        if (samePath(target.path, path)) {
          if (target.fragment) scrollToAnchor(target.fragment);
        } else void api.openFile(target.path);
        break;
      default:
        break;
    }
  };

  return (
    <div ref={scrollerRef} className="markdown-preview" tabIndex={0}>
      {error && <p className="preview-message">{t("Cannot open {0}: {1}", path, error)}</p>}
      <div ref={bodyRef} className="markdown-preview-body" onClick={onClick} />
    </div>
  );
}
