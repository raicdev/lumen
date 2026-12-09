import { test } from "node:test";
import assert from "node:assert/strict";
import { DND_STORAGE_KEY, MAX_TOASTS, NotificationStore, parseMessageLinks, toastTimeout } from "../src/mainview/lib/notifications.ts";

/**
 * The notification center's model: history, toasts, the callers' promises, Do Not Disturb.
 *
 *   node --test test/notifications.test.ts
 */

const settled = async (promise: Promise<unknown>) => {
  let done = false;
  void promise.then(() => (done = true));
  await new Promise((resolve) => setImmediate(resolve));
  return done;
};

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value), data };
}

test("notifications are kept newest first with severity, source, time and actions", () => {
  let now = 1000;
  const store = new NotificationStore({ now: () => now });
  store.add({ severity: "info", message: "first" });
  now = 2000;
  store.add({ severity: "error", message: "second", source: "My Extension", actions: ["Retry"] });
  const [newest, oldest] = store.items;
  assert.equal(newest!.message, "second");
  assert.equal(newest!.severity, "error");
  assert.equal(newest!.source, "My Extension");
  assert.equal(newest!.timestamp, 2000);
  assert.deepEqual(newest!.actions, ["Retry"]);
  assert.equal(oldest!.message, "first");
  assert.equal(store.unread, 2);
  // Toasts: oldest first, the newest nearest the status bar.
  assert.deepEqual(
    store.toasts.map((item) => item.message),
    ["first", "second"],
  );
});

test("a timed-out toast stays in the center and its actions still answer the caller", async () => {
  const store = new NotificationStore();
  const { id, result } = store.add({ severity: "info", message: "Reload?", actions: ["Reload", "Later"] });
  store.hideToast(id);
  assert.equal(store.get(id)?.toast, false);
  assert.equal(store.items.length, 1);
  assert.equal(await settled(result), false, "still waiting for a choice");
  store.choose(id, 1);
  assert.equal(await result, 1);
  assert.equal(store.items.length, 0, "a chosen notification goes");
});

test("closing resolves null; one without actions resolves when its toast goes but stays listed", async () => {
  const store = new NotificationStore();
  const withActions = store.add({ severity: "warning", message: "a", actions: ["Do"] });
  store.close(withActions.id);
  assert.equal(await withActions.result, null);
  assert.equal(store.get(withActions.id), undefined);

  const plain = store.add({ severity: "info", message: "b" });
  assert.equal(await settled(plain.result), false);
  store.hideToast(plain.id);
  assert.equal(await plain.result, null);
  assert.ok(store.get(plain.id), "kept in the center");
});

test("Clear All resolves every pending promise", async () => {
  const store = new NotificationStore();
  const a = store.add({ severity: "info", message: "a", actions: ["x"] });
  const b = store.add({ severity: "error", message: "b", actions: ["y"] });
  store.clearAll();
  assert.deepEqual(await Promise.all([a.result, b.result]), [null, null]);
  assert.equal(store.items.length, 0);
});

test("the list is bounded; pushed-out notifications resolve null", async () => {
  const store = new NotificationStore({ limit: 3 });
  const first = store.add({ severity: "info", message: "0", actions: ["x"] });
  for (let i = 1; i <= 3; i++) store.add({ severity: "info", message: String(i) });
  assert.deepEqual(
    store.items.map((item) => item.message),
    ["3", "2", "1"],
  );
  assert.equal(await first.result, null);
});

test(`at most ${MAX_TOASTS} toasts at once; older ones move to the center`, () => {
  const store = new NotificationStore();
  for (let i = 0; i < MAX_TOASTS + 2; i++) store.add({ severity: "info", message: String(i) });
  assert.equal(store.toasts.length, MAX_TOASTS);
  assert.deepEqual(
    store.toasts.map((item) => item.message),
    ["2", "3", "4"],
  );
  assert.equal(store.items.length, MAX_TOASTS + 2);
});

test("opening the center marks everything read and hides the toasts; new ones go straight into it", () => {
  const store = new NotificationStore();
  store.add({ severity: "info", message: "a" });
  store.add({ severity: "error", message: "b" });
  store.showCenter();
  assert.equal(store.unread, 0);
  assert.equal(store.toasts.length, 0);
  store.add({ severity: "error", message: "c" });
  assert.equal(store.toasts.length, 0);
  assert.equal(store.unread, 0);
  store.hideCenter();
  store.add({ severity: "info", message: "d" });
  assert.equal(store.unread, 1);
  store.toggleCenter();
  assert.equal(store.centerVisible, true);
});

