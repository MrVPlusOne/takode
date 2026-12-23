import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { SessionStore, type PersistedSession } from "./session-store.js";
import * as codec from "./session-history-codec.js";
import * as io from "./session-persistence-io.js";

// Save cost must follow the change, not the history: twice a save that re-read or re-hashed the whole
// history froze the server once histories grew (February 2026 and October 2026). These tests check the
// work an ordinary save does by counting it, never by timing, plus the warning that names a slow save.

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "session-save-cost-"));
  roots.push(root);
  return { root, store: new SessionStore(root) };
}

function session(id: string, messageHistory: PersistedSession["messageHistory"]): PersistedSession {
  return {
    id,
    state: { session_id: id } as PersistedSession["state"],
    messageHistory,
    pendingMessages: [],
    pendingPermissions: [],
    toolResults: [],
  };
}

const result = () => ({ type: "result", data: { type: "result", subtype: "success" } }) as never;

/** Counts reads of a row's payload, so a test can tell whether a save looked at the row. */
function countReads(row: { content: string }): () => number {
  let content = row.content;
  let reads = 0;
  Object.defineProperty(row, "content", {
    enumerable: true,
    configurable: true,
    get: () => {
      reads++;
      return content;
    },
    set: (next: string) => {
      content = next;
    },
  });
  return () => reads;
}

async function head(root: string, id: string) {
  return JSON.parse(await readFile(join(root, `${id}.json`), "utf8"))._historyRef;
}

it("never re-reads saved rows of a small session on an ordinary save, and still saves explicit edits of them", async () => {
  // The small-session format keeps finished turns in an append-only log. Ordinary saves must not read,
  // copy or size them again; only saveHistoryEdits may change a saved row.
  const { root, store } = await setup();
  const value = session("small", [{ type: "user_message", content: "first request", timestamp: 1 }, result()]);
  await store.saveImmediate(value);
  const reads = countReads(value.messageHistory[0] as { content: string });

  value.messageHistory.push({ type: "user_message", content: "second request", timestamp: 2 });
  await store.saveImmediate(value);
  value.messageHistory.push(result());
  await store.saveImmediate(value);
  value.pendingMessages.push("queued");
  await store.saveImmediate(value);
  expect(reads()).toBe(0);
  expect((await new SessionStore(root).load(value.id))?.messageHistory).toEqual(value.messageHistory);

  (value.messageHistory[0] as { content: string }).content = "edited after it was saved";
  await store.saveHistoryEdits(value, [0]);
  expect(reads()).toBeGreaterThan(0);
  expect((await new SessionStore(root).load(value.id))?.messageHistory).toEqual(value.messageHistory);
});

it("hashes and writes only the new rows when one row is added to a 10,000-row history", async () => {
  // About 3 MB of finished turns uses the large-session format. Adding one row must hash a handful of
  // rows and append a few KB, however long the history is. The bounds are loose on purpose: they
  // separate "proportional to the change" from "proportional to the history" by orders of magnitude.
  const { root, store } = await setup();
  const rows: PersistedSession["messageHistory"] = [];
  for (let i = 0; i < 10_000; i++) {
    rows.push(i % 10 === 9 ? result() : { type: "user_message", content: `row ${i} ${"x".repeat(300)}`, timestamp: i });
  }
  const value = session("large", rows);
  await store.saveImmediate(value);
  const before = await head(root, value.id);
  expect(before.messageCount).toBe(10_000);

  const digests = vi.spyOn(codec, "textDigest");
  value.messageHistory.push({ type: "user_message", content: "one more row", timestamp: 10_000 });
  await store.saveImmediate(value);
  const after = await head(root, value.id);

  expect(after.generation).toBe(before.generation);
  expect(digests.mock.calls.length).toBeGreaterThan(0);
  expect(digests.mock.calls.length).toBeLessThan(20);
  expect(after.bytes - before.bytes).toBeLessThan(16 * 1024);
  expect((await new SessionStore(root).load(value.id))?.messageHistory).toEqual(value.messageHistory);
});

