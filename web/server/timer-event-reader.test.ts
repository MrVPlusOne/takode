import { beforeEach, describe, expect, it } from "vitest";
import {
  TimerEventReader,
  type CommitLocation,
  type QueuedQuestChanges,
  type TimerEventReaderDeps,
} from "./timer-event-reader.js";
import type { TimerCondition } from "../shared/timer-events.js";

// What each `--when` event answers for the states it can be in. Waits are read again at every
// timer sweep, so each answer is about the present only.

const STARTED_AT = 1_000_000;
const MINUTE = 60_000;

let quest: Awaited<ReturnType<TimerEventReaderDeps["getQuest"]>>;
let location: CommitLocation;
/** The commits the last reading asked about. */
let located: string[];
let queued: (since: number) => QueuedQuestChanges;
let session: ReturnType<TimerEventReaderDeps["getSession"]>;
let machine: { online: boolean } | null;
let now: number;

const reader = new TimerEventReader({
  serverStartedAt: STARTED_AT,
  getQuest: async () => quest,
  getQueuedChanges: async (_questId, since) => queued(since),
  locateCommits: async (shas) => {
    located = [...shas];
    return location;
  },
  getSession: () => session,
  getMachine: async () => machine,
  now: () => now,
});

beforeEach(() => {
  quest = { status: "done", commitShas: ["a"] };
  location = "landed";
  located = [];
  queued = () => ({ waiting: false, landedShas: [] });
  session = { id: "other", archived: false, finished: true };
  machine = { online: false };
  now = STARTED_AT + 10 * MINUTE;
});

/** The reading in one line: `+` for a step that happened, `-` for a missing one, `!` for an event that cannot happen. */
async function read(condition: TimerCondition, since = STARTED_AT + 1): Promise<string> {
  const { steps, impossible } = await reader.read(condition, { sessionId: "me", since });
  return impossible ? `! ${impossible}` : steps.map(({ text, done }) => `${done ? "+" : "-"} ${text}`).join(" ");
}

it("restart: holds once the server started after the wait began", async () => {
  expect(await read({ event: "restart" })).toBe("- your next Restart Server");
  expect(await read({ event: "restart" }, STARTED_AT - 1)).toBe("+ Takode restarted");
});

it("done: holds for a done or cancelled quest", async () => {
  const condition: TimerCondition = { event: "done", target: "q-1" };
  expect(await read(condition)).toBe("+ q-1 is done");
  quest = { status: "done", cancelled: true };
  expect(await read(condition)).toBe("+ q-1 was cancelled");
  quest = { status: "in_progress" };
  expect(await read(condition)).toBe("- q-1 to finish");
  quest = null;
  expect(await read(condition)).toBe("! q-1 does not exist");
});

describe("live", () => {
  const condition: TimerCondition = { event: "live", target: "q-1" };

  it("follows a quest from open to landed to running", async () => {
    quest = { status: "in_progress" };
    expect(await read(condition)).toBe("- q-1 to land - your next Restart Server");
    quest = { status: "done", commitShas: ["a"] };
    location = "landed";
    expect(await read(condition)).toBe("+ q-1 landed - your next Restart Server");
    location = "running";
    expect(await read(condition)).toBe("+ q-1 is live");
  });

  // A worker that must measure its landed change before it can finish the quest waited forever.
  it("holds for a quest still in progress once what it landed is running", async () => {
    quest = { status: "in_progress", codeDeliveries: [{ recordedAt: 5, commits: [{ sha: "a" }, { sha: "b" }] }] };
    expect(await read(condition)).toBe("+ q-1 landed - your next Restart Server");
    location = "running";
    expect(await read(condition)).toBe("+ q-1 is live");
    expect(located).toEqual(["a", "b"]);

    // The queue knows a landed change before the quest does.
    quest = { status: "in_progress" };
    queued = () => ({ waiting: false, landedShas: ["c"] });
    expect(await read(condition)).toBe("+ q-1 is live");
    expect(located).toEqual(["c"]);
  });

  it("waits for a newer change still in the landing queue, although an earlier one is running", async () => {
    quest = { status: "in_progress", codeDeliveries: [{ recordedAt: 5, commits: [{ sha: "a" }] }] };
    location = "running";
    queued = () => ({ waiting: true, landedShas: ["a"] });
    expect(await read(condition)).toBe("- q-1 to land - your next Restart Server");
  });

  it("counts only what a reopened quest landed since it was reopened", async () => {
    quest = {
      status: "in_progress",
      commitShas: ["old"],
      codeDeliveries: [{ recordedAt: 50, commits: [{ sha: "old" }] }],
      rounds: [{ openedAt: 10 }, { openedAt: 100 }],
    };
    location = "running";
    const asked: number[] = [];
    queued = (since) => {
      asked.push(since);
      return { waiting: false, landedShas: [] };
    };
    expect(await read(condition)).toBe("- q-1 to land - your next Restart Server");
    expect(asked).toEqual([100]);
  });

  it("keeps waiting while an open quest only landed in another repository", async () => {
    quest = { status: "in_progress", codeDeliveries: [{ recordedAt: 5, commits: [{ sha: "elsewhere" }] }] };
    location = "absent";
    expect(await read(condition)).toBe("- q-1 to land - your next Restart Server");
  });

  it("says so when the change can never go live, but keeps waiting while that is not known", async () => {
    location = "absent";
    expect(await read(condition)).toMatch(/^! q-1 is done, but none of its commits/);
    location = "unknown";
    expect(await read(condition)).toMatch(/^- /);
    quest = { status: "done", cancelled: true };
    expect(await read(condition)).toBe("! q-1 was cancelled");
  });
});

describe("idle", () => {
  const condition: TimerCondition = { event: "idle", target: "#7" };

  it("holds when the session finished or was archived", async () => {
    expect(await read(condition)).toBe("+ #7 finished its work");
    session = { id: "other", archived: false, finished: false };
    expect(await read(condition)).toBe("- #7 to finish its work");
    session = { id: "other", archived: true, finished: false };
    expect(await read(condition)).toBe("+ #7 was archived");
  });

  it("does not take a session a restart just cut off for a finished one", async () => {
    now = STARTED_AT + MINUTE;
    expect(await read(condition)).toBe("- #7 to finish its work");
  });

  it("refuses an unknown session and the waiting session itself", async () => {
    session = null;
    expect(await read(condition)).toMatch(/^! Session #7 does not exist/);
    session = { id: "me", archived: false, finished: false };
    expect(await read(condition)).toMatch(/^! A session cannot wait for itself/);
  });
});

it("online: holds while the machine is connected and refuses an unknown name", async () => {
  const condition: TimerCondition = { event: "online", target: "laptop" };
  expect(await read(condition)).toBe("- laptop to come online");
  machine = { online: true };
  expect(await read(condition)).toBe("+ laptop is online");
  machine = null;
  expect(await read(condition)).toBe("! No machine is named laptop");
});
