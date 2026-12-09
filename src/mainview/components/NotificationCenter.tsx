import { Fragment, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Bell, BellDot, BellOff, ChevronDown, CircleX, Info, ListX, LoaderCircle, TriangleAlert, X } from "lucide-react";
import { parseCommandLink } from "../../shared/menus-walkthroughs";
import { t } from "../lib/i18n";
import { parseMessageLinks, type NotificationItem } from "../lib/notifications";
import { api } from "../lib/rpc";
import { notifications, runNotificationLinkCommand } from "../lib/toast";

/**
 * VS Code's notification toasts and notification center (bottom right), and the
 * status bar bell that toggles the center. The model is lib/notifications.ts.
 */

function useNotifications(): typeof notifications {
  useSyncExternalStore(
    (listener) => notifications.subscribe(listener),
    () => notifications.version,
  );
  return notifications;
}

const SEVERITY_LABEL = { info: "Information", warning: "Warning", error: "Error" } as const;

function SeverityIcon({ item }: { item: NotificationItem }) {
  if (item.progress) return <LoaderCircle size={16} className="notification-icon progress codicon spin" aria-hidden />;
  const Icon = item.severity === "error" ? CircleX : item.severity === "warning" ? TriangleAlert : Info;
  return <Icon size={16} className={`notification-icon ${item.severity}`} aria-hidden />;
}

function openLink(href: string): void {
  const command = parseCommandLink(href);
  if (command) runNotificationLinkCommand(command.command, command.args);
  else void api().request.openExternal({ url: href });
}

/** The message, with its `[label](href)` links. */
function Message({ text }: { text: string }) {
  return (
    <div className="notification-message">
      {parseMessageLinks(text).map((part, index) =>
        part.href ? (
          <a
            key={index}
            href={part.href}
            className="notification-link"
            title={part.href.startsWith("command:") ? undefined : part.href}
            onClick={(event) => {
              event.preventDefault();
              openLink(part.href!);
            }}
          >
            {part.text}
          </a>
        ) : (
          <Fragment key={index}>{part.text}</Fragment>
        ),
      )}
    </div>
  );
}

function timeLabel(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

/** One notification: a toast's or a center row's content. */
function NotificationView({ item, inCenter }: { item: NotificationItem; inCenter: boolean }) {
  const footer = !!item.source || item.actions.length > 0 || inCenter;
  return (
    <>
      <div className="notification-body">
        <SeverityIcon item={item} />
        <Message text={item.message} />
        <button type="button" className="notification-close" title={t("Clear Notification")} onClick={() => notifications.close(item.id)}>
          <X size={14} />
        </button>
      </div>
      {footer && (
        <div className="notification-footer">
          <span className="notification-source">{item.source ? t("Source: {0}", item.source) : ""}</span>
          {inCenter && (
            <time className="notification-time" dateTime={new Date(item.timestamp).toISOString()} title={new Date(item.timestamp).toLocaleString()}>
              {timeLabel(item.timestamp)}
            </time>
          )}
          {item.actions.map((action, index) => (
            <button
              key={index}
              type="button"
              className={`notification-action${index === 0 ? " primary" : ""}`}
              onClick={() => notifications.choose(item.id, index)}
            >
              {action}
            </button>
          ))}
        </div>
      )}
      {item.progress && (
        <div className={`notification-bar${item.progress.percent === undefined ? " indeterminate" : ""}`}>
          <div style={item.progress.percent === undefined ? undefined : { width: `${Math.max(0, Math.min(100, item.progress.percent))}%` }} />
        </div>
      )}
    </>
  );
}

const ariaLabel = (item: NotificationItem) =>
  [`${t(SEVERITY_LABEL[item.severity])}: ${item.message}`, item.source ? t("Source: {0}", item.source) : ""].filter(Boolean).join(", ");

/** Focus goes back where it was when a notification surface took it (if it is still inside that surface). */
function restoreFocus(container: HTMLElement | null, previous: Element | null): void {
  const active = document.activeElement;
  if (active && active !== document.body && !container?.contains(active)) return;
  if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
  else (active as HTMLElement | null)?.blur?.();
}

const subscribeWindowFocus = (listener: () => void) => {
  window.addEventListener("focus", listener);
  window.addEventListener("blur", listener);
  return () => {
    window.removeEventListener("focus", listener);
    window.removeEventListener("blur", listener);
  };
};

/**
 * Toasts pause while hovered or focused, and while the window is in the background
 * (as in VS Code), and resume with the time they had left.
 */
function Toast({ item }: { item: NotificationItem }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const windowFocused = useSyncExternalStore(subscribeWindowFocus, () => document.hasFocus());
  const remaining = useRef(item.timeout);
  const paused = hovered || focused || !windowFocused;
  useEffect(() => {
    if (!item.timeout || paused) return;
    const started = Date.now();
    const timer = setTimeout(() => notifications.hideToast(item.id), remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current = Math.max(1500, remaining.current - (Date.now() - started));
    };
  }, [item.id, item.timeout, paused]);
  return (
    <div
      className={`toast notification ${item.severity}${item.progress ? " progress" : ""}`}
      role="group"
      tabIndex={0}
      aria-label={ariaLabel(item)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      <NotificationView item={item} inCenter={false} />
    </div>
  );
}

function Toasts() {
  const store = useNotifications();
  const host = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<Element | null>(null);
  const toasts = store.toasts;
  // Screen readers hear each new toast once: errors assertively, the rest politely.
  const [announced, setAnnounced] = useState<{ polite: string; assertive: string }>({ polite: "", assertive: "" });
  const seen = useRef(new Set<number>());
  useEffect(() => {
    const fresh = toasts.filter((item) => !seen.current.has(item.id));
    for (const item of fresh) seen.current.add(item.id);
    for (const id of seen.current) if (!store.get(id)) seen.current.delete(id);
    const latest = fresh.at(-1);
    if (!latest || latest.progress) return;
    const text = ariaLabel(latest);
    setAnnounced((current) => (latest.severity === "error" ? { ...current, assertive: text } : { ...current, polite: text }));
  }, [toasts, store]);

  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    const previous = previousFocus.current;
    store.hideToasts();
    requestAnimationFrame(() => restoreFocus(host.current, previous));
  };

  const target = document.getElementById("toast-host") ?? document.body;
  return createPortal(
    <>
      <div
        ref={host}
        className="notification-toasts"
        role={toasts.length ? "region" : undefined}
        aria-label={toasts.length ? t("Notification Toasts") : undefined}
        onKeyDown={onKeyDown}
        onFocus={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) previousFocus.current = event.relatedTarget as Element | null;
        }}
      >
        {toasts.map((item) => (
          <Toast key={item.id} item={item} />
        ))}
      </div>
      <div className="notification-live" aria-live="polite">
        {announced.polite}
      </div>
      <div className="notification-live" aria-live="assertive">
        {announced.assertive}
      </div>
    </>,
    target,
  );
}

