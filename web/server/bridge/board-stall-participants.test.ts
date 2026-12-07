import { describe, expect, it } from "vitest";
import type { ResourceLeaseWait } from "../resource-lease-types.js";
import type { BackgroundTaskInfo } from "./adapter-interface.js";
import { describeSessionWaits } from "../../shared/session-waits.js";
import {
  backgroundWaitEndsAt,
  formatOverdueBackgroundJobs,
  listSessionWaits,
  mergeBackgroundTasks,
} from "./board-stall-participants.js";

// listSessionWaits feeds the `waits` list behind the waiting icons and text that
// sidebar rows, the top bar, the work board's worker column and the feed's waiting
// chip show for a session. It reads the same signals as the board stall check
// (background jobs, landing runs, lease queues), so a worker the board treats as
// waiting never looks idle. describeSessionWaits turns the list into that text.
function waitText(opts: { jobs?: BackgroundTaskInfo[]; landing?: boolean; waits?: Partial<ResourceLeaseWait>[] }) {
  return describeSessionWaits(waitList(opts));
}
function waitList(opts: { jobs?: BackgroundTaskInfo[]; landing?: boolean; waits?: Partial<ResourceLeaseWait>[] }) {
  return listSessionWaits("worker", {
    getBackgroundTasks: () => (opts.jobs ? { tasks: opts.jobs, changedAt: 0 } : null),
    isLandingActive: () => opts.landing ?? false,
    getLeaseWaits: () =>
      (opts.waits ?? []).map((wait) => ({
        resourceKey: "port:takode:jiayi",
        holderSessionIds: ["holder"],
        position: 1,
        ...wait,
      })),
  });
}
const job = (taskId: string, description: string): BackgroundTaskInfo => ({ taskId, description, startedAt: 0 });

describe("listSessionWaits", () => {
  it("returns null for a session waiting on nothing, so it keeps the plain idle dot", () => {
    expect(waitText({})).toBeNull();
    expect(waitText({ jobs: [] })).toBeNull();
  });

  it("names the quest whose User Checkpoint holds the worker for the user's answer", () => {
    const row = { questId: "q-7", worker: "worker", status: "USER_CHECKPOINTING", waitForInput: ["n-2"] };
    const waits = listSessionWaits("worker", {
      listBoardSessions: () => [{ board: new Map([["q-7", { ...row, createdAt: 1, updatedAt: 1 }]]) }],
    });
    expect(waits).toEqual([{ kind: "answer", questId: "q-7" }]);
    expect(describeSessionWaits(waits)).toBe("user's answer on q-7");
  });

  it("names background jobs by their descriptions", () => {
    expect(waitText({ jobs: [job("gate", "Run full gate")] })).toBe('background job "Run full gate"');
    expect(waitText({ jobs: [job("gate", "Run full gate"), job("dev", " Dev server ")] })).toBe(
      '2 background jobs: "Run full gate", "Dev server"',
    );
    // Claude can report a task without a description.
    expect(waitText({ jobs: [job("anon", "")] })).toBe("background job");
  });

  it("shows the session's place in each lease queue", () => {
    expect(
      waitText({
        waits: [{ resourceKey: "full-suite:takode@devbox", position: 2 }, { resourceKey: "agent-browser" }],
      }),
    ).toBe("full-suite:takode@devbox (#2 in line); agent-browser (#1 in line)");
  });

  it("names an active landing run of the session's change next to its lease queues", () => {
    // Submitting no longer queues the session for the port lease (the queue holds it
    // itself), so a session waits on its landing run only while its change is in one.
    expect(waitText({ landing: true })).toBe("landing run");
    expect(waitText({ landing: true, waits: [{ resourceKey: "agent-browser" }] })).toBe(
      "landing run; agent-browser (#1 in line)",
    );
  });

  it("keeps each job's start so the feed chip can show how long it has run", () => {
    expect(waitList({ jobs: [{ taskId: "gate", description: " Run full gate ", startedAt: 1_000 }] })).toEqual([
      { kind: "job", description: "Run full gate", startedAt: 1_000 },
    ]);
  });

  it("lists background jobs first when a session waits on several things", () => {
    expect(waitText({ jobs: [job("gate", "Run full gate")], waits: [{ resourceKey: "agent-browser" }] })).toBe(
      'background job "Run full gate"; agent-browser (#1 in line)',
    );
  });
});

describe("background job waits", () => {
  const MINUTE = 60_000;

  // An idle worker's background job is a legitimate wait for 30 minutes from its
  // start, or from its latest sign of life (a takode exec command's newest
  // output), so a long command that keeps working never reads as a stall while
  // one that went silent still does.
  it("counts from a job's start or its latest sign of life, whichever is later", () => {
    expect(backgroundWaitEndsAt({ backgroundJobs: [] })).toBe(0);
    expect(backgroundWaitEndsAt({ backgroundJobs: [job("gate", "Run full gate")] })).toBe(30 * MINUTE);
    const command = { taskId: "x-3", description: "takode exec on cobalt: make", startedAt: 0, activeAt: 90 * MINUTE };
    expect(backgroundWaitEndsAt({ backgroundJobs: [command] })).toBe(120 * MINUTE);
  });

  // A job started with `--notify-after <estimate>` (takode run or takode exec) is expected to take
  // that long, so a long quiet wait isn't reported as a stall before then: the soft limit wakes the
  // session at that time. A shorter estimate keeps the usual 30 minutes.
  it("waits for a job at least as long as its session said it would take", () => {
    const bench = { ...job("run-1", "takode run: python bench.py"), expectedMs: 3 * 60 * MINUTE };
    expect(backgroundWaitEndsAt({ backgroundJobs: [bench] })).toBe(180 * MINUTE);
    expect(backgroundWaitEndsAt({ backgroundJobs: [{ ...bench, expectedMs: 5 * MINUTE }] })).toBe(30 * MINUTE);
    // Past it, the alert says the job outran its estimate rather than "over 30m".
    expect(formatOverdueBackgroundJobs([bench])).toBe(
      "background job running past its expected time (takode run: python bench.py)",
    );
    expect(formatOverdueBackgroundJobs([job("gate", "Run full gate")])).toBe(
      "background job running over 30m (Run full gate)",
    );
  });

  // A session's jobs come from its Claude backend and from takode exec; the
  // board and the waits list see them together.
  it("merges a session's jobs from several sources", () => {
    const claude = { tasks: [job("gate", "Run full gate")], changedAt: 5 };
    const exec = { tasks: [job("x-1", "takode exec on cobalt: make")], changedAt: 9 };
    expect(mergeBackgroundTasks(null, undefined)).toBeNull();
    expect(mergeBackgroundTasks(claude, null)).toBe(claude);
    expect(mergeBackgroundTasks(claude, exec)).toEqual({ tasks: [...claude.tasks, ...exec.tasks], changedAt: 9 });
  });
});
