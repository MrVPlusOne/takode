import { describe, expect, it } from "vitest";
import type { SessionNotification } from "../session-types.js";
import type { SessionTimer } from "../timer-types.js";
import type { LeaderThreadStatus } from "../../shared/thread-status-marker.js";
import { questSources } from "../quest-source-index.js";
import {
  describeLeaderWaits,
  dueLeaderWaits,
  LeaderWaitChecks,
  leaderReadyForWaitCheck,
  UNBACKED_WAIT_MIN_AGE_MS,
  UNBACKED_WAKE_QUIET_MS,
  WAIT_CHECK_IDLE_GRACE_MS,
  type LeaderWaitChecksDeps,
  type LeaderWaitSweepSession,
  type WaitQuestInfo,
} from "./leader-wait-check.js";

// Waiting threads go stale when what they waited on ends somewhere the leader does not write
// (a side quest's result posted in the asking thread, a landing the queue completes, a request
// handed to a follow-up quest, another leader's quest). These tests pin which waits Takode
// raises, that the ask rides along with deliveries the leader gets anyway, when it wakes a
// leader on its own, and that it never changes the leader's status.

const DAY = 24 * 60 * 60 * 1000;
const NOW = 100 * DAY;
const THREAD = "topic:2bd59c8c";

function waiting(
  threadKey: string,
  summary: string,
  timestamp: number,
  messageId = `m-${threadKey}`,
): LeaderThreadStatus {
  return { kind: "waiting", label: "Thread Waiting", threadKey, summary, messageId, timestamp, updatedAt: timestamp };
}

function leader(
  statuses: LeaderThreadStatus[],
  overrides: Partial<LeaderWaitSweepSession> = {},
): LeaderWaitSweepSession {
  return {
    id: "leader-1",
    messageHistory: [{ type: "result", data: { stop_reason: "end_turn" }, timestamp: NOW - DAY } as never],
    notifications: [],
    board: new Map(),
    completedBoard: new Map(),
    pendingCodexInputs: [],
    isGenerating: false,
    pendingMessages: [],
    queuedTurnStarts: 0,
    state: { leaderThreadStatuses: Object.fromEntries(statuses.map((status) => [status.threadKey, status])) },
    ...overrides,
  };
}

function lookups(entries: Record<string, WaitQuestInfo>, timers: SessionTimer[] = []) {
  return { quest: (questId: string) => entries[questId] ?? null, timers };
}

