import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { batchProgress, formatBatchProgress, parseItemReportOutcome, type BatchItem } from "../shared/batches.js";
import { BatchManager, type BatchManagerDeps, type BatchSessionView, type CreateBatchInput } from "./batch-manager.js";
import { hasUndeliveredInput } from "./batch-item-history.js";
import { BatchStore } from "./batch-store.js";

/**
 * The batch manager against fake sessions: items are sessions the fake starts,
 * whose replies, busy state and pending work the tests set, and every message a
 * session is sent is recorded. The lease pool is a FIFO pool of `poolSlots`
 * slots that other holders can share. The store writes to a temporary folder.
 */

const OWNER = "owner-session";
const LEADER = "leader-session";
const QUEST = "q-1";

interface FakeSession extends BatchSessionView {
  reply: string | null;
  resume: boolean;
}

let root: string;
let now: number;
let sessions: Map<string, FakeSession>;
let sent: { to: string; text: string; source: string; questId?: string }[];
let retired: { sessionId: string; summary: string }[];
let started: string[];
let stopped: string[];
/** The fake pool: holders with a slot, and the line waiting for one. */
let held: Set<string>;
let queue: string[];
let promote: ((lease: { holderId?: string }) => void) | null;
let strays: { sessionId: string; batchId: string; itemKey: string }[];

function harness(overrides: Partial<BatchManagerDeps> = {}) {
  const deps: BatchManagerDeps = {
    store: new BatchStore("test", root),
    now: () => now,
    questOwner: async (questId) => (questId === QUEST ? OWNER : null),
    leaderOf: (sessionId) => (sessionId === OWNER ? LEADER : undefined),
    sessionLive: (sessionId) => sessionId === OWNER || sessions.has(sessionId),
    sessionNum: (sessionId) => (sessionId === OWNER ? 7 : null),
    startItemSession: async (_batch, item) => {
      const sessionId = `item-${item.key}-${started.length}`;
      started.push(sessionId);
      sessions.set(sessionId, {
        archived: false,
        generating: true,
        pendingPermissions: 0,
        processRunning: true,
        lastActivityAt: now,
        reply: null,
        resume: false,
      });
      return { sessionId, sessionNum: 100 + started.length, branch: `branch-${item.key}`, baseCommit: "base000" };
    },
    send: (to, text, source, questId) => {
      sent.push({ to, text, source: source.sessionId, questId });
      // A message to an item starts its next turn.
      const session = sessions.get(to);
      if (session && source.sessionId !== "batch") {
        session.generating = true;
        session.reply = null;
      }
    },
    ownerBranch: () => "owner-branch",
    itemSessions: () => strays,
    afterTurnEnd: () => {},
    sessionView: (sessionId) => sessions.get(sessionId) ?? (sessionId === OWNER ? ownerView : null),
    lastReply: (sessionId) => sessions.get(sessionId)?.reply ?? null,
    hasResumeSource: (sessionId) => sessions.get(sessionId)?.resume ?? false,
    readCheckout: async () => ({ commit: "abc123def456", uncommitted: 0 }),
    preserveTranscript: async (_sessionId, name) => `/kept/${name}.jsonl`,
    stopSession: async (sessionId) => {
      stopped.push(sessionId);
    },
    retireSession: async (sessionId, summary) => {
      retired.push({ sessionId, summary });
      const session = sessions.get(sessionId);
      if (session) session.archived = true;
    },
    interrupt: async (sessionId) => {
      const session = sessions.get(sessionId);
      if (session) session.generating = false;
    },
    leases: {
      registerSystemOwner: (_prefix, onPromoted) => {
        promote = onPromoted as typeof promote;
      },
      hold: async (input) => {
        // The real lease manager takes holder IDs of a prefix, a colon and one word without colons.
        expect(input.holderId).toMatch(/^[a-z]+:[A-Za-z0-9._-]{1,100}$/);
        if (held.has(input.holderId)) return { status: "held" } as never;
        if (held.size < poolSlots && queue.length === 0) {
          held.add(input.holderId);
          return { status: "held" } as never;
        }
        if (!queue.includes(input.holderId)) queue.push(input.holderId);
        return { status: "queued", resourceKeys: input.resourceKeys, position: 1 } as never;
      },
      renewHold: async () => ({ status: "gone" }) as never,
      releaseHold: async (holderId) => releasePool(holderId),
    },
    ...overrides,
  };
  current = new BatchManager(deps);
  return current;
}

let ownerView: BatchSessionView;
let poolSlots: number;

/** Give up a slot (or a place in line); the first in line then gets the slot. */
async function releasePool(holderId: string) {
  const position = queue.indexOf(holderId);
  if (position >= 0) queue.splice(position, 1);
  if (held.delete(holderId)) {
    const next = queue.shift();
    if (next) {
      held.add(next);
      promote?.({ holderId: next });
    }
  }
  return null;
}

const leader = { sessionId: LEADER, isLeader: true };
const owner = { sessionId: OWNER, isLeader: false };

function input(overrides: Partial<CreateBatchInput> = {}): CreateBatchInput {
  return {
    questId: QUEST,
    name: "figures",
    items: [
      { key: "a", brief: "Draw figure a" },
      { key: "b", brief: "Draw figure b" },
      { key: "c", brief: "Draw figure c" },
    ],
    defaults: { backend: "codex", worktree: true },
    concurrency: 2,
    ...overrides,
  };
}

let current: BatchManager | null = null;

/** Let the manager's item starts and saves finish. */
async function settleAsync() {
  await current?._flushForTest();
}

/** An item session ends its turn with this reply (or a failed turn). */
function finish(sessionId: string, reply: string, outcome: { unfinished?: boolean } = {}) {
  const session = sessions.get(sessionId)!;
  session.generating = false;
  session.reply = reply;
  current!.onTurnEnded(sessionId, { unfinished: outcome.unfinished ?? false });
}

function item(manager: BatchManager, batchId: string, key: string): BatchItem {
  return manager.get(batchId)!.items.find((candidate) => candidate.key === key)!;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "batch-manager-"));
  now = 1_000_000;
  sessions = new Map();
  sent = [];
  retired = [];
  started = [];
  stopped = [];
  held = new Set();
  queue = [];
  promote = null;
  strays = [];
  poolSlots = 10;
  ownerView = { archived: false, generating: false, pendingPermissions: 0, processRunning: true, lastActivityAt: now };
});

