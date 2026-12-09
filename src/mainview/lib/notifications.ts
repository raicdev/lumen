/**
 * The notification center's model (VS Code's NotificationsModel): every
 * notification of the window, newest first, whether it shows as a toast, and
 * the promise of the code that raised it (an extension's showInformationMessage
 * waits for the clicked action). No DOM here: lib/toast.ts owns the instance and
 * components/NotificationCenter.tsx draws it.
 *
 * Promises resolve with the index of the clicked action, or null when the
 * notification is closed (× or Clear All), pushed out of the list, or — for one
 * without actions — when its toast goes away (nothing can be chosen later).
 * A toast that times out leaves its notification in the center: actions stay
 * clickable there.
 */

export type NotificationSeverity = "info" | "warning" | "error";

export type NotificationItem = {
  readonly id: number;
  readonly severity: NotificationSeverity;
  readonly message: string;
  /** Who raised it: the extension's name, or a Lumen area. */
  readonly source?: string;
  /** Date.now() when it arrived (a progress keeps its start time). */
  readonly timestamp: number;
  readonly actions: readonly string[];
  /** Arrived after the center was last opened. */
  readonly read: boolean;
  /** Shown as a toast right now. */
  readonly toast: boolean;
  /** How long its toast stays (ms); 0 keeps it until closed. */
  readonly timeout: number;
  /** A brief confirmation ("Copied"): gone with its toast. */
  readonly transient: boolean;
  /** Notification-located progress (window.withProgress): running, with its percentage if it reports one. */
  readonly progress?: { readonly percent?: number };
};

export type NotificationInput = {
  severity: NotificationSeverity;
  message: string;
  source?: string;
  actions?: readonly string[];
  /** Overrides the toast timeout (ms; 0 = until closed). */
  timeout?: number;
  transient?: boolean;
};

export type ProgressUpdate = { title?: string; message?: string; percent?: number; done?: boolean };

type Storage = { getItem(key: string): string | null; setItem(key: string, value: string): void };

export const NOTIFICATION_LIMIT = 100;
/** At most this many toasts at once (VS Code's three); older ones move to the center. */
export const MAX_TOASTS = 3;
export const DND_STORAGE_KEY = "lumen.notifications.doNotDisturb";

/**
 * How long a toast stays. Errors with actions stay until handled (VS Code's sticky rule);
 * other notifications with actions get longer, as the user has something to decide.
 */
export function toastTimeout(severity: NotificationSeverity, actions: number): number {
  if (actions > 0) return severity === "error" ? 0 : 15000;
  return severity === "error" ? 9000 : 6000;
}

export type MessagePart = { text: string; href?: string };

const LINK = /\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const LINK_SCHEMES = /^(https?:|mailto:|command:)/i;

/** The text and `[label](href)` links of a message (VS Code renders those links in notifications). */
export function parseMessageLinks(message: string): MessagePart[] {
  const parts: MessagePart[] = [];
  let last = 0;
  for (const match of message.matchAll(LINK)) {
    const [whole, label, href] = match;
    if (!LINK_SCHEMES.test(href!)) continue;
    if (match.index > last) parts.push({ text: message.slice(last, match.index) });
    parts.push({ text: label!, href });
    last = match.index + whole.length;
  }
  if (last < message.length || !parts.length) parts.push({ text: message.slice(last) });
  return parts;
}

export class NotificationStore {
  #items: NotificationItem[] = [];
  #resolvers = new Map<number, (value: number | null) => void>();
  /** Progress ids (window.withProgress) → their notification. */
  #progress = new Map<number, number>();
  /** Progress ids whose notification the user closed: their updates are dropped until done. */
  #closedProgress = new Set<number>();
  #progressTitles = new Map<number, string>();
  #listeners = new Set<() => void>();
  #seq = 0;
  #version = 0;
  #centerVisible = false;
  #doNotDisturb: boolean;
  #limit: number;
  #now: () => number;
  #storage: Storage | null;

