/**
 * A smaller session is saved in two files: a log of its finished turns, added to as turns finish, and a
 * JSON file with the rest that says how much of the log counts. The process can die at any byte of a save.
 * Whatever it leaves, everything a save confirmed before must be there after the restart, and still be
 * there after the saves that follow. The tests cut a real save short at each interesting byte.
 */
import { cp, mkdtemp, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as io from "./session-persistence-io.js";
import { SessionStore, type PersistedSession } from "./session-store.js";

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function folder() {
  const root = await mkdtemp(join(tmpdir(), "session-crash-"));
  roots.push(root);
  return root;
}

type Message = PersistedSession["messageHistory"][number];
const ID = "crashed";
const user = (content: string): Message => ({ type: "user_message", id: content, content, timestamp: 1 });
const result = (uuid: string) => ({ type: "result", data: { type: "result", subtype: "success", uuid } }) as never;
const preview = (id: string, content = `out ${id}`): Message =>
  ({
    type: "tool_result_preview",
    previews: [{ tool_use_id: id, content, is_error: false, total_size: content.length, is_truncated: false }],
  }) as never;
const tool = (id: string): NonNullable<PersistedSession["toolResults"]>[number] => [
  id,
  { content: `full ${id}`, is_error: false, timestamp: 1 },
];
const session = (messageHistory: Message[], toolResults: PersistedSession["toolResults"] = []): PersistedSession => ({
  id: ID,
  state: { session_id: ID } as PersistedSession["state"],
  messageHistory,
  pendingMessages: [],
  pendingPermissions: [],
  toolResults,
});

const logOf = (root: string) => join(root, `${ID}.history.jsonl`);
const jsonOf = (root: string) => join(root, `${ID}.json`);

/** `known` in the same order inside `all`, by content. */
function expectHolds(all: readonly unknown[], known: readonly unknown[]) {
  const texts = all.map((entry) => JSON.stringify(entry));
  let from = 0;
  for (const entry of known) {
    const at = texts.indexOf(JSON.stringify(entry), from);
    expect(at, `missing ${JSON.stringify(entry)}`).toBeGreaterThanOrEqual(0);
    from = at + 1;
  }
}

/** Every line start and end of the bytes after `from`, their neighbours, and the middle of each line. */
function cuts(log: Buffer, from: number): number[] {
  const at = new Set([from, log.length]);
  for (let start = from; start < log.length; ) {
    const end = log.indexOf(10, start) + 1;
    for (const cut of [start + 1, Math.floor((start + end) / 2), end - 1, end]) at.add(cut);
    start = end;
  }
  return [...at].filter((cut) => cut <= log.length).sort((a, b) => a - b);
}

describe("a process that dies while a finished turn is added to the log", () => {
  it.each<[string, Message[], NonNullable<PersistedSession["toolResults"]>, Message[]]>([
    ["a plain turn", [user("second"), preview("t2")], [tool("t2")], []],
    ["a turn that grew since its last save", [user("second"), preview("t2")], [tool("t2")], [user("third")]],
    // The save left the replayed preview out; the finished turn puts it in the log again, so the rows no longer
    // line up. Counting them dropped the preview after it for good.
    ["a turn with a replayed result", [preview("t1"), preview("t2")], [tool("t2")], []],
  ])("keeps every confirmed message of %s", async (_name, confirmed, tools, unconfirmed) => {
    const root = await folder();
    const value = session([user("first"), preview("t1"), result("r1")], [tool("t1")]);
    const store = new SessionStore(root);
    await store.saveImmediate(value);
    value.messageHistory.push(...confirmed);
    value.toolResults!.push(...tools);
    await store.saveImmediate(value);
    const saved = (await new SessionStore(root).load(ID))!;
    const [hot, logSize] = [await readFile(jsonOf(root)), (await readFile(logOf(root))).length];

    value.messageHistory.push(...unconfirmed, result("r2"));
    await store.saveImmediate(value);
    const whole = await readFile(logOf(root));
    expect(whole.length).toBeGreaterThan(logSize);

    for (const cut of cuts(whole, logSize)) {
      const crashed = await folder();
      await writeFile(jsonOf(crashed), hot);
      await writeFile(logOf(crashed), whole.subarray(0, cut));

      const restarted = new SessionStore(crashed);
      const loaded = (await restarted.load(ID))!;
      expectHolds(loaded.messageHistory, saved.messageHistory);
      expect(new Map(loaded.toolResults)).toEqual(new Map(value.toolResults));

      // The session goes on: its next turn ends up right after what is counted on.
      loaded.messageHistory.push(user("after"), result("r3"));
      loaded.toolResults!.push(tool("t3"));
      await restarted.saveImmediate(loaded);
      const later = (await new SessionStore(crashed).load(ID))!;
      expect(later.messageHistory).toEqual(loaded.messageHistory);
      expect(later.toolResults).toEqual(loaded.toolResults);
    }
  });

  it("takes the finished turn when all of it was written, though the save was never confirmed", async () => {
    const root = await folder();
    const store = new SessionStore(root);
    const value = session([user("first"), result("r1")]);
    await store.saveImmediate(value);
    value.messageHistory.push(user("second"));
    await store.saveImmediate(value);
    const hot = await readFile(jsonOf(root));
    value.messageHistory.push(result("r2"));
    await store.saveImmediate(value);
    await writeFile(jsonOf(root), hot);
    expect((await new SessionStore(root).load(ID))!.messageHistory).toEqual(value.messageHistory);
  });

  it("does not bring back a message that was reverted after the restart", async () => {
    // The interrupted append left the message in the log. The save after the revert must take it away, or the
    // next restart would find it there and take it for the newest.
    const root = await folder();
    const store = new SessionStore(root);
    const value = session([user("first"), result("r1"), user("kept"), user("reverted"), user("reverted too")]);
    await store.saveImmediate(value);
    const hot = await readFile(jsonOf(root));
    const size = (await readFile(logOf(root))).length;
    value.messageHistory.push(result("r2"));
    await store.saveImmediate(value);
    await writeFile(jsonOf(root), hot);
    const log = await readFile(logOf(root), "utf8");
    await truncate(logOf(root), Buffer.byteLength(log.slice(0, log.indexOf("reverted too"))));
    expect((await readFile(logOf(root))).length).toBeGreaterThan(size);

    const restarted = new SessionStore(root);
    const loaded = (await restarted.load(ID))!;
    expect(loaded.messageHistory).toHaveLength(5);
    loaded.messageHistory = loaded.messageHistory.slice(0, 3);
    await restarted.saveImmediate(loaded);
    expect((await new SessionStore(root).load(ID))!.messageHistory).toEqual(loaded.messageHistory);
  });
});

it.each([
  "edit",
  "repair",
  "revert",
] as const)("leaves the old or the new history whole when the process dies between the files of a %s", async (kind) => {
  const root = await folder();
  const store = new SessionStore(root);
  const value = session([user("first"), result("r1"), user("second"), result("r2"), user("open")], [tool("t1")]);
  await store.saveImmediate(value);
  const before = (await new SessionStore(root).load(ID))!;

  const states: string[] = [];
  const keep = async () => {
    const copy = await folder();
    await cp(root, copy, { recursive: true });
    states.push(copy);
  };
  const { replaceSessionFile, writeFrozenHistory } = io;
  vi.spyOn(io, "replaceSessionFile").mockImplementation(async (...args) => {
    await keep();
    await replaceSessionFile(...args);
    await keep();
  });
  vi.spyOn(io, "writeFrozenHistory").mockImplementation(async (...args) => {
    const size = await writeFrozenHistory(...args);
    await keep();
    return size;
  });
  // The inbox and the message change together, so half of the save would tell two different stories.
  value.notifications = [{ id: "n-1", messageId: "first" }] as never;
  (value.messageHistory[0] as { content: string }).content = "changed";
  if (kind === "edit") expect(await store.saveHistoryEdits(value, [0])).toBe(true);
  else if (kind === "repair") await store.rewriteFrozenHistoryMetadata(value, 4);
  else {
    value.messageHistory = value.messageHistory.slice(0, 2);
    await store.saveImmediate(value);
  }
  vi.restoreAllMocks();

  expect(states.length).toBeGreaterThan(2);
  for (const state of states) {
    const loaded = (await new SessionStore(state).load(ID))!;
    const changed = (loaded.notifications?.length ?? 0) > 0;
    expect(loaded.messageHistory).toEqual(changed ? value.messageHistory : before.messageHistory);
    expect(loaded.toolResults).toEqual(value.toolResults);
  }
});

describe("two files that do not match, as older servers could leave them", () => {
  /** Saves `value`, then hands its two files to `change` to leave them as an older server would have. */
  async function files(value: PersistedSession, change: (hot: PersistedSession, log: string[]) => void) {
    const root = await folder();
    await new SessionStore(root).saveImmediate(value);
    const hot = JSON.parse(await readFile(jsonOf(root), "utf8")) as PersistedSession;
    const log = (await readFile(logOf(root), "utf8")).trimEnd().split("\n");
    change(hot, log);
    await writeFile(jsonOf(root), JSON.stringify(hot));
    await writeFile(logOf(root), `${log.join("\n")}\n`);
    return root;
  }

  /** What the session holds after it was loaded, had one more turn and was loaded again. */
  async function afterNextTurn(root: string) {
    const store = new SessionStore(root);
    const loaded = (await store.load(ID))!;
    const live = { ...loaded, toolResults: [...new Map(loaded.toolResults)] };
    live.messageHistory.push(user("after"), result("after"));
    live.toolResults.push(tool("after"));
    await store.saveImmediate(live);
    const later = (await new SessionStore(root).load(ID))!;
    expect(later.messageHistory).toEqual(live.messageHistory);
    return { loaded, later };
  }

  it("keeps a tool result that counts after one that no longer does", async () => {
    // The first result was removed without the log being written again; the count then stood for the wrong one.
    const root = await files(session([user("a"), result("r1")], [tool("gone"), tool("kept")]), (hot) => {
      hot._frozenToolResultCount = 1;
    });
    const { later } = await afterNextTurn(root);
    expect(later.toolResults!.map(([id]) => id)).toEqual(expect.arrayContaining(["kept", "after"]));
  });

  it("keeps the newer version of a tool result the log holds twice", async () => {
    const newer = tool("again");
    newer[1] = { ...newer[1], content: "newer" };
    const root = await files(session([user("a"), result("r1")], [tool("again"), newer]), (hot) => {
      hot._frozenToolResultCount = 1;
    });
    const { later } = await afterNextTurn(root);
    expect(new Map(later.toolResults).get("again")!.content).toBe("newer");
  });

  it("saves the next result when the log holds one twice", async () => {
    const root = await files(session([user("a"), result("r1")], [tool("twice"), tool("twice")]), () => {});
    const { later } = await afterNextTurn(root);
    expect(later.toolResults!.map(([id]) => id)).toEqual(["twice", "after"]);
  });

  it("does not repeat messages when a line in the middle of the log is damaged", async () => {
    const root = await files(session([user("a"), result("r1"), user("b"), result("r2")]), (hot, log) => {
      hot._frozenCount = 2;
      hot.messageHistory = [user("b")];
      log[2] = "damaged";
    });
    const { later } = await afterNextTurn(root);
    expect(later.messageHistory).toEqual([user("a"), user("b"), result("r2"), user("after"), result("after")]);
  });

  it("saves what an assistant message gains after its turn's append was interrupted", async () => {
    // The message is whole in the log, but its turn never ended. Counted as finished, it could not change again.
    const assistant = (text: string): Message =>
      ({
        type: "assistant",
        message: { id: "a-1", content: [{ type: "text", text }] },
        parent_tool_use_id: null,
      }) as never;
    const root = await files(session([user("a"), result("r1"), assistant("half"), result("r2")]), (hot, log) => {
      hot._frozenCount = 2;
      hot.messageHistory = [assistant("half")];
      log.pop();
    });
    const store = new SessionStore(root);
    const loaded = (await store.load(ID))!;
    loaded.messageHistory[2] = assistant("half and the rest");
    loaded.messageHistory.push(result("r2"));
    await store.saveImmediate(loaded);
    expect((await new SessionStore(root).load(ID))!.messageHistory).toEqual(loaded.messageHistory);
  });

  it("takes the finished version of a message that was still growing at its last save", async () => {
    const assistant = (text: string): Message =>
      ({
        type: "assistant",
        message: { id: "a-1", content: [{ type: "text", text }] },
        parent_tool_use_id: null,
      }) as never;
    const root = await files(session([user("a"), result("r1"), assistant("all of it"), result("r2")]), (hot) => {
      hot._frozenCount = 2;
      hot.messageHistory = [assistant("all")];
    });
    const { loaded } = await afterNextTurn(root);
    expect(loaded.messageHistory[2]).toEqual(assistant("all of it"));
  });

  it("saves the message after a replayed result an interrupted append left behind", async () => {
    const root = await files(session([preview("t1"), result("r1")], [tool("t1")]), (_hot, log) => {
      log.push(JSON.stringify(preview("t1")));
    });
    const store = new SessionStore(root);
    const loaded = (await store.load(ID))!;
    loaded.messageHistory.push(user("next"));
    await store.saveImmediate(loaded);
    const later = (await new SessionStore(root).load(ID))!;
    expect(later.messageHistory).toEqual([preview("t1"), result("r1"), user("next")]);
  });

  it("keeps the old history until the new one is whole when a store saves a session it never loaded", async () => {
    const root = await folder();
    const value = session([user("a"), result("r1"), user("b"), result("r2")]);
    await new SessionStore(root).saveImmediate(value);
    const { writeFrozenHistory } = io;
    vi.spyOn(io, "writeFrozenHistory").mockImplementation(async (...args) => {
      await writeFrozenHistory(...args);
      throw new Error("died here");
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const shorter = session(value.messageHistory.slice(0, 2));
    await expect(new SessionStore(root).saveImmediate(shorter)).rejects.toThrow("died here");
    expect((await new SessionStore(root).load(ID))!.messageHistory).toEqual(shorter.messageHistory);
  });
});

describe("changing a session's saved copy", () => {
  it("archives the newest state when the save before it failed", async () => {
    // Archiving used to load the file from before the failed save, save that, and clear the failure.
    const root = await folder();
    const store = new SessionStore(root);
    const value = session([user("first"), result("r1")]);
    await store.saveImmediate(value);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(io, "replaceSessionFile").mockRejectedValueOnce(new Error("disk full"));
    value.messageHistory.push(user("newest"));
    store.save(value);
    expect(await store.setArchived(ID, true)).toBe(true);
    const archived = (await new SessionStore(root).load(ID))!;
    expect(archived.archived).toBe(true);
    expect(archived.messageHistory).toEqual(value.messageHistory);
    await store.flushAll();
  });

  it("still notices a revert after the saved copy of an unloaded session was changed", async () => {
    // Its placeholder has no messages. Counting from there, a revert looked like growth and the old turn stayed.
    const root = await folder();
    await new SessionStore(root).saveImmediate(session([user("a"), result("r1"), user("old"), result("old")]));
    const store = new SessionStore(root);
    await store.saveImmediate({ ...session([]), _searchDataOnly: true } as PersistedSession);
    await store.updateSaved(ID, () => {});
    const live = (await store.load(ID))!;
    live.messageHistory = live.messageHistory.slice(0, 2);
    store.save(live);
    live.messageHistory.push(user("new"), result("new"));
    await store.saveImmediate(live);
    expect((await new SessionStore(root).load(ID))!.messageHistory).toEqual(live.messageHistory);
  });

  it("keeps the newest unsaved state when a repair of the older saved one fails too", async () => {
    const root = await folder();
    const store = new SessionStore(root);
    const value = session([user("first"), result("r1")]);
    await store.saveImmediate(value);
    const hot = JSON.parse(await readFile(jsonOf(root), "utf8"));
    // Not an event a browser gets again, so loading the session takes it out and saves that.
    hot.eventBuffer = [{ seq: 1, message: { type: "session_init" } }];
    await writeFile(jsonOf(root), JSON.stringify(hot));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = vi.spyOn(io, "replaceSessionFile").mockRejectedValue(new Error("disk full"));
    value.pendingMessages = ["newest"];
    expect(await store.saveSync(value)).toBe(false);
    await store.load(ID).catch(() => {});
    failing.mockRestore();
    expect(await store.setArchived(ID, true)).toBe(true);
    expect((await new SessionStore(root).load(ID))!.pendingMessages).toEqual(["newest"]);
  });

  it("says so, and stays unsaved, when the newest state still cannot be saved", async () => {
    const root = await folder();
    const store = new SessionStore(root);
    const value = session([user("first"), result("r1")]);
    await store.saveImmediate(value);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(io, "replaceSessionFile").mockRejectedValue(new Error("disk full"));
    value.pendingMessages = ["owned"];
    store.save(value);
    await expect(store.setArchived(ID, true)).rejects.toThrow("disk full");
    await expect(store.flushAll()).rejects.toThrow(`hot:${ID}`);
  });

  it("changes what was saved last, also while a newer save is waiting", async () => {
    // Loading a copy, changing it and saving it as separate steps wrote the older copy over the newer save.
    const root = await folder();
    const store = new SessionStore(root);
    const value = session([user("first"), result("r1")]);
    await store.saveImmediate(value);
    const change = store.updateSaved(ID, (saved) => {
      saved.keywords = ["found"];
    });
    value.pendingMessages = ["newer"];
    store.save(value);
    const second = store.updateSaved(ID, (saved) => {
      saved.lastReadAt = 7;
    });
    await Promise.all([change, second]);
    const loaded = (await new SessionStore(root).load(ID))!;
    expect(loaded.pendingMessages).toEqual(["newer"]);
    expect(loaded.lastReadAt).toBe(7);
  });
});