afterEach(async () => {
  // Item starts a test left running must not reach the next test's fakes.
  await current?._flushForTest();
  current = null;
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

describe("starting a batch", () => {
  it("lets the owner's leader start one, and starts items up to its concurrency with their briefs", async () => {
    const manager = harness();
    await manager.start();
    const batch = await manager.create(input({ preamble: "Shared rules." }), leader);
    await settleAsync();

    // Two of three items start; each gets the preamble then its brief, from the owner.
    expect(started).toHaveLength(2);
    expect(batch.items.map((entry) => entry.state)).toEqual(["running", "running", "queued"]);
    expect(sent.filter((message) => message.to.startsWith("item-"))).toEqual([
      { to: started[0], text: "Shared rules.\n\nDraw figure a", source: OWNER },
      { to: started[1], text: "Shared rules.\n\nDraw figure b", source: OWNER },
    ]);
  });

  it("refuses an owner without a budget, accepts it within the budget and refuses beyond it", async () => {
    const manager = harness();
    await manager.start();
    await expect(manager.create(input(), owner)).rejects.toThrow(/No batch budget/);
    await expect(manager.setBudget(QUEST, 4, 2, owner)).rejects.toThrow(/Only the leader/);
    await manager.setBudget(QUEST, 4, 2, leader);

    await manager.create(input(), owner);
    // Three items used; two more would pass the budget of four.
    await expect(
      manager.create(
        input({
          name: "more",
          items: [
            { key: "d", brief: "d" },
            { key: "e", brief: "e" },
          ],
        }),
        owner,
      ),
    ).rejects.toThrow(/budget allows 4/);
    await expect(
      manager.create(input({ name: "fast", items: [{ key: "x", brief: "x" }], concurrency: 3 }), owner),
    ).rejects.toThrow(/allows 2 items at once/);
  });

  it("refuses sessions that are neither the owner nor its leader", async () => {
    const manager = harness();
    await manager.start();
    await expect(manager.create(input(), { sessionId: "stranger", isLeader: true })).rejects.toThrow(
      /owner or its leader/,
    );
  });

  it("waits for a pool slot and starts the item when the pool promotes it", async () => {
    poolSlots = 1;
    const manager = harness();
    await manager.start();
    const batch = await manager.create(input({ pool: "fan-out", concurrency: 3 }), leader);
    await settleAsync();
    expect(started).toHaveLength(1);
    expect(item(manager, batch.id, "b")).toMatchObject({ state: "queued", waitingForSlot: true });

    // The first item finishes and frees its slot; the pool then promotes b's waiting holder.
    finish(started[0]!, "Done: drew a");
    await manager.sweep();
    await settleAsync();
    expect(item(manager, batch.id, "b").state).toBe("running");
  });
});

describe("finishing items", () => {
  it("records a finished item's report and checkout, and tells the idle owner once with both items", async () => {
    const manager = harness();
    await manager.start();
    const batch = await manager.create(input({ wake: "each" }), leader);
    await settleAsync();
    finish(started[0]!, "Done: drew figure a and committed it.");
    finish(started[1]!, "Blocked: the data file for b is missing.");
    await manager.sweep();

    expect(item(manager, batch.id, "a")).toMatchObject({
      state: "done",
      report: "Done: drew figure a and committed it.",
      commit: "abc123def456",
      branch: "branch-a",
    });
    expect(item(manager, batch.id, "b").state).toBe("blocked");
    // Finished items' processes are stopped so they hold no memory while the owner reads.
    expect(stopped).toEqual([started[0], started[1]]);
    await settleAsync();
    const toOwner = sent.filter((message) => message.to === OWNER);
    expect(toOwner).toHaveLength(1);
    expect(toOwner[0]!.source).toBe("batch");
    // Reports name the quest, so an owner that is itself a leader gets them in that quest's thread.
    expect(toOwner[0]!.questId).toBe(QUEST);
    expect(toOwner[0]!.text).toContain("## a: done");
    expect(toOwner[0]!.text).toContain("## b: blocked");
    expect(toOwner[0]!.text).toContain("Blocked: the data file for b is missing.");
    // Their slots freed, the third item started.
    expect(item(manager, batch.id, "c").state).toBe("running");
  });

  it("keeps an item running while it is busy, waits on a background job, or has not answered", async () => {
    const manager = harness();
    await manager.start();
    const batch = await manager.create(input({ items: [{ key: "a", brief: "a" }] }), leader);
    await settleAsync();
    const sessionId = started[0]!;

    await manager.sweep(); // still generating
    sessions.get(sessionId)!.generating = false;
    sessions.get(sessionId)!.reply = "Let me run the tests first.";
    await manager.sweep(); // idle, but its turn has not ended: a mid-turn sentence is no report
    expect(item(manager, batch.id, "a").state).toBe("running");
    finish(sessionId, "Done: a");
    sessions.get(sessionId)!.resume = true;
    await manager.sweep(); // replied, but a background job will resume it
    expect(item(manager, batch.id, "a").state).toBe("running");

    sessions.get(sessionId)!.resume = false;
    await manager.sweep();
    expect(item(manager, batch.id, "a").state).toBe("done");
  });

  it("does not take a turn that ends while the item's next message is still on its way for its answer", async () => {
    const manager = harness();
    await manager.start();
    const batch = await manager.create(input(), leader);
    await settleAsync();
    const session = sessions.get("item-a-0")!;
    session.queuedInput = true;
    finish("item-a-0", "About something else");
    await manager.sweep();
    expect(item(manager, batch.id, "a").state).toBe("running");
    session.queuedInput = false;
    finish("item-a-0", "Done: drew a");
    await manager.sweep();
    expect(item(manager, batch.id, "a").state).toBe("done");
  });

  it("fails an item whose brief Codex refused, though the refused input stays in its session's list", async () => {
    const manager = harness();
    await manager.start();
    const batch = await manager.create(input({ wake: "each" }), leader);
    await settleAsync();
    // As the bridge leaves it: the turn ended in an error, and the input waits for a retry by hand.
    const codexInputs = [{ deliveryState: "failed" }];
    sessions.get("item-a-0")!.queuedInput = hasUndeliveredInput({
      pendingMessages: [],
      pendingCodexInputs: codexInputs,
    });
    finish("item-a-0", "", { unfinished: true });
    await manager.sweep();
    expect(item(manager, batch.id, "a").state).toBe("failed");
    expect(sent.some((message) => message.to === OWNER && message.text.includes("a: failed"))).toBe(true);
  });

  it("marks an item failed when its last turn failed, and when it never answers its brief", async () => {
    const manager = harness();
    await manager.start();
    const batch = await manager.create(
      input({
        items: [
          { key: "a", brief: "a" },
          { key: "b", brief: "b" },
        ],
      }),
      leader,
    );
    await settleAsync();
    finish(started[0]!, "Done: half of it", { unfinished: true });
    sessions.get(started[1]!)!.generating = false;
    await manager.sweep();
    expect(item(manager, batch.id, "a")).toMatchObject({
      state: "failed",
      note: "its last turn failed or was interrupted",
    });
    expect(item(manager, batch.id, "b").state).toBe("running");

    now += 16 * 60_000;
    await manager.sweep();
    expect(item(manager, batch.id, "b")).toMatchObject({ state: "failed", note: "it never answered its message" });
  });

  it("fails an item whose process went away mid-turn, never taking a mid-turn sentence for a report", async () => {
    // The server stopped (or the process died) while the item was in a turn: no turn end came.
    const manager = harness();
    await manager.start();
    const batch = await manager.create(input({ items: [{ key: "a", brief: "a" }] }), leader);
    await settleAsync();
    const session = sessions.get(started[0]!)!;
    session.generating = false;
    session.processRunning = false;
    session.reply = "Let me run the tests first.";
    await manager.sweep();
    expect(item(manager, batch.id, "a").state).toBe("running");
    now += 3 * 60_000;
    await manager.sweep();
    expect(item(manager, batch.id, "a")).toMatchObject({
      state: "failed",
      note: "its process stopped before its turn ended",
      report: "",
    });
  });

  it("holds reports while the owner is busy and sends them when its turn ends", async () => {
    const manager = harness();
    await manager.start();
    await manager.create(input({ items: [{ key: "a", brief: "a" }] }), leader);
    await settleAsync();
    ownerView.generating = true;
    finish(started[0]!, "Done: a");
    await manager.sweep();
    expect(sent.filter((message) => message.to === OWNER)).toHaveLength(0);

    ownerView.generating = false;
    manager.onTurnEnded(OWNER, { unfinished: false });
    await settleAsync();
    expect(sent.filter((message) => message.to === OWNER)).toHaveLength(1);
  });

  it("holds reports after the user interrupts the owner, until its next turn ends or 10 minutes pass", async () => {
    // Injecting a report right after an interrupt would restart the owner the user just stopped.
    const manager = harness();
    await manager.start();
    await manager.create(
      input({
        wake: "each",
        items: [
          { key: "a", brief: "a" },
          { key: "b", brief: "b" },
        ],
      }),
      leader,
    );
    await settleAsync();
    manager.onTurnEnded(OWNER, { unfinished: true, interrupted: true });
    finish(started[0]!, "Done: a");
    await manager.sweep();
    expect(sent.filter((message) => message.to === OWNER)).toHaveLength(0);
    manager.onTurnEnded(OWNER, { unfinished: false });
    await Promise.resolve();
    expect(sent.filter((message) => message.to === OWNER)).toHaveLength(1);

    manager.onTurnEnded(OWNER, { unfinished: true, interrupted: true });
    finish(started[1]!, "Done: b");
    await manager.sweep();
    expect(sent.filter((message) => message.to === OWNER)).toHaveLength(1);
    now += 11 * 60_000;
    await manager.sweep();
    expect(sent.filter((message) => message.to === OWNER)).toHaveLength(2);
  });

  it("with wake done, sends one message when all items finished, but a Blocked item at once", async () => {
    const manager = harness();
    await manager.start();
    await manager.create(input({ wake: "done", concurrency: 3 }), leader);
    await settleAsync();
    finish(started[0]!, "Done: a");
    await manager.sweep();
    expect(sent.filter((message) => message.to === OWNER)).toHaveLength(0);

    finish(started[1]!, "Blocked: need b's data");
    await manager.sweep();
    const first = sent.filter((message) => message.to === OWNER);
    expect(first).toHaveLength(1);
    expect(first[0]!.text).toContain("## b: blocked");
    expect(first[0]!.text).not.toContain("## a: done");

    finish(started[2]!, "Done: c");
    await manager.sweep();
    const second = sent.filter((message) => message.to === OWNER)[1]!;
    expect(second.text).toContain("all items have finished");
    expect(second.text).toContain("## a: done");
    expect(second.text).toContain("## c: done");
  });

  it("has the owner look at a report that names no outcome at once, never counting it as done", async () => {
    // An empty reply, or a question in the item's own words, once passed for a finished piece and
    // waited for the whole batch.
    const manager = harness();
    await manager.start();
    const batch = await manager.create(input({ wake: "done", concurrency: 3 }), leader);
    await settleAsync();
    finish(started[0]!, "");
    finish(started[1]!, "\u8bf7\u6f84\u6e05\uff1a\u7528\u54ea\u4e2a\u989c\u8272\uff1f");
    await manager.sweep();
    const [message] = sent.filter((entry) => entry.to === OWNER);
    expect(message!.text).toContain("## a: blocked");
    expect(message!.text).toContain("## b: blocked");
    expect(message!.text).toContain("does not start with Done, Blocked or Failed");

    // The owner finds one finished after all: marking it counts it as merged, not still blocked.
    await manager.mark(batch.id, ["a"], "merged", owner);
    expect(formatBatchProgress(batchProgress(batch))).toBe("3 items: 1 merged, 1 blocked, 1 running, 0 failed");
  });

  it.each([
    ["Done: drew it", "done"],
    ["## **Done**", "done"],
    ["- Blocked: which color?", "blocked"],
    ["\n\u26a0\ufe0f `Failed:` no compiler", "failed"],
    ["Doneness is hard to judge", null],
    ["The piece is done.", null],
    ["", null],
  ])("reads the outcome of %j as %s", (report, outcome) => {
    expect(parseItemReportOutcome(report)).toBe(outcome);
  });

  it("by default sends one message when all items finished", async () => {
    // The first real batch, of one-minute items, woke its owner ten times with nothing to do.
    const manager = harness();
    await manager.start();
    await manager.create(input({ concurrency: 3 }), leader);
    await settleAsync();
    for (const sessionId of [...started]) {
      expect(sent.filter((message) => message.to === OWNER)).toHaveLength(0);
      finish(sessionId, "Done: it");
      await manager.sweep();
    }
    const messages = sent.filter((message) => message.to === OWNER);
    expect(messages).toHaveLength(1);
    for (const key of ["a", "b", "c"]) expect(messages[0]!.text).toContain(`## ${key}: done`);
  });

  it("sends each of the first reports a number asks for, then the rest once", async () => {
    const manager = harness();
    await manager.start();
    const items = ["a", "b", "c", "d"].map((key) => ({ key, brief: key }));
    const batch = await manager.create(input({ items, wake: 2, concurrency: 4 }), leader);
    await settleAsync();
    const toOwner = () => sent.filter((message) => message.to === OWNER).map((message) => message.text);
    finish(started[0]!, "Done: a");
    await manager.sweep();
    expect(toOwner()).toHaveLength(1);
    expect(batch.wake).toBe(1);
    finish(started[1]!, "Done: b");
    await manager.sweep();
    expect(toOwner()).toHaveLength(2);
    expect(toOwner()[1]).toContain("From here you hear once, when every item has finished");
    finish(started[2]!, "Done: c");
    await manager.sweep();
    expect(toOwner()).toHaveLength(2);
    finish(started[3]!, "Done: d");
    await manager.sweep();
    expect(toOwner()).toHaveLength(3);
    expect(toOwner()[2]).toContain("## c: done");
  });

  it("changes when the owner hears while the batch runs", async () => {
    const manager = harness();
    await manager.start();
    const batch = await manager.create(input({ wake: "each", concurrency: 3 }), leader);
    await settleAsync();
    const toOwner = () => sent.filter((message) => message.to === OWNER);
    finish(started[0]!, "Done: a");
    await manager.sweep();
    expect(toOwner()).toHaveLength(1);
    await expect(manager.setWake(batch.id, "done", { sessionId: "stranger", isLeader: false })).rejects.toThrow();
    await manager.setWake(batch.id, "done", owner);
    finish(started[1]!, "Done: b");
    await manager.sweep();
    expect(toOwner()).toHaveLength(1);
    // Back to each: the report held until the end goes now.
    await manager.setWake(batch.id, "each", owner);
    expect(toOwner()).toHaveLength(2);
    expect(toOwner()[1]!.text).toContain("## b: done");
  });

  it("tells the owner early when items fail one after another, less and less often if it lets them", async () => {
    // Items that all fail from one bad brief must not run to the end unnoticed.
    const manager = harness();
    await manager.start();
    const items = Array.from({ length: 14 }, (_, index) => ({ key: `i${index}`, brief: "x" }));
    await manager.create(input({ items, concurrency: 14 }), leader);
    await settleAsync();
    const heardAfter: number[] = [];
    for (const [index, sessionId] of [...started].slice(0, 13).entries()) {
      now += 1_000;
      const before = sent.filter((message) => message.to === OWNER).length;
      finish(sessionId, index === 0 ? "Done: this one worked" : "Failed: no such file");
      await manager.sweep();
      if (sent.filter((message) => message.to === OWNER).length > before) heardAfter.push(index);
    }
    expect(heardAfter).toEqual([3, 6, 12]);
    const first = sent.find((message) => message.to === OWNER)!.text;
    expect(first).toContain("The last 3 items to finish all failed");
    expect(first).not.toContain("## i0");
  });

  it("does not take scattered failures for a shared cause", async () => {
    const manager = harness();
    await manager.start();
    const items = Array.from({ length: 8 }, (_, index) => ({ key: `i${index}`, brief: "x" }));
    await manager.create(input({ items, concurrency: 8 }), leader);
    await settleAsync();
    for (const [index, sessionId] of [...started].slice(0, 7).entries()) {
      now += 1_000;
      finish(sessionId, index % 3 === 2 ? "Done: ok" : "Failed: flaky");
      await manager.sweep();
    }
    expect(sent.filter((message) => message.to === OWNER)).toHaveLength(0);
  });

  it("does not send a report again that the owner has read by itself", async () => {
    // The first real batch delivered the pilot's report after its owner had read it and released the rest.
    const manager = harness();
    await manager.start();
    const batch = await manager.create(input({ pilot: 1, concurrency: 3 }), leader);
    await settleAsync();
    ownerView.generating = true;
    finish(started[0]!, "Done: a");
    await manager.sweep();
    // Someone else reading it changes nothing for the owner.
    await manager.noteRead(batch.id, ["a"], leader);
    expect(batch.pending).toEqual(["a"]);
    await manager.noteRead(batch.id, ["a"], owner);
    await manager.release(batch.id, owner);
    await settleAsync();
    ownerView.generating = false;
    await manager.sweep();
    expect(sent.filter((message) => message.to === OWNER)).toHaveLength(0);
    finish(started[1]!, "Done: b");
    finish(started[2]!, "Done: c");
    await manager.sweep();
    const [message, ...more] = sent.filter((entry) => entry.to === OWNER);
    expect(more).toEqual([]);
    expect(message!.text).toContain("all items have finished");
    expect(message!.text).not.toContain("## a: done");
    // An owner that has forgotten it must not take the item for lost.
    expect(message!.text).toContain("You already had the reports of: a.");
  });

  it("tells the owner when the deadline passes with items unfinished, then reports as they come", async () => {
    const manager = harness();
    await manager.start();
    await manager.create(input({ wake: "done", concurrency: 3, deadlineMs: 60 * 60_000 }), leader);
    await settleAsync();
    finish(started[0]!, "Done: a");
    await manager.sweep();
    now += 61 * 60_000;
    await manager.sweep();
    const messages = sent.filter((message) => message.to === OWNER).map((message) => message.text);
    expect(messages[0]).toContain("the deadline passed with 2 items unfinished");
    expect(messages[1]).toContain("## a: done");
    finish(started[1]!, "Done: b");
    await manager.sweep();
    expect(sent.filter((message) => message.to === OWNER)).toHaveLength(3);
  });
});

describe("piloting a batch", () => {
  it("starts only the pilot items, reports them at once even with wake done, and starts the rest on release", async () => {
    // A pilot lets the owner catch a misunderstood brief on 1-2 items before the rest run.
    const manager = harness();
    await manager.start();
    const created = await manager.create(input({ wake: "done", concurrency: 3, pilot: 1 }), leader);
    await settleAsync();
    expect(started).toHaveLength(1);
    expect(item(manager, created.id, "b").state).toBe("queued");

    finish(started[0]!, "Done: a");
    await manager.sweep();
    const reports = sent.filter((message) => message.to === OWNER);
    expect(reports).toHaveLength(1);
    expect(reports[0]!.text).toContain("## a: done");
    expect(reports[0]!.text).toContain(`takode batch release ${created.id}`);
    // Waiting for the owner's release is the owner's move, so it is no background job.
    expect(manager.backgroundTasks(OWNER)).toEqual([]);
    expect(started).toHaveLength(1);

    await manager.release(created.id, owner);
    await settleAsync();
    expect(started).toHaveLength(3);
    await expect(manager.release(created.id, owner)).rejects.toThrow("released already");
  });

  it("refuses a pilot that is not smaller than the batch", async () => {
    const manager = harness();
    await manager.start();
    await expect(manager.create(input({ pilot: 3 }), leader)).rejects.toThrow("--pilot must be");
    await expect(manager.create(input({ pilot: 0 }), leader)).rejects.toThrow("--pilot must be");
  });
});

describe("the owner's decisions", () => {
  it("archives a marked item, keeping its report and where its transcript is", async () => {
    const manager = harness();
    await manager.start();
    const batch = await manager.create(input({ items: [{ key: "a", brief: "a" }] }), leader);
    await settleAsync();
    finish(started[0]!, "Done: a");
    await manager.sweep();
    await expect(manager.mark(batch.id, ["a"], "merged", { sessionId: "stranger", isLeader: false })).rejects.toThrow();
    await manager.mark(batch.id, ["a"], "merged", owner);

    expect(item(manager, batch.id, "a")).toMatchObject({ decision: "merged", archived: true });
    // A lasting copy of the transcript, and where the archived branch's commits stay.
    expect(item(manager, batch.id, "a").transcript).toBe(`/kept/${batch.id}/a-1.jsonl`);
    expect(retired[0]!.summary).toContain(`/kept/${batch.id}/a-1.jsonl`);
    expect(retired[0]!.summary).toContain("refs/companion/archived/branch-a");
  });

  it("refuses to mark an item that has not finished", async () => {
    const manager = harness();
    await manager.start();
    const batch = await manager.create(input({ items: [{ key: "a", brief: "a" }] }), leader);
    await settleAsync();
    await expect(manager.mark(batch.id, ["a"], "merged", owner)).rejects.toThrow(/Not finished yet: a/);
  });

  it("sends a further round in the item's own conversation and reports it again when it finishes", async () => {
    const manager = harness();
    await manager.start();
    const batch = await manager.create(input({ items: [{ key: "a", brief: "a" }] }), leader);
    await settleAsync();
    finish(started[0]!, "Blocked: which color?");
    await manager.sweep();
    // The round was sent long after the item first started: its answer is awaited, not overdue.
    now += 20 * 60_000;
    await manager.sendTo(batch.id, ["a"], "Use blue.", owner);
    await settleAsync();
    expect(item(manager, batch.id, "a").state).toBe("running");
    // `batch show` must not present the answered question as the item's report while it works on.
    expect(item(manager, batch.id, "a").report).toBeUndefined();
    expect(sent.at(-1)).toEqual({ to: started[0], text: "Use blue.", source: OWNER });
    sessions.get(started[0]!)!.generating = false;
    await manager.sweep();
    expect(item(manager, batch.id, "a").state).toBe("running");
    finish(started[0]!, "Done: blue");
    await manager.sweep();
    expect(item(manager, batch.id, "a")).toMatchObject({ state: "done", report: "Done: blue" });
    expect(sent.filter((message) => message.to === OWNER).at(-1)!.text).toContain("Done: blue");
  });

  it("does not deliver a waiting report about an item the owner has already dealt with", async () => {
    // The owner was busy when they finished, and read them with `batch show` meanwhile.
    const manager = harness();
    await manager.start();
    const batch = await manager.create(input({ concurrency: 3 }), leader);
    await settleAsync();
    ownerView.generating = true;
    finish(started[0]!, "Done: a");
    finish(started[1]!, "Failed: b");
    finish(started[2]!, "Blocked: which c?");
    await manager.sweep();
    await manager.mark(batch.id, ["a"], "merged", owner);
    await manager.retry(batch.id, ["b"], owner);
    await manager.sendTo(batch.id, ["c"], "The first c.", owner);
    await manager.cancel(batch.id, ["b", "c"], owner);
    ownerView.generating = false;
    await manager.sweep();
    expect(sent.filter((message) => message.to === OWNER)).toEqual([]);
  });

  it("starts a failed item over in a new session", async () => {
    const manager = harness();
    await manager.start();
    const batch = await manager.create(input({ items: [{ key: "a", brief: "a" }] }), leader);
    await settleAsync();
    finish(started[0]!, "Failed: tool crashed");
    await manager.sweep();
    await manager.retry(batch.id, "failed", owner);
    await settleAsync();
    expect(started).toHaveLength(2);
    expect(retired.map((entry) => entry.sessionId)).toEqual([started[0]]);
    expect(item(manager, batch.id, "a")).toMatchObject({ state: "running", sessionId: started[1], attempt: 2 });
    // The failed attempt stays in the item's history.
    expect(item(manager, batch.id, "a").attempts).toEqual([
      expect.objectContaining({ attempt: 1, state: "failed", sessionId: started[0], report: "Failed: tool crashed" }),
    ]);
  });

  it("keeps a cancelled item with uncommitted work unarchived, recording its checkout", async () => {
    const manager = harness({ readCheckout: async () => ({ commit: "c0ffee", uncommitted: 2 }) });
    await manager.start();
    const batch = await manager.create(input({ items: [{ key: "a", brief: "a" }] }), leader);
    await settleAsync();
    await manager.close(batch.id, leader);
    expect(item(manager, batch.id, "a")).toMatchObject({ state: "cancelled", commit: "c0ffee", uncommitted: 2 });
    expect(item(manager, batch.id, "a").note).toContain("kept unarchived: 2 uncommitted files");
    expect(retired).toHaveLength(0);
    expect(stopped).toContain(started[0]);
  });

  it("keeps an item whose checkout cannot be read, instead of taking it for clean", async () => {
    // The item's machine was offline or Git timed out: its worktree may hold the only copy of its work.
    let read: () => { commit: string; uncommitted: number } = () => ({ commit: "c0ffee", uncommitted: 0 });
    const manager = harness({ readCheckout: async () => read() });
    await manager.start();
    const batch = await manager.create(input({ concurrency: 3 }), leader);
    await settleAsync();
    finish(started[0]!, "Done: a");
    finish(started[1]!, "Failed: b");
    await manager.sweep();
    read = () => {
      throw new Error("host offline");
    };
    await expect(manager.mark(batch.id, ["a"], "merged", owner)).rejects.toThrow(/a \(its worktree could not be/);
    await manager.retry(batch.id, ["b"], owner);
    await settleAsync();
    await manager.close(batch.id, owner);
    expect(retired).toEqual([]);
    expect(item(manager, batch.id, "a").note).toContain("kept unarchived: its worktree could not be checked");
    expect(manager.keptSessions(batch)).toHaveLength(4);
  });

  it("marks an item with uncommitted files only when told to discard them", async () => {
    // The files may have appeared after its report, so they are counted again.
    let uncommitted = 0;
    const discarded: (boolean | undefined)[] = [];
    const manager = harness({
      readCheckout: async () => ({ commit: "c0ffee", uncommitted }),
      retireSession: async (_sessionId, _summary, _source, discard) => {
        discarded.push(discard);
      },
    });
    await manager.start();
    const batch = await manager.create(input({ concurrency: 3 }), leader);
    await settleAsync();
    finish(started[0]!, "Done: a");
    finish(started[1]!, "Done: b");
    await manager.sweep();
    uncommitted = 2;
    await expect(manager.mark(batch.id, ["a", "b"], "merged", owner)).rejects.toThrow(
      /Nothing marked.*a \(2 uncommitted files in its worktree\), b/,
    );
    expect(discarded).toEqual([]);
    expect(item(manager, batch.id, "a").decision).toBeUndefined();

    await manager.mark(batch.id, ["a"], "rejected", owner, { discard: true });
    expect(item(manager, batch.id, "a")).toMatchObject({ decision: "rejected", archived: true });
    uncommitted = 0;
    await manager.mark(batch.id, ["b"], "merged", owner);
    // Without the flag, even a clean item's worktree is never removed by force.
    expect(discarded).toEqual([true, undefined]);
  });

  it("closes a batch: stops what runs, archives every item and starts nothing more", async () => {
    const manager = harness();
    await manager.start();
    const batch = await manager.create(input(), leader);
    await settleAsync();
    finish(started[0]!, "Done: a");
    await manager.sweep();
    await settleAsync();
    await manager.close(batch.id, owner);
    expect(batch.items.map((entry) => entry.state)).toEqual(["done", "cancelled", "cancelled"]);
    expect(retired).toHaveLength(3);
    expect(batch.closedAt).toBeDefined();
    expect(manager.list()).toHaveLength(0);
  });
});

describe("cancelling while an item starts", () => {
  it("archives the session that finished starting after its item was cancelled", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const manager = harness();
    const startItem = (manager as unknown as { deps: BatchManagerDeps }).deps.startItemSession;
    (manager as unknown as { deps: BatchManagerDeps }).deps.startItemSession = async (batch, entry) => {
      await gate;
      return startItem(batch, entry);
    };
    await manager.start();
    const batch = await manager.create(input({ items: [{ key: "a", brief: "a" }] }), leader);
    await Promise.resolve();
    // The item's session is still being made (a worktree checkout can take minutes) when it is cancelled.
    await manager.cancel(batch.id, ["a"], owner);
    release();
    await settleAsync();
    expect(item(manager, batch.id, "a").state).toBe("cancelled");
    expect(retired.map((entry) => entry.sessionId)).toEqual([started[0]]);
    expect(sent.filter((message) => message.to === started[0])).toHaveLength(0);
  });
});

describe("the owner's waits and stalls", () => {
  it("shows the owner's unfinished batch as a background job, and none once all items finished", async () => {
    const manager = harness();
    await manager.start();
    const batch = await manager.create(input({ items: [{ key: "a", brief: "a" }] }), leader);
    await settleAsync();
    expect(manager.backgroundTasks(OWNER)).toEqual([
      expect.objectContaining({
        taskId: `batch:${batch.id}`,
        description: "batch figures: 1 item: 1 running, 0 failed",
      }),
    ]);
    finish(started[0]!, "Done: a");
    await manager.sweep();
    expect(manager.backgroundTasks(OWNER)).toEqual([]);
  });

  it("lets only the owner and its leader direct an item", async () => {
    const manager = harness();
    await manager.start();
    await manager.create(input({ items: [{ key: "a", brief: "a" }] }), leader);
    await settleAsync();
    expect(manager.mayDirect(OWNER, started[0]!)).toBe(true);
    expect(manager.mayDirect(LEADER, started[0]!)).toBe(true);
    expect(manager.mayDirect("stranger", started[0]!)).toBe(false);
    expect(manager.mayDirect(LEADER, "not-an-item")).toBe(false);
  });

  it("nudges a stalled item once and fails it the second time", async () => {
    const manager = harness();
    await manager.start();
    const batch = await manager.create(input({ items: [{ key: "a", brief: "a" }] }), leader);
    await settleAsync();
    await manager.onItemStalled(started[0]!, "Bash (16m): build");
    expect(sent.some((message) => message.to === started[0] && message.text.includes("made no progress"))).toBe(true);
    // It is told how to run a long command without being taken for stuck again.
    expect(sent.find((message) => message.to === started[0] && message.text.includes("--notify-after"))).toBeDefined();
    expect(item(manager, batch.id, "a").state).toBe("running");

    sessions.get(started[0]!)!.generating = true;
    await manager.onItemStalled(started[0]!, "Bash (31m): build");
    expect(item(manager, batch.id, "a")).toMatchObject({ state: "failed" });
    expect(item(manager, batch.id, "a").note).toContain("twice");
  });

  it("orphans an archived owner's batch, telling its leader once, and hands it to the quest's next owner", async () => {
    let live = new Set([OWNER]);
    let questHolder: string | null = OWNER;
    const manager = harness({
      sessionLive: (sessionId) => live.has(sessionId) || sessions.has(sessionId),
      questOwner: async () => questHolder,
      leaderOf: (sessionId) => (sessionId === OWNER || sessionId === "new-owner" ? LEADER : undefined),
    });
    await manager.start();
    const batch = await manager.create(
      input({
        wake: "each",
        items: [
          { key: "a", brief: "a" },
          { key: "b", brief: "b" },
        ],
        concurrency: 1,
      }),
      leader,
    );
    await settleAsync();
    live = new Set();
    questHolder = null;
    finish(started[0]!, "Done: a");
    await manager.sweep();
    await manager.sweep();
    // Nothing new starts, nothing is cancelled, the report waits, and the leader hears once.
    expect(batch.orphanedAt).toBeDefined();
    expect(item(manager, batch.id, "b").state).toBe("queued");
    expect(sent.filter((message) => message.to === LEADER && message.text.includes("was archived"))).toHaveLength(1);
    expect(sent.filter((message) => message.to === OWNER)).toHaveLength(0);

    live = new Set(["new-owner"]);
    questHolder = "new-owner";
    await manager.sweep();
    await settleAsync();
    expect(batch.ownerSessionId).toBe("new-owner");
    const toNew = sent.filter((message) => message.to === "new-owner").map((message) => message.text);
    expect(toNew[0]).toContain("you now own this batch");
    expect(toNew[1]).toContain("## a: done");
    expect(item(manager, batch.id, "b").state).toBe("running");
  });

  it("sends an item's prompt to the leader, and fails the item when nobody answers", async () => {
    const manager = harness();
    await manager.start();
    const batch = await manager.create(input({ items: [{ key: "a", brief: "a" }], pool: "fan-out" }), leader);
    await settleAsync();
    const session = sessions.get(started[0]!)!;
    session.pendingPermissions = 1;
    session.promptSummary = "AskUserQuestion: Which dataset?";
    session.promptTool = "AskUserQuestion";
    await manager.sweep();
    await manager.sweep();
    const toLeader = sent.filter((message) => message.to === LEADER);
    expect(toLeader).toHaveLength(1);
    expect(toLeader[0]!.text).toContain("Which dataset?");
    expect(toLeader[0]!.text).toContain(`takode answer ${item(manager, batch.id, "a").sessionNum}`);
    expect(sent.filter((message) => message.to === OWNER && message.text.includes("leader was asked"))).toHaveLength(1);

    now += 31 * 60_000;
    await manager.sweep();
    expect(item(manager, batch.id, "a")).toMatchObject({ state: "failed" });
    expect(item(manager, batch.id, "a").note).toContain("nobody answered its prompt");
    // Its pool slot is free again.
    expect(held.size).toBe(0);
  });

  it("asks the leader to bring a tool permission prompt to the user, who grants tool permissions", async () => {
    const manager = harness();
    await manager.start();
    await manager.create(input({ items: [{ key: "a", brief: "a" }] }), leader);
    await settleAsync();
    const session = sessions.get(started[0]!)!;
    session.pendingPermissions = 1;
    session.promptSummary = "Bash: rm -rf build";
    session.promptTool = "Bash";
    await manager.sweep();
    const toLeader = sent.filter((message) => message.to === LEADER)[0]!.text;
    expect(toLeader).toContain("Tool permissions are the user's to grant");
    expect(toLeader).not.toContain("takode answer");
  });
});

describe("pacing rounds and the pool", () => {
  it("starts next rounds within the batch's concurrency and pool, like new items", async () => {
    poolSlots = 2;
    const manager = harness();
    await manager.start();
    const keys = ["a", "b", "c", "d", "e", "f"];
    const batch = await manager.create(
      input({ items: keys.map((key) => ({ key, brief: key })), concurrency: 2, pool: "fan-out" }),
      leader,
    );
    for (let round = 0; round < 3; round += 1) {
      await settleAsync();
      for (const entry of batch.items.filter((candidate) => candidate.state === "running"))
        finish(entry.sessionId!, "Done");
      await manager.sweep();
    }
    await settleAsync();
    expect(batch.items.every((entry) => entry.state === "done")).toBe(true);
    await manager.sendTo(batch.id, "all", "Next round.", owner);
    await settleAsync();
    expect(batch.items.filter((entry) => entry.state === "running")).toHaveLength(2);
    expect(held.size).toBe(2);
  });

  it("gives the slot the pool promotes to the item already waiting, even after a retry jumps ahead", async () => {
    // A capacity-1 pool shared with another session. a fails, b waits in line, the owner retries a.
    poolSlots = 1;
    const manager = harness();
    await manager.start();
    const batch = await manager.create(
      input({
        items: [
          { key: "a", brief: "a" },
          { key: "b", brief: "b" },
        ],
        pool: "fan-out",
      }),
      leader,
    );
    await settleAsync();
    queue.unshift("other"); // another session waits ahead of b
    finish(started[0]!, "Failed: boom");
    await manager.sweep();
    await settleAsync();
    expect(held.has("other")).toBe(true);
    await manager.retry(batch.id, ["a"], owner);
    await settleAsync();
    await releasePool("other");
    await settleAsync();
    expect(item(manager, batch.id, "b").state).toBe("running");
    expect(item(manager, batch.id, "a")).toMatchObject({ state: "queued", waitingForSlot: true });
  });
});

describe("budgets and creation", () => {
  it("counts the owner's items added to its leader's batch against its budget", async () => {
    const manager = harness();
    await manager.start();
    await manager.setBudget(QUEST, 3, 2, leader);
    const batch = await manager.create(input(), leader);
    await manager.add(
      batch.id,
      [
        { key: "d", brief: "d" },
        { key: "e", brief: "e" },
      ],
      owner,
    );
    await expect(
      manager.add(
        batch.id,
        [
          { key: "f", brief: "f" },
          { key: "g", brief: "g" },
        ],
        owner,
      ),
    ).rejects.toThrow(/budget allows 3/);
  });

  it("needs a folder for items without worktrees, and fixes the base branch at creation", async () => {
    const manager = harness();
    await manager.start();
    await expect(manager.create(input({ defaults: { backend: "claude", worktree: false } }), leader)).rejects.toThrow(
      /--cwd/,
    );
    const batch = await manager.create(input(), leader);
    expect(batch.defaults.baseBranch).toBe("owner-branch");
  });
});

describe("closed batches that keep work", () => {
  it("never drops a closed batch while an item session is kept for its uncommitted work, and lists it", async () => {
    const manager = harness({ readCheckout: async () => ({ commit: "c0ffee", uncommitted: 3 }) });
    await manager.start();
    const batch = await manager.create(input({ items: [{ key: "k", brief: "k" }] }), leader);
    await settleAsync();
    await manager.close(batch.id, leader);
    expect(manager.list().map((entry) => entry.id)).toEqual([batch.id]);
    now += 40 * 24 * 60 * 60_000;
    await manager.sweep();
    expect(manager.get(batch.id)).toBeDefined();
    // A restarted server neither drops it nor takes its kept session for a stray start.
    strays = [{ sessionId: started[0]!, batchId: batch.id, itemKey: "k" }];
    const second = harness({ readCheckout: async () => ({ commit: "c0ffee", uncommitted: 3 }) });
    await second.start();
    expect(second.get(batch.id)).toBeDefined();
    expect(retired).toHaveLength(0);

    // Once the user archives the kept session, the old batch goes.
    sessions.delete(started[0]!);
    const third = harness();
    await third.start();
    expect(third.get(batch.id)).toBeUndefined();
  });

  it("leaves alone item sessions of batches no longer on record", async () => {
    strays = [{ sessionId: "old-kept", batchId: "bt-gone", itemKey: "k" }];
    const manager = harness();
    await manager.start();
    expect(retired).toHaveLength(0);
  });
});

describe("transcripts of batches that stopped", () => {
  const DAY = 24 * 60 * 60_000;

  it("deletes them a month after the batch last ran, though nobody closed it, and keeps the reports", async () => {
    const dropped: string[] = [];
    const manager = harness({
      dropOriginal: async (sessionId, batchId) => void dropped.push(`${sessionId} of ${batchId}`),
      dropTranscripts: async (batchId) => void dropped.push(batchId),
    });
    await manager.start();
    const batch = await manager.create(input({ items: [{ key: "a", brief: "a" }] }), leader);
    await settleAsync();
    finish(started[0]!, "Done\n\nFigure a is drawn.");
    await manager.sweep();
    await manager.mark(batch.id, ["a"], "merged", leader);
    expect(item(manager, batch.id, "a").transcript).toBe(`/kept/${batch.id}/a-1.jsonl`);
    expect(retired[0]!.summary).toContain("until the batch has not run for a month");

    now += 29 * DAY;
    await manager.sweep();
    expect(dropped).toEqual([]);

    now += 2 * DAY;
    await manager.sweep();
    expect(dropped).toEqual([`${started[0]} of ${batch.id}`, batch.id]);
    expect(manager.get(batch.id)!.closedAt).toBeUndefined();
    expect(item(manager, batch.id, "a")).toMatchObject({ brief: "a", report: expect.stringContaining("Figure a") });
    expect(item(manager, batch.id, "a").transcript).toBeUndefined();

    // Deleted once: later checks leave the files alone.
    await manager.sweep();
    expect(dropped).toHaveLength(2);
  });

  it("keeps them while an item runs, and tries again when they could not be deleted", async () => {
    const dropTranscripts = vi.fn().mockRejectedValueOnce(new Error("disk busy")).mockResolvedValue(undefined);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const manager = harness({ dropTranscripts });
    await manager.start();
    const batch = await manager.create(
      input({
        items: [
          { key: "a", brief: "a" },
          { key: "b", brief: "b" },
        ],
      }),
      leader,
    );
    await settleAsync();
    finish(started[0]!, "Done\n\nFigure a is drawn.");
    await manager.sweep();
    await manager.mark(batch.id, ["a"], "merged", leader);
    now += 31 * DAY;
    // b still works: its session was last heard of just now.
    sessions.get(started[1]!)!.lastActivityAt = now;
    await manager.sweep();
    expect(item(manager, batch.id, "b").state).toBe("running");
    expect(dropTranscripts).not.toHaveBeenCalled();

    finish(started[1]!, "Done\n\nFigure b is drawn.");
    await manager.sweep();
    now += 31 * DAY;
    await manager.sweep();
    expect(item(manager, batch.id, "a").transcript).toBeDefined();
    await manager.sweep();
    expect(dropTranscripts).toHaveBeenCalledTimes(2);
    expect(item(manager, batch.id, "a").transcript).toBeUndefined();

    // An item archived only now goes with the next check.
    await manager.mark(batch.id, ["b"], "merged", leader);
    await manager.sweep();
    expect(item(manager, batch.id, "b")).toMatchObject({ archived: true });
    expect(item(manager, batch.id, "b").transcript).toBeUndefined();
  });

  it("keeps a closed batch until an offline machine's originals are deleted, for at most another month", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const dropOriginal = vi.fn().mockRejectedValue(new Error("Host is offline"));
    const dropped: string[] = [];
    const deps = { dropOriginal, dropTranscripts: async (batchId: string) => void dropped.push(batchId) };
    const manager = harness(deps);
    await manager.start();
    const batch = await manager.create(input({ items: [{ key: "a", brief: "a" }] }), leader);
    await settleAsync();
    finish(started[0]!, "Done\n\nFigure a is drawn.");
    await manager.sweep();
    await manager.close(batch.id, leader);

    now += 31 * DAY;
    // A server started just then must not forget the batch before its conversations are deleted.
    const second = harness(deps);
    await second.start();
    await second.sweep();
    expect(dropOriginal).toHaveBeenCalled();
    expect(second.get(batch.id)).toBeDefined();
    expect(dropped).toEqual([]);

    now += 30 * DAY;
    await second.sweep();
    expect(dropped).toEqual([batch.id]);
    expect(second.get(batch.id)).toBeUndefined();
  });
});

describe("after a restart", () => {
  it("does not fail an item as unanswered while it shows signs of life", async () => {
    // A session taken over late by its node looks idle at first; its activity keeps it waiting.
    const manager = harness();
    await manager.start();
    const batch = await manager.create(input({ items: [{ key: "a", brief: "a" }] }), leader);
    await settleAsync();
    expect(item(manager, batch.id, "a").sessionNum).toBe(101);
    now += 20 * 60_000;
    const session = sessions.get(started[0]!)!;
    session.generating = false;
    session.lastActivityAt = now - 60_000;
    await manager.sweep();
    expect(item(manager, batch.id, "a").state).toBe("running");
  });

  it("archives item sessions no item knows about (a start the server did not record)", async () => {
    const manager = harness();
    const batch = await (async () => {
      await manager.start();
      return manager.create(input({ items: [{ key: "a", brief: "a" }] }), leader);
    })();
    await settleAsync();
    strays = [
      { sessionId: started[0]!, batchId: batch.id, itemKey: "a" },
      { sessionId: "lost-start", batchId: batch.id, itemKey: "a" },
    ];
    const second = harness();
    await second.start();
    expect(retired.map((entry) => entry.sessionId)).toEqual(["lost-start"]);
  });

  it("keeps batches and treats an unfinished start as running when its session exists, else as queued", async () => {
    const first = harness();
    await first.start();
    const batch = await first.create(
      input({
        items: [
          { key: "a", brief: "a" },
          { key: "b", brief: "b" },
        ],
      }),
      leader,
    );
    await settleAsync();
    batch.items[0]!.state = "starting";
    batch.items[1]!.state = "starting";
    delete batch.items[1]!.sessionId;
    // Write the edited state through the first manager's store.
    await (first as unknown as { deps: BatchManagerDeps }).deps.store.save();

    const second = harness();
    await second.start();
    await settleAsync();
    expect(second.get(batch.id)!.items.map((entry) => entry.state)).toEqual(["running", "running"]);
    // a's session gets its brief again; b went back to the queue and started in a new session.
    expect(sent.filter((message) => message.to === started[0]).map((message) => message.text)).toEqual(["a", "a"]);
    expect(second.get(batch.id)!.items[1]!.sessionId).toBe(started.at(-1));
  });
});
