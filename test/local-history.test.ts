import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { handleLocalHistoryRequest, LocalHistoryStore } from "../src/main/local-history.ts";
import { LOCAL_HISTORY_SOURCE, type LocalHistoryLimits } from "../src/shared/local-history.ts";

/**
 * Local History: entries recorded on save, the merge window, pruning, the
 * size limit and a corrupt entries.json.
 *
 *   node --test test/local-history.test.ts
 */

const LIMITS: LocalHistoryLimits = { maxEntries: 50, maxFileSize: 256, mergeWindow: 10 };

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "lumen-local-history-"));
  let now = 1_000_000;
  const clock = {
    advance: (ms: number) => {
      now += ms;
    },
  };
  const store = new LocalHistoryStore(join(dir, "userData"), { now: () => now });
  const file = join(dir, "work", "a.ts");
  const write = (content: string) => {
    writeFileSync(file, content);
  };
  mkdirSync(join(dir, "work"));
  return { dir, store, file, write, clock, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

async function contents(store: LocalHistoryStore, file: string): Promise<string[]> {
  const entries = await store.list(file);
  return Promise.all(entries.map(async (entry) => (await store.read(file, entry.id))!.toString("utf8")));
}

test("a save becomes an entry: content file plus entries.json in VS Code's layout", async () => {
  const { store, file, write, cleanup } = setup();
  try {
    write("one");
    const entry = await store.add(file, { limits: LIMITS });
    assert.ok(entry);
    assert.equal(entry.source, LOCAL_HISTORY_SOURCE.saved);
    assert.match(entry.id, /^.{4}\.ts$/);

    const folder = store.folderOf(file);
    assert.deepEqual(readdirSync(folder).sort(), [entry.id, "entries.json"].sort());
    const index = JSON.parse(readFileSync(join(folder, "entries.json"), "utf8"));
    assert.equal(index.version, 1);
    assert.equal(index.resource, pathToFileURL(file).href);
    assert.deepEqual(index.entries, [{ id: entry.id, source: LOCAL_HISTORY_SOURCE.saved, timestamp: entry.timestamp }]);
    assert.equal(readFileSync(join(folder, entry.id), "utf8"), "one");
    assert.deepEqual(await contents(store, file), ["one"]);
  } finally {
    cleanup();
  }
});

test("saves within the merge window replace the last entry; later ones and other sources add one", async () => {
  const { store, file, write, clock, cleanup } = setup();
  try {
    write("v1");
    const first = await store.add(file, { limits: LIMITS });
    clock.advance(5_000);
    write("v2");
    await store.add(file, { limits: LIMITS });
    assert.deepEqual(await contents(store, file), ["v2"], "replaced within 10 s");
    assert.ok(!existsSync(join(store.folderOf(file), first!.id)), "the replaced entry's copy is removed");

    clock.advance(10_000);
    write("v3");
    await store.add(file, { limits: LIMITS });
    assert.deepEqual(await contents(store, file), ["v2", "v3"], "added after the window");

    clock.advance(1_000);
    await store.add(file, { source: "Before refactoring", limits: LIMITS });
    assert.deepEqual(
      (await store.list(file)).map((entry) => entry.source),
      [LOCAL_HISTORY_SOURCE.saved, LOCAL_HISTORY_SOURCE.saved, "Before refactoring"],
      "another source is never merged",
    );
  } finally {
    cleanup();
  }
});

test("saving unchanged content adds nothing", async () => {
  const { store, file, write, clock, cleanup } = setup();
  try {
    write("same");
    assert.ok(await store.add(file, { limits: LIMITS }));
    clock.advance(60_000);
    assert.equal(await store.add(file, { limits: LIMITS }), null);
    assert.equal((await store.list(file)).length, 1);
  } finally {
    cleanup();
  }
});

test("only maxFileEntries entries are kept, the oldest go with their copies", async () => {
  const { store, file, write, clock, cleanup } = setup();
  try {
    for (let i = 1; i <= 5; i++) {
      write(`v${i}`);
      await store.add(file, { limits: { ...LIMITS, maxEntries: 3 } });
      clock.advance(60_000);
    }
    assert.deepEqual(await contents(store, file), ["v3", "v4", "v5"]);
    assert.equal(readdirSync(store.folderOf(file)).length, 4, "three copies and entries.json");
  } finally {
    cleanup();
  }
});

test("files larger than maxFileSize are not recorded", async () => {
  const { store, file, write, cleanup } = setup();
  try {
    write("x".repeat(2048));
    assert.equal(await store.add(file, { limits: { ...LIMITS, maxFileSize: 1 } }), null);
    assert.ok(await store.add(file, { limits: { ...LIMITS, maxFileSize: 2 } }));
  } finally {
    cleanup();
  }
});

test("a corrupt entries.json is rebuilt from the stored copies", async () => {
  const { store, file, write, clock, cleanup } = setup();
  try {
    write("v1");
    await store.add(file, { limits: LIMITS });
    clock.advance(60_000);
    write("v2");
    await store.add(file, { limits: LIMITS });
    const index = join(store.folderOf(file), "entries.json");
    writeFileSync(index, "{ not json");

    const warn = console.warn;
    console.warn = () => {};
    try {
      const recovered = await store.list(file);
      assert.equal(recovered.length, 2, "both copies are still listed");
      assert.ok(recovered.every((entry) => entry.source === LOCAL_HISTORY_SOURCE.saved));
      assert.deepEqual((await contents(store, file)).sort(), ["v1", "v2"]);

      clock.advance(60_000);
      write("v3");
      assert.ok(await store.add(file, { limits: LIMITS }));
    } finally {
      console.warn = warn;
    }
    const rewritten = JSON.parse(readFileSync(index, "utf8"));
    assert.equal(rewritten.entries.length, 3, "the next entry writes a valid index again");
  } finally {
    cleanup();
  }
});

test("entries with bad fields are dropped, and an index of another file is not touched", async () => {
  const { store, file, write, cleanup } = setup();
  try {
    write("v1");
    const entry = (await store.add(file, { limits: LIMITS }))!;
    const index = join(store.folderOf(file), "entries.json");
    const parsed = JSON.parse(readFileSync(index, "utf8"));
    parsed.entries.push({ id: "../../evil", source: "x", timestamp: 1 }, { id: "ok.ts" }, null);
    writeFileSync(index, JSON.stringify(parsed));
    assert.deepEqual(
      (await store.list(file)).map((candidate) => candidate.id),
      [entry.id],
    );
    assert.equal(await store.read(file, "../../evil"), null);

    writeFileSync(index, JSON.stringify({ ...parsed, resource: pathToFileURL(join(file, "..", "other.ts")).href }));
    assert.deepEqual(await store.list(file), [], "a hash collision is not mistaken for this file's history");
  } finally {
    cleanup();
  }
});

test("restore writes the entry back (even for a deleted file) and records File Restored", async () => {
  const { store, file, write, clock, cleanup } = setup();
  try {
    write("old");
    const old = (await store.add(file, { limits: LIMITS }))!;
    clock.advance(60_000);
    write("new");
    await store.add(file, { limits: LIMITS });
    rmSync(file);

    clock.advance(60_000);
    assert.equal(await store.restore(file, old.id, LIMITS), true);
    assert.equal(readFileSync(file, "utf8"), "old");
    const entries = await store.list(file);
    assert.equal(entries.at(-1)?.source, LOCAL_HISTORY_SOURCE.restored);
    assert.equal(await store.restore(file, "missing.ts", LIMITS), false);
  } finally {
    cleanup();
  }
});

test("rename, delete, delete all and the list of files", async () => {
  const { store, file, write, clock, cleanup } = setup();
  try {
    write("v1");
    const first = (await store.add(file, { limits: LIMITS }))!;
    clock.advance(60_000);
    write("v2");
    const second = (await store.add(file, { limits: LIMITS }))!;

    assert.equal(await store.rename(file, first.id, "  Known good  "), true);
    assert.equal((await store.list(file))[0]?.sourceDescription, "Known good");
    assert.equal(await store.rename(file, first.id, ""), true);
    assert.equal((await store.list(file))[0]?.sourceDescription, undefined);

    const files = await store.files();
    assert.equal(files.length, 1);
    assert.equal(files[0]!.path.toLowerCase(), file.toLowerCase());
    assert.equal(files[0]!.entries, 2);
    assert.equal(files[0]!.timestamp, second.timestamp);

    assert.equal(await store.delete(file, first.id), true);
    assert.deepEqual(await contents(store, file), ["v2"]);
    assert.equal(await store.delete(file, second.id), true);
    assert.ok(!existsSync(store.folderOf(file)), "the folder goes with the last entry");

    write("v3");
    await store.add(file, { limits: LIMITS });
    await store.deleteAll();
    assert.deepEqual(await store.files(), []);
    assert.deepEqual(await store.list(file), []);
  } finally {
    cleanup();
  }
});

test("renaming a file or its folder moves its history", async () => {
  const { dir, store, file, write, cleanup } = setup();
  try {
    write("v1");
    await store.add(file, { limits: LIMITS });

    const renamed = join(dir, "work", "b.ts");
    await store.move(file, renamed);
    assert.deepEqual(await store.list(file), []);
    assert.deepEqual(await contents(store, renamed), ["v1"]);

    const moved = join(dir, "moved", "b.ts");
    await store.move(join(dir, "work"), join(dir, "moved"));
    assert.deepEqual(await contents(store, moved), ["v1"]);
  } finally {
    cleanup();
  }
});

test("quick saves one after another all land in the index", async () => {
  const { store, file, write, clock, cleanup } = setup();
  try {
    const pending: Promise<unknown>[] = [];
    for (let i = 0; i < 5; i++) {
      write(`v${i}`);
      pending.push(store.add(file, { source: `s${i}`, limits: LIMITS }));
      clock.advance(1);
    }
    await Promise.all(pending);
    assert.equal((await store.list(file)).length, 5);
  } finally {
    cleanup();
  }
});

test("requests from the window answer errors instead of throwing, and decode entries", async () => {
  const { store, file, write, cleanup } = setup();
  try {
    assert.deepEqual(
      await handleLocalHistoryRequest(store, { op: "add", path: join(file, "..", "missing.ts"), limits: LIMITS }).then((response) => response.ok),
      false,
    );
    writeFileSync(file, Buffer.from([0xef, 0xbb, 0xbf, 0x68, 0x69]));
    const added = await handleLocalHistoryRequest(store, { op: "add", path: file, limits: LIMITS });
    assert.ok(added.ok && added.entry);
    const read = await handleLocalHistoryRequest(store, { op: "read", path: file, id: added.entry.id });
    assert.equal(read.content, "hi");
    write("changed");
    assert.equal((await handleLocalHistoryRequest(store, { op: "read", path: file, id: "nope.ts" })).ok, false);
  } finally {
    cleanup();
  }
});

if (process.platform === "win32") {
  test("on Windows a path in another case is the same file", async () => {
    const { store, file, write, cleanup } = setup();
    try {
      write("v1");
      await store.add(file, { limits: LIMITS });
      assert.equal((await store.list(file.toUpperCase())).length, 1);
    } finally {
      cleanup();
    }
  });
}