it("warns with the session's name and size when a save blocks the event loop, and stays quiet otherwise", async () => {
  // A save that blocks the server must name itself in the log, so a regression is found on its first
  // day. A row whose payload takes 250 ms to read makes the save's admission block that long.
  const { store } = await setup();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

  const quick = session("quick-save", [{ type: "user_message", content: "hello", timestamp: 1 }]);
  await store.saveImmediate(quick);
  await nextTurn();
  expect(warn.mock.calls.flat().join("\n")).not.toContain("Slow save");

  const slowRow = { type: "user_message", timestamp: 1 } as {
    type: "user_message";
    timestamp: number;
    content: string;
  };
  Object.defineProperty(slowRow, "content", {
    enumerable: true,
    get: () => {
      const until = performance.now() + 250;
      while (performance.now() < until) {
        /* hold the event loop */
      }
      return "slow";
    },
  });
  await store.saveImmediate(session("slow-save", [slowRow]));
  await nextTurn();
  const message = warn.mock.calls.flat().join("\n");
  expect(message).toMatch(/Slow save blocked the event loop for \d+ms: session=slow-sav, messages=1, toolResults=0/);
});

/** A history of one unfinished turn (no result yet), about 3 MB, so it uses the large-session format. */
function openTurn(rows: number): PersistedSession["messageHistory"] {
  return Array.from({ length: rows }, (_, i) => ({
    type: "user_message",
    content: `row ${i} ${"x".repeat(300)}`,
    timestamp: i,
  }));
}

it("reads only new rows and a bounded recheck window when a long unfinished turn grows", async () => {
  // Codex steers new input into a running turn, so a busy session's turn may never finish. Saves must still
  // cost the change: before, every save re-read the whole unfinished turn (about 0.3-0.5 s on a 124 MB history).
  const { root, store } = await setup();
  const value = session("open-turn", openTurn(10_000));
  await store.saveImmediate(value);
  value.messageHistory.push({ type: "user_message", content: "second save", timestamp: 10_000 });
  await store.saveImmediate(value); // reads the turn once more: everything was new to the first save

  const digests = vi.spyOn(codec, "textDigest");
  const before = await head(root, value.id);
  value.messageHistory.push({ type: "user_message", content: "third save", timestamp: 10_001 });
  await store.saveImmediate(value);
  const after = await head(root, value.id);

  // One new row, the row the last save found new, and the moving 512-row recheck window.
  expect(digests.mock.calls.length).toBeLessThan(600);
  expect(after.generation).toBe(before.generation);
  expect(after.bytes - before.bytes).toBeLessThan(16 * 1024);
  expect((await new SessionStore(root).load(value.id))?.messageHistory).toEqual(value.messageHistory);
});

it("saves edits of unfinished-turn rows: replaced rows at once, reported edits at once, unreported ones soon and at flush", async () => {
  // Reusing unfinished-turn rows trusts that a row which is still the same object is unchanged. A replaced row is a
  // new object; saveHistoryEdits reports an in-place edit; the moving recheck and flushAll catch one nobody reported.
  const { root, store } = await setup();
  const value = session("open-edits", openTurn(10_000));
  await store.saveImmediate(value);
  await store.saveImmediate(value);
  const saved = async () => (await new SessionStore(root).load(value.id))!.messageHistory as { content?: string }[];

  value.messageHistory[100] = { type: "user_message", content: "replaced", timestamp: 100 };
  await store.saveImmediate(value);
  expect((await saved())[100].content).toBe("replaced");

  (value.messageHistory[200] as { content: string }).content = "reported edit";
  await store.saveHistoryEdits(value, [200]);
  expect((await saved())[200].content).toBe("reported edit");

  // The window moves 512 rows per save, so it reaches any row of a 10,000-row turn within 20 saves.
  (value.messageHistory[5_000] as { content: string }).content = "unreported edit";
  let saves = 0;
  while ((await saved())[5_000].content !== "unreported edit" && saves < 25) {
    await store.saveImmediate(value);
    saves++;
  }
  expect(saves).toBeGreaterThan(0);
  expect(saves).toBeLessThanOrEqual(20);

  (value.messageHistory[9_000] as { content: string }).content = "edited before shutdown";
  await store.flushAll();
  expect((await saved())[9_000].content).toBe("edited before shutdown");
});

