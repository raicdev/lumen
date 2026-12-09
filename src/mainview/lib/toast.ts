import type { Command } from "./commands";
import { NotificationStore } from "./notifications";

/**
 * The window's notifications: every message goes into the notification center
 * (components/NotificationCenter.tsx draws the toasts, the center and the
 * status bar bell from this store).
 */
export const notifications = new NotificationStore({ storage: typeof localStorage === "undefined" ? null : localStorage });

/** A short message from Lumen itself; a "success" is a confirmation that leaves with its toast. */
export function toast(message: string, kind: "info" | "success" | "error" = "info") {
  notifications.add({
    severity: kind === "error" ? "error" : "info",
    message,
    transient: kind === "success",
    timeout: kind === "success" ? 3000 : undefined,
  });
}

/**
 * A notification with action buttons (extensions' showInformationMessage and
 * friends); resolves with the index of the clicked action, or null when it is
 * closed (one without actions: when its toast goes). The actions stay
 * clickable in the notification center after the toast times out.
 */
export function notify(
  kind: "info" | "warning" | "error",
  message: string,
  actions: string[] = [],
  source?: string,
  options: { sticky?: boolean } = {},
): Promise<number | null> {
  return notifications.add({ severity: kind, message, actions, source, timeout: options.sticky ? 0 : undefined }).result;
}

/** Notification-style progress (window.withProgress, location Notification). */
export function showProgress(id: number, update: { title?: string; message?: string; percent?: number; done?: boolean }) {
  notifications.progress(id, update);
}

/** The notification center's commands (VS Code's ids). */
export const notificationCommands: Command[] = [
  { id: "notifications.showList", title: "Show Notifications", category: "Notifications", run: () => notifications.showCenter() },
  { id: "notifications.hideList", title: "Hide Notifications", category: "Notifications", run: () => notifications.hideCenter() },
  { id: "notifications.toggleList", title: "Toggle Notifications", category: "Notifications", run: () => notifications.toggleCenter() },
  { id: "notifications.clearAll", title: "Clear All Notifications", category: "Notifications", run: () => notifications.clearAll() },
  {
    id: "notifications.toggleDoNotDisturbMode",
    title: "Toggle Do Not Disturb Mode",
    category: "Notifications",
    checked: () => notifications.doNotDisturb,
    run: () => notifications.toggleDoNotDisturb(),
  },
  { id: "notifications.hideToasts", title: "Hide Notification Toasts", category: "Notifications", run: () => notifications.hideToasts() },
];

let linkHandler: ((command: string, args: unknown[]) => void) | null = null;

/** Runs the commands of `command:` links in notification messages. */
export function setNotificationLinkHandler(handler: (command: string, args: unknown[]) => void): void {
  linkHandler = handler;
}

export function runNotificationLinkCommand(command: string, args: unknown[]): void {
  linkHandler?.(command, args);
}