describe("describeLeaderWaits", () => {
  it("calls a wait ended when its quest finished after the leader marked it", () => {
    // q-2920's thread said "waiting for the landing queue"; the queue completed the quest later.
    const session = leader([waiting("q-2920", "waiting for the landing queue", NOW - 5 * DAY)]);
    const [wait] = describeLeaderWaits(session, lookups({ "q-2920": { status: "done", completedAt: NOW - 4 * DAY } }));
    expect(wait!.state).toEqual({
      kind: "ended",
      why: "q-2920 is done",
      since: NOW - 4 * DAY,
      finishedQuestIds: ["q-2920"],
    });
  });

  it("counts quests named in the summary, and an open one backs the wait", () => {
    // The thread's own quest is done, but it waits on the follow-up its summary names.
    const session = leader([waiting("q-2497", "request in progress in q-2501", NOW - 5 * DAY)]);
    const [wait] = describeLeaderWaits(
      session,
      lookups({ "q-2497": { status: "done", completedAt: NOW - 6 * DAY }, "q-2501": { status: "in_progress" } }),
    );
    expect(wait!.questIds).toEqual(["q-2497", "q-2501"]);
    expect(wait!.state).toEqual({ kind: "backed", by: "q-2501 in progress" });
  });

  it("follows quests filed from the thread by this leader only", () => {
    // Main and quest keys are the same strings for every leader: another leader's quest filed
    // from its own q-9003 must not back or end this leader's q-9003.
    questSources.record([
      {
        questId: "q-9002",
        relationships: { startedFrom: { sessionId: "leader-1", messageId: "u7", threadKey: "q-9003" } } as never,
      },
      {
        questId: "q-9004",
        relationships: { startedFrom: { sessionId: "leader-2", messageId: "u9", threadKey: "q-9003" } } as never,
      },
    ]);
    const session = leader([waiting("q-9003", "baselines running", NOW - 3 * DAY)]);
    const [wait] = describeLeaderWaits(
      session,
      lookups({
        "q-9003": { status: "done", completedAt: NOW - 4 * DAY },
        "q-9002": { status: "refined" },
        "q-9004": { status: "in_progress" },
      }),
    );
    expect(wait!.questIds).toEqual(["q-9003", "q-9002"]);
    expect(wait!.state).toEqual({ kind: "backed", by: "q-9002 refined" });
  });

  it("backs Main's wait by board work only, not by quests filed from Main or timers mentioning main", () => {
    questSources.record([
      {
        questId: "q-9010",
        relationships: { startedFrom: { sessionId: "leader-1", messageId: "u3", threadKey: "main" } } as never,
      },
    ]);
    const status = waiting("main", "waiting for herd events", NOW - 3 * DAY);
    const timer = { id: "t1", title: "Check main branch CI", description: "" } as SessionTimer;
    const quests = lookups({ "q-9010": { status: "in_progress" } }, [timer]);
    expect(describeLeaderWaits(leader([status]), quests)[0]!.state.kind).toBe("unbacked");
    const busy = leader([status], { board: new Map([["q-1", { questId: "q-1", createdAt: 1 }]]) });
    expect(describeLeaderWaits(busy, quests)[0]!.state).toEqual({ kind: "backed", by: "work on your board" });
  });

  it("is backed by an open question or a timer for the thread", () => {
    const question = {
      id: "n-1",
      category: "needs-input",
      timestamp: NOW - DAY,
      messageId: null,
      threadKey: "q-5",
      questId: "q-5",
      done: false,
    } as SessionNotification;
    const done = { "q-5": { status: "done", completedAt: NOW - 4 * DAY } };
    const asked = leader([waiting("q-5", "your decision", NOW - 3 * DAY)], { notifications: [question] });
    expect(describeLeaderWaits(asked, lookups(done))[0]!.state).toEqual({ kind: "backed", by: "your open question" });

    const timer = { id: "t3", title: "Check q-5 run", description: "" } as SessionTimer;
    const timed = leader([waiting("q-5", "run finishing", NOW - 3 * DAY)]);
    expect(describeLeaderWaits(timed, lookups(done, [timer]))[0]!.state).toEqual({ kind: "backed", by: "timer t3" });
  });

  it("calls a wait ended when its question was answered or dismissed after the mark", () => {
    const closed = {
      id: "n-2",
      category: "needs-input",
      timestamp: NOW - 3 * DAY,
      messageId: null,
      threadKey: THREAD,
      done: true,
      doneAt: NOW - 2 * DAY,
    } as SessionNotification;
    const session = leader([waiting(THREAD, "Jiayi deciding on host size", NOW - 3 * DAY)], {
      notifications: [closed],
    });
    expect(describeLeaderWaits(session, lookups({}))[0]!.state).toEqual({
      kind: "ended",
      why: "your question there was answered or closed",
      since: NOW - 2 * DAY,
      finishedQuestIds: [],
    });
  });

  it("calls a wait with nothing tied to it unbacked, and skips Ready and folded-in threads", () => {
    // The quest finished before the mark, so the mark was about something else Takode cannot see.
    const ready = { ...waiting("q-8", "done", NOW - DAY), kind: "ready" as const, label: "Thread Ready" as const };
    const joined = waiting(THREAD, "investigating", NOW - 3 * DAY);
    const session = leader([waiting("q-7", "three investigations in Work", NOW - 3 * DAY), ready, joined]);
    const waits = describeLeaderWaits(session, {
      ...lookups({ "q-7": { status: "done", completedAt: NOW - 4 * DAY } }),
      threadPartOf: (key) => (key === THREAD ? "q-9100" : null),
    });
    expect(waits.map((wait) => [wait.threadKey, wait.state.kind])).toEqual([["q-7", "unbacked"]]);
  });
});

