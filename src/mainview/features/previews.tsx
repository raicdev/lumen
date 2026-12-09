import { BookOpen, FileCode } from "lucide-react";
import { isImagePath, isMarkdownPath } from "../../shared/previews";
import { isDiffTab } from "../lib/diff-tab";
import { extensionService } from "../lib/extensions";
import { t } from "../lib/i18n";
import { basename } from "../lib/paths";
import { isTerminalTab } from "../lib/terminals";
import { isWebviewTab } from "../lib/webview-tabs";
import { isFeatureEditorTab, parseFeatureEditorTab } from "./registry";
import type { FeatureCommand, ViewFeature, ViewFeatureApi } from "./types";
import { BinaryEditor } from "./previews/BinaryEditor";
import { ImagePreview } from "./previews/ImagePreview";
import { MarkdownPreview } from "./previews/MarkdownPreview";
import { samePath } from "./previews/files";

/**
 * Built-in preview editors (no host side):
 *  - the image preview: images open in it instead of the text editor (SVG can be
 *    reopened as text with "Reopen Editor With…");
 *  - the binary editor: what other binary files show, with "Open Anyway";
 *  - the Markdown preview: `markdown.showPreview` (Ctrl+Shift+V),
 *    `markdown.showPreviewToSide` (Ctrl+K V, and a button on Markdown editors),
 *    `markdown.showSource`.
 * Styles are in feature-previews.css.
 */

/** VS Code's ids (extensions see them as the tabs' view types). */
export const IMAGE_PREVIEW_ID = "imagePreview.previewEditor";
export const MARKDOWN_PREVIEW_ID = "vscode.markdown.preview.editor";
export const BINARY_EDITOR_ID = "workbench.editors.binaryResourceEditor";

const isSpecialTab = (path: string) => isTerminalTab(path) || isWebviewTab(path) || isDiffTab(path) || isFeatureEditorTab(path);

const isMarkdownDocument = (path: string) => isMarkdownPath(path) || extensionService.documentLanguage(path) === "markdown";

/** The file a command argument names (a path, a `file:` URI, or a URI object from an extension). */
function pathOfArgument(arg: unknown): string | null {
  const value = typeof arg === "object" && arg !== null ? ((arg as { fsPath?: unknown; path?: unknown }).fsPath ?? null) : arg;
  if (typeof value !== "string" || !value) return null;
  // A preview's tab (an editor title menu of the preview): its source file.
  const tab = parseFeatureEditorTab(value);
  if (tab) return tab.path;
  if (!/^file:/i.test(value)) return extensionService.viewPath(value);
  try {
    const pathname = decodeURIComponent(new URL(value).pathname);
    // The window's spelling of the path (drive letter case), so the open document is found.
    return extensionService.viewPath(/^\/[a-z]:/i.test(pathname) ? pathname.slice(1).replace(/\//g, "\\") : pathname);
  } catch {
    return null;
  }
}

/** The Markdown file a preview command is about: its argument, else the active editor (or the file of the active preview). */
function markdownTarget(api: ViewFeatureApi, arg: unknown): string | null {
  const given = pathOfArgument(arg);
  if (given) return given;
  const active = api.activeEditorPath();
  if (!active) return null;
  const feature = parseFeatureEditorTab(active);
  if (feature) return feature.openerId === MARKDOWN_PREVIEW_ID ? feature.path : null;
  return !isSpecialTab(active) && isMarkdownDocument(active) ? active : null;
}

const showPreview = (beside: boolean) => (api: ViewFeatureApi, arg?: unknown) => {
  const path = markdownTarget(api, arg);
  if (!path) return;
  // The active tab already previews this file: nothing to open (to the side, it would split off
  // yet another group with a second preview; a preview in the group to the right is reused as it is).
  const active = parseFeatureEditorTab(api.activeEditorPath());
  if (active?.openerId === MARKDOWN_PREVIEW_ID && samePath(active.path, path)) return;
  return api.openFile(path, { viewType: MARKDOWN_PREVIEW_ID, beside });
};

const commands: FeatureCommand[] = [
  { id: "markdown.showPreview", title: "Open Preview", category: "Markdown", run: showPreview(false) },
  { id: "markdown.showPreviewToSide", title: "Open Preview to the Side", category: "Markdown", run: showPreview(true) },
  {
    id: "markdown.showSource",
    title: "Show Source",
    category: "Markdown",
    enabled: (api) => parseFeatureEditorTab(api.activeEditorPath())?.openerId === MARKDOWN_PREVIEW_ID,
    run: (api, arg) => {
      const path = pathOfArgument(arg) ?? parseFeatureEditorTab(api.activeEditorPath())?.path;
      if (path) return api.openFile(path, { viewType: "default" });
    },
  },
];

export const previewsView: ViewFeature = {
  area: "previews",
  commands,
  editorOpeners: [
    {
      id: IMAGE_PREVIEW_ID,
      displayName: "Image Preview",
      match: isImagePath,
      render: (path, api) => <ImagePreview key={path} path={path} api={api} />,
    },
    {
      id: BINARY_EDITOR_ID,
      // Only opened when a file turns out to be binary (the text editor refuses it).
      match: () => false,
      render: (path, api) => <BinaryEditor key={path} path={path} api={api} />,
    },
    {
      id: MARKDOWN_PREVIEW_ID,
      companion: true,
      match: () => false,
      title: (path) => t("Preview {0}", basename(path)),
      render: (path, api) => <MarkdownPreview key={path} path={path} api={api} />,
    },
  ],
  editorActions: [
    {
      id: "markdown.showPreviewToSide",
      title: "Open Preview to the Side (Ctrl+K V)",
      icon: BookOpen,
      when: (tabPath) => !isSpecialTab(tabPath) && isMarkdownDocument(tabPath),
      run: (tabPath, api) => api.openFile(tabPath, { viewType: MARKDOWN_PREVIEW_ID, beside: true }),
    },
    {
      id: "markdown.showSource",
      title: "Show Source",
      icon: FileCode,
      when: (tabPath) => parseFeatureEditorTab(tabPath)?.openerId === MARKDOWN_PREVIEW_ID,
      run: (tabPath, api) => {
        const path = parseFeatureEditorTab(tabPath)?.path;
        if (path) return api.openFile(path, { viewType: "default" });
      },
    },
  ],
};