test("Do Not Disturb: only errors pop up, the rest go quietly into the center; it is remembered", async () => {
  const storage = memoryStorage();
  const store = new NotificationStore({ storage });
  const shown = store.add({ severity: "info", message: "before" });
  store.toggleDoNotDisturb();
  assert.equal(store.doNotDisturb, true);
  assert.equal(storage.data.get(DND_STORAGE_KEY), "true");
  assert.equal(store.get(shown.id)?.toast, false, "showing toasts go too");
  const quiet = store.add({ severity: "warning", message: "quiet" });
  const loud = store.add({ severity: "error", message: "loud" });
  assert.equal(store.get(quiet.id)?.toast, false);
  assert.equal(store.get(loud.id)?.toast, true);
  assert.equal(store.get(quiet.id)?.read, false, "still counted as new");
  assert.equal(await quiet.result, null, "nothing to choose: answered at once");

  const again = new NotificationStore({ storage });
  assert.equal(again.doNotDisturb, true);
  again.setDoNotDisturb(false);
  assert.equal(storage.data.get(DND_STORAGE_KEY), "false");
});

test("brief confirmations leave with their toast, unless they never showed", () => {
  const store = new NotificationStore();
  const copied = store.add({ severity: "info", message: "Copied", transient: true });
  store.hideToast(copied.id);
  assert.equal(store.get(copied.id), undefined);

  store.setDoNotDisturb(true);
  const quiet = store.add({ severity: "info", message: "Saved", transient: true });
  assert.equal(store.get(quiet.id)?.transient, false);
});

test("hideToasts hides every toast and keeps the notifications", () => {
  const store = new NotificationStore();
  store.add({ severity: "info", message: "a" });
  store.add({ severity: "error", message: "b", actions: ["x"] });
  store.hideToasts();
  assert.equal(store.toasts.length, 0);
  assert.equal(store.items.length, 2);
});

test("progress notifications update in place and go when done; a closed one stays closed", () => {
  const store = new NotificationStore();
  store.progress(7, { title: "Indexing" });
  assert.equal(store.items.length, 1);
  assert.equal(store.items[0]!.message, "Indexing");
  assert.equal(store.items[0]!.toast, true);
  assert.equal(store.items[0]!.timeout, 0, "stays until done");
  store.progress(7, { message: "src", percent: 40 });
  assert.equal(store.items.length, 1);
  assert.equal(store.items[0]!.message, "Indexing: src");
  assert.deepEqual(store.items[0]!.progress, { percent: 40 });
  store.progress(7, { done: true });
  assert.equal(store.items.length, 0);

  store.progress(8, { title: "Building" });
  store.close(store.items[0]!.id);
  store.progress(8, { message: "still going" });
  assert.equal(store.items.length, 0);
  store.progress(8, { done: true });
  store.progress(8, { title: "Building again" });
  assert.equal(store.items.length, 1);
});

test("listeners hear about changes and the version moves", () => {
  const store = new NotificationStore();
  let calls = 0;
  const off = store.subscribe(() => calls++);
  const before = store.version;
  const { id } = store.add({ severity: "info", message: "x" });
  store.hideToast(id);
  store.close(id);
  assert.equal(calls, 3);
  assert.ok(store.version > before);
  off();
  store.add({ severity: "info", message: "y" });
  assert.equal(calls, 3);
});

test("toast timeouts: errors with actions are sticky, others time out", () => {
  assert.equal(toastTimeout("error", 1), 0);
  assert.ok(toastTimeout("info", 1) > toastTimeout("info", 0));
  assert.ok(toastTimeout("error", 0) > toastTimeout("info", 0));
});

test("messages render [label](href) links of known schemes", () => {
  assert.deepEqual(parseMessageLinks("plain"), [{ text: "plain" }]);
  assert.deepEqual(parseMessageLinks("See [the docs](https://example.com/a) or [run](command:foo.bar?%5B1%5D)."), [
    { text: "See " },
    { text: "the docs", href: "https://example.com/a" },
    { text: " or " },
    { text: "run", href: "command:foo.bar?%5B1%5D" },
    { text: "." },
  ]);
  assert.deepEqual(parseMessageLinks("[x](javascript:alert(1))"), [{ text: "[x](javascript:alert(1))" }]);
  assert.deepEqual(parseMessageLinks(""), [{ text: "" }]);
});