describe("dueLeaderWaits", () => {
  const status = waiting("q-1", "landing", NOW - 2 * DAY, "m-1");
  const ended = { kind: "ended", why: "q-1 is done", since: NOW - DAY, finishedQuestIds: ["q-1"] };

  it("raises an ended wait once a day per mark, and at once after the leader marks it anew", () => {
    const wait = { threadKey: "q-1", status, questIds: ["q-1"], state: ended as never };
    expect(dueLeaderWaits([wait], undefined, NOW)).toEqual([wait]);
    expect(dueLeaderWaits([wait], { "q-1": { messageId: "m-1", remindedAt: NOW - 1000 } }, NOW)).toEqual([]);
    // Left unsettled (the turn failed or skipped it): asked again a day later.
    expect(dueLeaderWaits([wait], { "q-1": { messageId: "m-1", remindedAt: NOW - DAY } }, NOW)).toEqual([wait]);
    const remarked = { ...wait, status: { ...status, messageId: "m-2" } };
    expect(dueLeaderWaits([remarked], { "q-1": { messageId: "m-1", remindedAt: NOW - 1000 } }, NOW)).toEqual([
      remarked,
    ]);
  });

  it("raises an unbacked wait only after a day, then once a day; never a backed one", () => {
    const fresh = {
      threadKey: "q-1",
      status: { ...status, timestamp: NOW - UNBACKED_WAIT_MIN_AGE_MS + 1 },
      questIds: [],
      state: { kind: "unbacked" } as const,
    };
    const old = { ...fresh, status };
    const backed = { ...old, state: { kind: "backed", by: "q-2 in progress" } as const };
    expect(dueLeaderWaits([fresh, backed], undefined, NOW)).toEqual([]);
    expect(dueLeaderWaits([old], { "q-1": { messageId: "m-1", remindedAt: NOW - DAY + 1 } }, NOW)).toEqual([]);
    expect(dueLeaderWaits([old], { "q-1": { messageId: "m-1", remindedAt: NOW - DAY } }, NOW)).toEqual([old]);
  });
});

describe("leaderReadyForWaitCheck", () => {
  it("waits until the leader is idle, has nothing queued and has been quiet a while", () => {
    expect(leaderReadyForWaitCheck(leader([]), NOW)).toBe(true);
    expect(leaderReadyForWaitCheck(leader([], { isGenerating: true }), NOW)).toBe(false);
    expect(leaderReadyForWaitCheck(leader([], { pendingMessages: ["hi"] }), NOW)).toBe(false);
    expect(leaderReadyForWaitCheck(leader([], { queuedTurnStarts: 1 }), NOW)).toBe(false);
    const recent = leader([], {
      messageHistory: [{ type: "result", data: {}, timestamp: NOW - WAIT_CHECK_IDLE_GRACE_MS + 1 } as never],
    });
    expect(leaderReadyForWaitCheck(recent, NOW)).toBe(false);
  });

  it("leaves a leader whose last turn was interrupted alone, however the interrupt was recorded", () => {
    // An interrupt means the user is steering the leader; a reminder would cut in. Claude
    // results often carry only the `interrupted` flag Takode adds, not an interrupt stop reason.
    for (const result of [
      { type: "result", data: { stop_reason: "interrupted" }, timestamp: NOW - DAY },
      { type: "result", data: { stop_reason: "end_turn" }, interrupted: true, timestamp: NOW - DAY },
    ]) {
      expect(leaderReadyForWaitCheck(leader([], { messageHistory: [result as never] }), NOW)).toBe(false);
    }
  });
});

