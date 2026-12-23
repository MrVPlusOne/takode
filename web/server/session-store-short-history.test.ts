import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileLines } from "./session-persistence-io.js";
import { SessionStore, type PersistedSession } from "./session-store.js";

const ID = "older-format";

/** A session small enough for the older saved format: finished turns in a frozen log, the rest in its JSON. */
function session(turns: number): PersistedSession {
  return {
    id: ID,
    state: { session_id: ID, backend_type: "claude-sdk", cwd: "/test" },
    messageHistory: Array.from({ length: turns }, (_, turn) => [
      { type: "user_message", content: `question ${turn}`, timestamp: turn },
      { type: "result", data: { type: "result", subtype: "success", uuid: `r${turn}` } },
    ]).flat(),
    toolResults: [["tool-1", { content: "output", is_error: false, timestamp: 1 }]],
    pendingMessages: [],
    pendingPermissions: [],
  } as unknown as PersistedSession;
}

/**
 * A frozen log that gives fewer rows than were saved. It used to be taken as the whole history, and the next
 * save after a finished turn replaced the file with what was left. Histories are not in the backups.
 */
describe("saved history that comes back short", () => {
  let dir: string;
  let log: string;
  let head: string;
  let whole: Buffer;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "short-history-"));
    log = join(dir, `${ID}.history.jsonl`);
    head = join(dir, `${ID}.json`);
    const store = new SessionStore(dir);
    await store.saveImmediate(session(3));
    // Not yet finished, so it is only in the session's JSON.
    const open = session(3);
    open.messageHistory.push({ type: "user_message", content: "newest", timestamp: 9 } as never);
    await store.saveImmediate(open);
    whole = await readFile(log);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  /** Damages the log: leaves it out entirely, or changes its text. */
  const damage = {
    empty: () => writeFile(log, ""),
    missing: () => rm(log),
    "cut short": () => writeFile(log, whole.subarray(0, Math.floor(whole.length / 2))),
    "one unreadable line": async () => writeFile(log, whole.toString().replace('"question 1"', '"question 1')),
    "without its tool results": async () => writeFile(log, whole.toString().replace(/^.*_toolResults.*\n/m, "")),
  };

  it.each(Object.keys(damage) as (keyof typeof damage)[])("is refused and left alone: %s", async (kind) => {
    await damage[kind]();
    const saved = [await readFile(log).catch(() => null), await readFile(head)];
    const store = new SessionStore(dir);
    await expect(store.load(ID)).rejects.toThrow(`the saved history of session ${ID} is incomplete`);
    await expect(store.loadForReading(ID)).rejects.toThrow("is incomplete");
    // Archiving loads the history to save it again.
    await expect(store.setArchived(ID, true)).rejects.toThrow("is incomplete");
    await store.flushAll();
    expect([await readFile(log).catch(() => null), await readFile(head)]).toEqual(saved);
    expect(vi.mocked(console.error).mock.calls.join()).toContain(log);

    // With the file back, the same store loads and saves all of it.
    await writeFile(log, whole);
    const loaded = (await store.load(ID))!;
    expect(loaded.messageHistory.map((message) => ("content" in message ? message.content : "result"))).toEqual([
      "question 0",
      "result",
      "question 1",
      "result",
      "question 2",
      "result",
      "newest",
    ]);
    loaded.messageHistory.push({ type: "result", data: { type: "result", subtype: "success", uuid: "r9" } } as never);
    await store.saveImmediate(loaded);
    expect((await new SessionStore(dir).load(ID))!.messageHistory).toEqual(loaded.messageHistory);
  });

  // Startup goes on without the history of the damaged session, and whatever that session then holds is never
  // saved: not new messages, not an edit, not archiving, not at shutdown.
  it("does not stop startup, and is never saved over", async () => {
    await writeFile(log, whole.subarray(0, 60));
    const other = { ...session(1), id: "healthy" };
    await new SessionStore(dir).saveImmediate(other);
    const saved = [await readFile(log), await readFile(head)];

    const store = new SessionStore(dir);
    const restored = await store.loadAll();
    expect(restored.map(({ id }) => id).sort()).toEqual(["healthy", ID]);
    const damaged = restored.find(({ id }) => id === ID)!;
    expect(damaged).toMatchObject({ messageHistory: [], _searchDataOnly: true });
    expect(damaged._unreadableHistory).toContain("is incomplete");
    expect(damaged.archived).toBeUndefined();
    expect(store.unreadableHistory(ID)).toBe(damaged._unreadableHistory);

    const grown = { ...damaged, messageHistory: session(2).messageHistory, _searchDataOnly: undefined };
    store.save(grown);
    await store.saveImmediate(grown);
    await store.saveHistoryEdits(grown, [0]);
    expect(await store.setArchived(ID, true)).toBe(false);
    await store.flushAll();
    expect([await readFile(log), await readFile(head)]).toEqual(saved);

    // Once it is whole and the session has its history again, it is saved as usual.
    await writeFile(log, whole);
    const loaded = (await store.load(ID))!;
    store.historyReadable(ID);
    loaded.messageHistory.push({ type: "result", data: { type: "result", subtype: "success", uuid: "r9" } } as never);
    await store.saveImmediate(loaded);
    expect((await new SessionStore(dir).load(ID))!.messageHistory).toHaveLength(8);
  });

  // A read that came back empty once, as from Bun's file stream, must not stop anything.
  it("is read again before it is refused", async () => {
    const store = new SessionStore(dir);
    vi.spyOn(store, "readFrozenLog").mockResolvedValueOnce({
      messages: [],
      toolResults: [],
      rawBytes: 0,
      fileBytes: 0,
      lines: [],
      damaged: false,
    });
    expect((await store.load(ID))!.messageHistory).toHaveLength(7);
    expect(store.readFrozenLog).toHaveBeenCalledTimes(2);
  });

  // Archived sessions start without their history, so a damaged one is noticed only when it is opened.
  it("starts an archived session as usual", async () => {
    await new SessionStore(dir).setArchived(ID, true);
    await writeFile(log, "");
    const [archived] = await new SessionStore(dir).loadAll();
    expect(archived).toMatchObject({ id: ID, _searchDataOnly: true });
    expect(archived!._unreadableHistory).toBeUndefined();
  });

  // Rows can span reads, and a character can be split between two.
  it("reads lines of any length exactly", async () => {
    const lines = ["", "short", "字".repeat(200_000), "x".repeat(256 * 1024), "", "last without a line break"];
    await writeFile(log, lines.join("\n"));
    const read: string[] = [];
    for await (const { line } of readFileLines(log)) read.push(line.toString());
    expect(read).toEqual(lines);
    await writeFile(log, "one\ntwo\n");
    const ends: unknown[] = [];
    for await (const { line, end } of readFileLines(log)) ends.push([line.toString(), end]);
    // Where each line's successor starts; half a line at the end has none.
    await writeFile(log, "one\ntwo\nthr");
    for await (const { line, end } of readFileLines(log)) ends.push([line.toString(), end]);
    expect(ends).toEqual([
      ["one", 4],
      ["two", 8],
      ["one", 4],
      ["two", 8],
      ["thr", undefined],
    ]);
  });
});