it("checks a tool-result tail for replayed duplicates without hashing every earlier preview again", async () => {
  // History ends with a tool result's preview between the tool finishing and the model's next message, so
  // nearly every tool call saves with a preview tail. Re-hashing all earlier previews then blocked the event loop
  // for 250-430 ms per save on a 124 MB session.
  const { root, store } = await setup();
  const preview = (i: number) =>
    ({
      type: "tool_result_preview",
      previews: [
        {
          tool_use_id: `tool-${i}`,
          content: `output ${i} ${"y".repeat(300)}`,
          is_error: false,
          total_size: 310,
          is_truncated: false,
        },
      ],
    }) as never;
  const rows: PersistedSession["messageHistory"] = [];
  for (let i = 0; i < 10_000; i++) rows.push(i % 10 === 9 ? result() : preview(i));
  rows.push(preview(10_000));
  const value = session("preview-tail", rows);
  await store.saveImmediate(value);
  // The first saves read rows as copies; once saved, rows are shared and their keys are remembered.
  value.messageHistory.push(preview(10_000.5));
  await store.saveImmediate(value);

  const digests = vi.spyOn(codec, "valueDigest");
  value.messageHistory.push(preview(10_001));
  await store.saveImmediate(value);
  expect(digests.mock.calls.length).toBeLessThan(20);

  // A replayed copy of an earlier preview at the tail is still left out of the saved history.
  value.messageHistory.push(preview(10_001));
  await store.saveImmediate(value);
  const loaded = (await new SessionStore(root).load(value.id))!.messageHistory;
  expect(loaded).toHaveLength(value.messageHistory.length - 1);
});

it("reads only the edited rows when finished turns of a large history are edited", async () => {
  // Every handoff or attachment of an old message used to copy and hash the whole history: 1 to 4 s on the
  // biggest leader. The large-session format replaces single rows.
  const { root, store } = await setup();
  const rows: PersistedSession["messageHistory"] = [];
  for (let i = 0; i < 10_000; i++) {
    rows.push(i % 10 === 9 ? result() : { type: "user_message", content: `row ${i} ${"x".repeat(300)}`, timestamp: i });
  }
  const value = session("edited", rows);
  await store.saveImmediate(value);
  const untouched = countReads(value.messageHistory[4_000] as { content: string });

  const digests = vi.spyOn(codec, "textDigest");
  for (const index of [3, 5_001]) (value.messageHistory[index] as { content: string }).content = `edited ${index}`;
  await store.saveHistoryEdits(value, [3, 5_001]);
  expect(untouched()).toBe(0);
  expect(digests.mock.calls.length).toBeLessThan(20);
  expect((await new SessionStore(root).load(value.id))?.messageHistory).toEqual(value.messageHistory);
});

it("writes an edit whose own save failed with the session's next save", async () => {
  // An ordinary save shares finished turns unread, so it has to be told of an edit that never reached the disk.
  const { root, store } = await setup();
  const rows: PersistedSession["messageHistory"] = [];
  for (let i = 0; i < 4_000; i++) {
    rows.push(i % 10 === 9 ? result() : { type: "user_message", content: `row ${i} ${"x".repeat(500)}`, timestamp: i });
  }
  const value = session("failed-edit", rows);
  await store.saveImmediate(value);
  (value.messageHistory[7] as { content: string }).content = "edited";
  vi.spyOn(console, "error").mockImplementation(() => {});
  const journal = (store as unknown as { historyJournal: { write: () => Promise<unknown> } }).historyJournal;
  vi.spyOn(journal, "write").mockRejectedValueOnce(new Error("disk full"));
  expect(await store.saveHistoryEdits(value, [7])).toBe(false);
  await store.saveImmediate(value);
  expect((await new SessionStore(root).load(value.id))?.messageHistory).toEqual(value.messageHistory);
});

it.each([
  ["large", 4_000],
  ["small", 100],
])("keeps an edit of a %s history reported while an earlier revert still waits to be written", async (_, count) => {
  // The waiting revert writes the rows it had when it was queued. It must leave the later edit to the edit's own
  // save: taking it as written left the old row on disk, with both saves reported as successful.
  const { root, store } = await setup();
  const rows: PersistedSession["messageHistory"] = [];
  for (let i = 0; i < count; i++) {
    rows.push(i % 10 === 9 ? result() : { type: "user_message", content: `row ${i} ${"x".repeat(500)}`, timestamp: i });
  }
  const value = session("edit-after-revert", rows);
  await store.saveImmediate(value);
  value.messageHistory.push({ type: "user_message", content: "next", timestamp: count });
  const first = store.saveImmediate(value);
  value.messageHistory.length = count - 10;
  const revert = store.saveSync(value);
  value.messageHistory[7] = { type: "user_message", content: "edited", timestamp: 7 };
  const edit = store.saveHistoryEdits(value, [7]);
  await first;
  expect(await Promise.all([revert, edit])).toEqual([true, true]);
  expect((await new SessionStore(root).load(value.id))?.messageHistory).toEqual(value.messageHistory);
});