describe("LeaderWaitChecks", () => {
  function setup(sessions: LeaderWaitSweepSession[], overrides: Partial<LeaderWaitChecksDeps> = {}) {
    const injected: Array<{ sessionId: string; content: string; threadKey: string }> = [];
    const checks = new LeaderWaitChecks({
      sessions: () => sessions,
      listQuests: async () => [{ questId: "q-2920", status: "done", completedAt: NOW - 4 * DAY }],
      timersFor: () => [],
      isActiveLeader: () => true,
      isPaused: () => false,
      isStopping: () => false,
      herdDeliveryPending: () => false,
      inject: (session, content, route) => {
        injected.push({ sessionId: session.id, content, threadKey: route.threadKey });
        return "sent";
      },
      persistSession: () => {},
      ...overrides,
    });
    return { checks, injected };
  }
  const landingWait = () => waiting("q-2920", "waiting for the landing queue", NOW - 5 * DAY);

  it("adds the ask to a delivery and records it only when the delivery was accepted", async () => {
    const session = leader([landingWait()]);
    const { checks } = setup([session]);
    // Quest states are not known before the first read, so nothing is judged.
    expect(checks.rideAlong(session, NOW)).toBeNull();
    await checks.refresh();

    const ask = checks.rideAlong(session, NOW)!;
    expect(ask.text).toContain("- q-2920, Waiting since");
    expect(ask.text).toContain("q-2920 is done");
    // Not recorded yet: a failed delivery leaves the ask for the next one.
    expect(checks.rideAlong(session, NOW)).not.toBeNull();
    ask.record();
    expect(checks.rideAlong(session, NOW)).toBeNull();
    expect(session.state.leaderThreadStatuses!["q-2920"]!.kind).toBe("waiting");
  });

  it("wakes an idle leader alone only when no delivery carried the ask, then stays quiet", async () => {
    const session = leader([landingWait()]);
    const { checks, injected } = setup([session]);
    expect(await checks.sweep(NOW)).toEqual(["leader-1"]);
    expect(injected).toEqual([expect.objectContaining({ sessionId: "leader-1", threadKey: "q-2920" })]);
    expect(await checks.sweep(NOW + 60_000)).toEqual([]);
    expect(injected).toHaveLength(1);
  });

  it("does not wake a leader that is paused, about to get a herd delivery, or whose server is stopping", async () => {
    for (const overrides of [
      { isPaused: () => true },
      { herdDeliveryPending: () => true },
      { isStopping: () => true },
      { isActiveLeader: () => false },
    ] satisfies Partial<LeaderWaitChecksDeps>[]) {
      const session = leader([landingWait()]);
      const { checks, injected } = setup([session], overrides);
      expect(await checks.sweep(NOW)).toEqual([]);
      expect(injected).toEqual([]);
      expect(session.state.leaderWaitReminders).toBeUndefined();
    }
  });

  it("keeps the ask when the wake could not be delivered", async () => {
    const session = leader([landingWait()]);
    const { checks } = setup([session], { inject: () => "paused_queued" });
    expect(await checks.sweep(NOW)).toEqual([]);
    expect(session.state.leaderWaitReminders).toBeUndefined();
  });

  it("lets a just-ended wait wait for the finished quest's own news", async () => {
    // The quest finished a moment ago, or its worker is still ending its turn: that worker's event
    // reaches the leader soon and carries the ask, so no separate wake.
    const recent = leader([landingWait()]);
    const justDone = setup([recent], {
      listQuests: async () => [{ questId: "q-2920", status: "done", completedAt: NOW - WAIT_CHECK_IDLE_GRACE_MS + 1 }],
    });
    expect(await justDone.checks.sweep(NOW)).toEqual([]);

    const worker = { ...leader([]), id: "worker-1", isGenerating: true };
    const owner = leader([landingWait()], { completedBoard: new Map([["q-2920", { worker: "worker-1" }]]) });
    expect(await setup([owner, worker]).checks.sweep(NOW)).toEqual([]);
  });

  it("wakes a leader for unbacked waits only after an hour without deliveries, in one message on Main", async () => {
    const statuses = [waiting("q-7", "investigations", NOW - 3 * DAY), waiting(THREAD, "asking", NOW - 3 * DAY)];
    const quests = async () => [{ questId: "q-7", status: "done", completedAt: NOW - 4 * DAY }];
    const recent = leader(statuses, {
      messageHistory: [{ type: "result", data: {}, timestamp: NOW - UNBACKED_WAKE_QUIET_MS + 1 } as never],
    });
    expect(await setup([recent], { listQuests: quests }).checks.sweep(NOW)).toEqual([]);

    const quiet = leader(statuses);
    const { checks, injected } = setup([quiet], { listQuests: quests });
    expect(await checks.sweep(NOW)).toEqual(["leader-1"]);
    expect(injected[0]!.threadKey).toBe("main");
    expect(injected[0]!.content).toContain("2 threads you marked Waiting");
  });
});
