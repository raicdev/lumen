/**
 * The tab paths of webview editors (`webview:<id>`). Their own module, without
 * webviews.ts's services, so features can tell those tabs apart without
 * importing the extension service at load time (an import cycle).
 */

const TAB_PREFIX = "webview:";

export const isWebviewTab = (path: string | null | undefined): path is string => !!path && path.startsWith(TAB_PREFIX);
export const webviewTabPath = (id: string) => `${TAB_PREFIX}${id}`;
export const webviewIdOf = (path: string) => path.slice(TAB_PREFIX.length);