it("keeps a reported edit when a metadata repair queued before its save is refused", async () => {
  // A repair is refused when the history froze further meanwhile. It had taken the edit along as if it wrote it.
  const { root, store } = await setup();
  const rows: PersistedSession["messageHistory"] = [];
  for (let i = 0; i < 4_000; i++) {
    rows.push(i % 10 === 9 ? result() : { type: "user_message", content: `row ${i} ${"x".repeat(500)}`, timestamp: i });
  }
  const value = session("refused-repair", rows);
  await store.saveImmediate(value);
  vi.spyOn(console, "error").mockImplementation(() => {});
  const repair = expect(store.rewriteFrozenHistoryMetadata(value, 3_990)).rejects.toThrow("repair guard failed");
  (value.messageHistory[7] as { content: string }).content = "edited";
  const edit = store.saveHistoryEdits(value, [7]);
  await repair;
  expect(await edit).toBe(true);
  expect((await new SessionStore(root).load(value.id))?.messageHistory).toEqual(value.messageHistory);
});

it("keeps a reported edit when a save of a copy loaded from disk runs before the edit's own", async () => {
  // Archiving loads the session's saved copy and writes it back. That copy does not hold the edit, so its save
  // must leave the edit to the one that does.
  const { root, store } = await setup();
  const rows: PersistedSession["messageHistory"] = [];
  for (let i = 0; i < 4_000; i++) {
    rows.push(i % 10 === 9 ? result() : { type: "user_message", content: `row ${i} ${"x".repeat(500)}`, timestamp: i });
  }
  const value = session("loaded-copy", rows);
  await store.saveImmediate(value);
  const loaded = (await new SessionStore(root).load(value.id))!;
  const first = store.saveImmediate(value);
  const copy = store.saveImmediate(loaded);
  (value.messageHistory[7] as { content: string }).content = "edited";
  const edit = store.saveHistoryEdits(value, [7]);
  await Promise.all([first, copy]);
  expect(await edit).toBe(true);
  expect((await new SessionStore(root).load(value.id))?.messageHistory).toEqual(value.messageHistory);
});

it("writes a rewrite of a large history as it was when the rewrite started", async () => {
  // A handoff changes old messages and the inbox together. A rewrite that picked up the messages changed while
  // it was reading them would save half of the handoff, and a crash right then would leave it that way.
  const { root, store } = await setup();
  const rows: PersistedSession["messageHistory"] = [];
  for (let i = 0; i < 4_000; i++) {
    rows.push(i % 10 === 9 ? result() : { type: "user_message", content: `row ${i} ${"x".repeat(500)}`, timestamp: i });
  }
  const value = session("steady-rewrite", rows);
  await store.saveImmediate(value);
  const before = structuredClone(value.messageHistory);
  const digest = codec.textDigest;
  let read = 0;
  vi.spyOn(codec, "textDigest").mockImplementation((text) => {
    // Halfway through, as if the handoff ran while the rewrite let other work run.
    if (++read === 500)
      for (const row of value.messageHistory) if (row.type === "user_message") row.content = "changed meanwhile";
    return digest(text);
  });
  await store.rewriteFrozenHistoryMetadata(value, 4_000);
  expect(read).toBeGreaterThan(500);
  expect((await new SessionStore(root).load(value.id))?.messageHistory).toEqual(before);
});

