import { useEffect, useRef, useState, type MouseEvent } from "react";
import { classifyLink, imageMimeType, scrollAnchor } from "../../../shared/previews";
import { t } from "../../lib/i18n";
import { api as rpc } from "../../lib/rpc";
import type { ViewFeatureApi } from "../types";
import { readFileBytes, samePath } from "./files";
import { highlightCodeBlocks } from "./highlight";
import { renderMarkdownBlocks } from "./markdown-blocks";
import { buildPreviewDom } from "./markdown-sanitize";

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

type CachedImage = { url: string | null; loading: boolean };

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
    const imageCache = images.current;

    /** Show a local image's bytes in every <img> that names it (now, or once read). */
    const showImages = (root: ParentNode) => {
      for (const image of root.querySelectorAll<HTMLImageElement>("img[data-local-src]")) {
        const file = image.dataset.localSrc!;
        const cached = imageCache.get(file);
        if (cached?.url) {
          image.src = cached.url;
          continue;
        }
        if (cached) continue;
        imageCache.set(file, { url: null, loading: true });
        void readFileBytes(file, imageMimeType(file) ?? "application/octet-stream", MAX_IMAGE_BYTES).then((result) => {
          const url = disposed || "error" in result ? null : URL.createObjectURL(result.blob);
          if (disposed) return;
          imageCache.set(file, { url, loading: false });
          if (!url) return;
          for (const shown of bodyRef.current?.querySelectorAll<HTMLImageElement>("img[data-local-src]") ?? []) {
            if (shown.dataset.localSrc === file) shown.src = url;
          }
        });
      }
    };

    const render = (text: string) => {
      const body = bodyRef.current;
      if (!body) return;
      const rendered = renderMarkdownBlocks(text);
      const fragment = buildPreviewDom(rendered, { documentPath: path, workspaceRoot: api.workspaceRoot() });
      highlightCodeBlocks(fragment);
      showImages(fragment);
      body.replaceChildren(fragment);
      blocks.current = { lines: rendered.map((block) => block.line), elements: [...body.children] as HTMLElement[] };
    };

    const refresh = async () => {
      const run = ++sequence;
      const live = api.documentText(path);
      let text = live;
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
      render(text);
    };

    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void refresh();
      }, RENDER_DELAY);
    };

    void refresh();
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
        // A file that is not open is read from disk: follow its changes there.
        if (imagesChanged || (api.documentText(path) === null && paths.some((changed) => samePath(changed, path)))) schedule();
      }),
      // Token colors follow the theme.
      api.theme.onChange(schedule),
      api.onEditorScroll((scrolled, line) => {
        if (samePath(scrolled, path)) scrollToLine(line);
      }),
    ];
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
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