  constructor(options: { limit?: number; now?: () => number; storage?: Storage | null } = {}) {
    this.#limit = options.limit ?? NOTIFICATION_LIMIT;
    this.#now = options.now ?? Date.now;
    this.#storage = options.storage ?? null;
    let stored: string | null = null;
    try {
      stored = this.#storage?.getItem(DND_STORAGE_KEY) ?? null;
    } catch {
      // storage can be unavailable
    }
    this.#doNotDisturb = stored === "true";
  }

  /* ── reading ── */

  /** Newest first. The array is replaced on every change (safe as a React snapshot). */
  get items(): readonly NotificationItem[] {
    return this.#items;
  }

  /** Visible toasts, oldest first (the newest sits nearest the status bar). */
  get toasts(): NotificationItem[] {
    return this.#items.filter((item) => item.toast).reverse();
  }

  get unread(): number {
    return this.#items.reduce((count, item) => count + (item.read ? 0 : 1), 0);
  }

  get centerVisible(): boolean {
    return this.#centerVisible;
  }

  get doNotDisturb(): boolean {
    return this.#doNotDisturb;
  }

  /** Changes with every change (a snapshot key for useSyncExternalStore). */
  get version(): number {
    return this.#version;
  }

  get(id: number): NotificationItem | undefined {
    return this.#items.find((item) => item.id === id);
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /* ── adding ── */

  /** Add a notification; `result` settles with the clicked action's index or null. */
  add(input: NotificationInput): { id: number; result: Promise<number | null> } {
    const actions = [...(input.actions ?? [])];
    const toast = this.#mayToast(input.severity);
    const item: NotificationItem = {
      id: ++this.#seq,
      severity: input.severity,
      message: input.message,
      source: input.source || undefined,
      timestamp: this.#now(),
      actions,
      read: this.#centerVisible,
      toast,
      timeout: input.timeout ?? toastTimeout(input.severity, actions.length),
      // Only a confirmation that was seen as a toast may go away with it.
      transient: !!input.transient && toast,
    };
    const result = new Promise<number | null>((resolve) => this.#resolvers.set(item.id, resolve));
    this.#items = [item, ...this.#items];
    // Nothing to choose and nothing shown: the caller has its answer now.
    if (!toast && !actions.length) this.#settle(item.id, null);
    this.#trim();
    this.#emit();
    return { id: item.id, result };
  }

  /** Notification-located progress: the first update adds it, later ones change it, `done` removes it. */
  progress(progressId: number, update: ProgressUpdate): void {
    if (update.title) this.#progressTitles.set(progressId, update.title);
    if (update.done) {
      this.#closedProgress.delete(progressId);
      this.#progressTitles.delete(progressId);
      const id = this.#progress.get(progressId);
      this.#progress.delete(progressId);
      if (id !== undefined) this.#remove(id, null);
      return;
    }
    if (this.#closedProgress.has(progressId)) return;
    const message = [this.#progressTitles.get(progressId), update.message].filter(Boolean).join(": ");
    const existing = this.#progress.get(progressId);
    const current = existing === undefined ? undefined : this.get(existing);
    if (current) {
      this.#replace(current.id, { message, progress: { percent: update.percent } });
      this.#emit();
      return;
    }
    const toast = this.#mayToast("info");
    const item: NotificationItem = {
      id: ++this.#seq,
      severity: "info",
      message,
      timestamp: this.#now(),
      actions: [],
      read: this.#centerVisible,
      toast,
      timeout: 0,
      transient: false,
      progress: { percent: update.percent },
    };
    this.#progress.set(progressId, item.id);
    this.#items = [item, ...this.#items];
    this.#trim();
    this.#emit();
  }

  /* ── user actions ── */

  /** An action was clicked: the caller gets its index and the notification goes. */
  choose(id: number, index: number): void {
    const item = this.get(id);
    if (!item || index < 0 || index >= item.actions.length) return;
    this.#remove(id, index);
  }

  /** × (or the item went away some other way): gone from toasts and center, the caller gets null. */
  close(id: number): void {
    this.#remove(id, null);
  }

  /** The toast goes (timed out, hidden); the notification stays in the center. */
  hideToast(id: number): void {
    const item = this.get(id);
    if (!item?.toast) return;
    this.#unToast(item);
    this.#emit();
  }

  hideToasts(): void {
    const shown = this.#items.filter((item) => item.toast);
    for (const item of shown) this.#unToast(item);
    if (shown.length) this.#emit();
  }

  clearAll(): void {
    if (!this.#items.length) return;
    for (const item of [...this.#items]) this.#drop(item.id, null);
    this.#emit();
  }

  /** Opening the center marks everything read and takes the toasts into it (as VS Code does). */
  showCenter(): void {
    if (this.#centerVisible) return;
    this.#centerVisible = true;
    this.#items = this.#items.map((item) => (item.read ? item : { ...item, read: true }));
    for (const item of this.#items.filter((candidate) => candidate.toast)) this.#unToast(item);
    this.#emit();
  }

  hideCenter(): void {
    if (!this.#centerVisible) return;
    this.#centerVisible = false;
    this.#emit();
  }

  toggleCenter(): void {
    if (this.#centerVisible) this.hideCenter();
    else this.showCenter();
  }

  /** Do Not Disturb: only errors pop up as toasts; the rest go quietly into the center. Remembered. */
  setDoNotDisturb(on: boolean): void {
    if (this.#doNotDisturb === on) return;
    this.#doNotDisturb = on;
    try {
      this.#storage?.setItem(DND_STORAGE_KEY, String(on));
    } catch {
      // not remembered, then
    }
    if (on) {
      for (const item of this.#items.filter((candidate) => candidate.toast && candidate.severity !== "error")) this.#unToast(item);
    }
    this.#emit();
  }

  toggleDoNotDisturb(): void {
    this.setDoNotDisturb(!this.#doNotDisturb);
  }

  /* ── internals ── */

  #mayToast(severity: NotificationSeverity): boolean {
    return !this.#centerVisible && (!this.#doNotDisturb || severity === "error");
  }

  #replace(id: number, patch: Partial<Omit<NotificationItem, "id">>): void {
    this.#items = this.#items.map((item) => (item.id === id ? { ...item, ...patch } : item));
  }

  #settle(id: number, value: number | null): void {
    const resolve = this.#resolvers.get(id);
    this.#resolvers.delete(id);
    resolve?.(value);
  }

  /** Take an item out without notifying listeners. */
  #drop(id: number, value: number | null): void {
    const index = this.#items.findIndex((item) => item.id === id);
    if (index < 0) return;
    this.#items = [...this.#items.slice(0, index), ...this.#items.slice(index + 1)];
    for (const [progressId, itemId] of this.#progress) {
      if (itemId !== id) continue;
      // Closed while running: later updates of that progress stay out of the way.
      this.#progress.delete(progressId);
      this.#closedProgress.add(progressId);
    }
    this.#settle(id, value);
  }

  #remove(id: number, value: number | null): void {
    const before = this.#items.length;
    this.#drop(id, value);
    if (this.#items.length !== before) this.#emit();
  }

  /** Keep the list bounded and at most MAX_TOASTS toasts up. */
  #trim(): void {
    while (this.#items.length > this.#limit) this.#drop(this.#items[this.#items.length - 1]!.id, null);
    for (const item of this.#items.filter((candidate) => candidate.toast).slice(MAX_TOASTS)) this.#unToast(item);
  }

  /** The toast part of hideToast, without notifying listeners. */
  #unToast(item: NotificationItem): void {
    if (item.transient) return this.#drop(item.id, null);
    this.#replace(item.id, { toast: false });
    // Nothing left to choose: the caller may go on.
    if (!item.actions.length) this.#settle(item.id, null);
  }

  #emit(): void {
    this.#version++;
    for (const listener of [...this.#listeners]) listener();
  }
}