it("leaves finished turns unread when a replayed preview is left out of the saved history", async () => {
  // Reconnects replay old results; each such save used to read the whole history again.
  const { root, store } = await setup();
  const preview = {
    type: "tool_result_preview",
    previews: [{ tool_use_id: "t1", content: "out", is_error: false, total_size: 3, is_truncated: false }],
  } as never;
  const rows: PersistedSession["messageHistory"] = [preview];
  for (let i = 1; i < 4_000; i++) {
    rows.push(i % 10 === 9 ? result() : { type: "user_message", content: `row ${i} ${"x".repeat(500)}`, timestamp: i });
  }
  const value = session("replayed", rows);
  await store.saveImmediate(value);
  const untouched = countReads(value.messageHistory[100] as { content: string });
  value.messageHistory.push({ type: "user_message", content: "next", timestamp: 4_000 }, structuredClone(preview));
  await store.saveImmediate(value);
  expect(untouched()).toBe(0);
  const loaded = (await new SessionStore(root).load(value.id))!.messageHistory;
  expect(loaded).toEqual(value.messageHistory.slice(0, -1));
});

it("keeps later tool results out of a small history's log when an older message is edited", async () => {
  // The log's tool results belong to its finished turns. A result of the running turn written there would come
  // back after that turn is reverted, and push out a newer one.
  const { root, store } = await setup();
  const tool = (id: string): [string, { content: string; is_error: boolean; timestamp: number }] => [
    id,
    { content: id, is_error: false, timestamp: 1 },
  ];
  const value = session("running-tools", [{ type: "user_message", content: "first", timestamp: 1 }, result()]);
  await store.saveImmediate(value);
  value.messageHistory.push({ type: "user_message", content: "second", timestamp: 2 });
  value.toolResults = [tool("reverted")];
  (value.messageHistory[0] as { content: string }).content = "edited";
  await store.saveHistoryEdits(value, [0]);
  value.toolResults = [tool("newer")];
  await store.saveImmediate(value);
  const loaded = (await new SessionStore(root).load(value.id))!;
  expect(loaded.toolResults).toEqual(value.toolResults);
  expect(loaded.messageHistory).toEqual(value.messageHistory);
});

it.each([
  ["large", 4_000],
  ["small", 100],
])("saves what a %s history grew back to after its revert failed to save", async (_, count) => {
  // The next save sees a history as long as the saved one. It must not take the discarded messages for these.
  const { root, store } = await setup();
  const rows: PersistedSession["messageHistory"] = [];
  for (let i = 0; i < count; i++) {
    rows.push(i % 10 === 9 ? result() : { type: "user_message", content: `row ${i} ${"x".repeat(500)}`, timestamp: i });
  }
  const value = session("failed-revert", rows);
  await store.saveImmediate(value);
  vi.spyOn(console, "error").mockImplementation(() => {});
  const failed = vi.spyOn(io, "replaceSessionFile").mockRejectedValueOnce(new Error("disk full"));
  value.messageHistory.length = count - 20;
  expect(await store.saveSync(value)).toBe(false);
  expect(failed).toHaveBeenCalledTimes(1);
  for (let i = count - 20; i < count; i++)
    value.messageHistory.push(i % 10 === 9 ? result() : { type: "user_message", content: `again ${i}`, timestamp: i });
  // Also when what follows is an edit of an older message.
  await store.saveHistoryEdits(value, [3]);
  expect((await new SessionStore(root).load(value.id))?.messageHistory).toEqual(value.messageHistory);
});

it("hashes only previews of the same tool at the first tool-result tail after a restart", async () => {
  // Right after a restart no preview's key is known yet; hashing them all held the server for up to 1.5 s.
  const { root, store } = await setup();
  const preview = (tool: string, content = `output of ${tool} ${"y".repeat(500)}`) =>
    ({
      type: "tool_result_preview",
      previews: [{ tool_use_id: tool, content, is_error: false, total_size: 510, is_truncated: false }],
    }) as never;
  const rows: PersistedSession["messageHistory"] = [];
  for (let i = 0; i < 4_000; i++) rows.push(i % 10 === 9 ? result() : preview(`tool-${i}`));
  await store.saveImmediate(session("restarted", rows));

  const restarted = new SessionStore(root);
  const value = (await restarted.load("restarted"))!;
  const digests = vi.spyOn(codec, "valueDigest");
  value.messageHistory.push(preview("new-tool"), preview("tool-11"), preview("tool-12", "a second result"));
  await restarted.saveImmediate(value);
  expect(digests.mock.calls.length).toBeLessThan(10);
  // The replayed copy is left out; the new result and another result of a known tool stay.
  const loaded = (await new SessionStore(root).load("restarted"))!.messageHistory;
  expect(loaded).toEqual([...value.messageHistory.slice(0, 4_001), value.messageHistory[4_002]]);
});