function Center() {
  const store = useNotifications();
  const panel = useRef<HTMLDivElement>(null);
  const items = store.items;

  // Take focus when opened; give it back when closed.
  useEffect(() => {
    const previous = document.activeElement;
    const node = panel.current;
    (node?.querySelector<HTMLElement>(".notification-item") ?? node)?.focus();
    return () => restoreFocus(node, previous);
  }, []);

  // The focused row went (closed, action clicked): keep focus in the center.
  useEffect(() => {
    if (document.activeElement !== document.body) return;
    (panel.current?.querySelector<HTMLElement>(".notification-item") ?? panel.current)?.focus();
  }, [items]);

  // Escape hides the center wherever focus is (unless something else used the key).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector(".modal-overlay, .palette-overlay, .dialog-overlay")) return;
      event.preventDefault();
      store.hideCenter();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [store]);

  const rows = () => [...(panel.current?.querySelectorAll<HTMLElement>(".notification-item") ?? [])];
  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>(".notification-item");
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      store.hideCenter();
      return;
    }
    if (!row || row !== event.target) return;
    const list = rows();
    const index = list.indexOf(row);
    const move = (next: number) => {
      event.preventDefault();
      list[Math.max(0, Math.min(list.length - 1, next))]?.focus();
    };
    if (event.key === "ArrowDown") move(index + 1);
    else if (event.key === "ArrowUp") move(index - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(list.length - 1);
    else if (event.key === "Delete") {
      event.preventDefault();
      // Focus the next row (or the previous one) before this one goes.
      (list[index + 1] ?? list[index - 1] ?? panel.current)?.focus();
      store.close(Number(row.dataset.id));
    }
  };

  return createPortal(
    <div ref={panel} className="notifications-center" role="dialog" aria-label={t("Notifications")} tabIndex={-1} onKeyDown={onKeyDown}>
      <div className="notifications-center-header">
        <span className="notifications-center-title">{items.length ? t("Notifications") : t("No New Notifications")}</span>
        <div className="notifications-center-actions">
          <button
            type="button"
            className={`notifications-center-btn${store.doNotDisturb ? " checked" : ""}`}
            title={t("Toggle Do Not Disturb Mode")}
            aria-pressed={store.doNotDisturb}
            onClick={() => store.toggleDoNotDisturb()}
          >
            <BellOff size={15} />
          </button>
          <button
            type="button"
            className="notifications-center-btn"
            title={t("Clear All Notifications")}
            disabled={!items.length}
            onClick={() => store.clearAll()}
          >
            <ListX size={15} />
          </button>
          <button type="button" className="notifications-center-btn" title={t("Hide Notifications")} onClick={() => store.hideCenter()}>
            <ChevronDown size={15} />
          </button>
        </div>
      </div>
      {items.length > 0 && (
        <div className="notifications-list" role="list">
          {items.map((item) => (
            <div
              key={item.id}
              role="listitem"
              className={`notification-item notification ${item.severity}${item.progress ? " progress" : ""}`}
              data-id={item.id}
              tabIndex={0}
              aria-label={ariaLabel(item)}
            >
              <NotificationView item={item} inCenter />
            </div>
          ))}
        </div>
      )}
    </div>,
    document.body,
  );
}

/** Toasts and, while open, the notification center. Mounted once by the App. */
export function Notifications() {
  const store = useNotifications();
  return (
    <>
      <Toasts />
      {store.centerVisible && <Center />}
    </>
  );
}

/** The bell at the right end of the status bar. */
export function NotificationsBell() {
  const store = useNotifications();
  const unread = store.unread;
  const dnd = store.doNotDisturb;
  const title = dnd
    ? unread
      ? t("Do Not Disturb: {0} New Notifications", unread)
      : t("Do Not Disturb")
    : unread === 1
      ? t("1 New Notification")
      : unread
        ? t("{0} New Notifications", unread)
        : store.items.length
          ? t("Notifications")
          : t("No Notifications");
  const Icon = dnd ? BellOff : unread ? BellDot : Bell;
  return (
    <button
      type="button"
      className={`status-btn status-notifications${store.centerVisible ? " active" : ""}${dnd && unread ? " unread" : ""}`}
      title={title}
      aria-expanded={store.centerVisible}
      // The editor keeps focus; the center takes it when it opens.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => store.toggleCenter()}
    >
      <Icon size={13} />
    </button>
  );
}
