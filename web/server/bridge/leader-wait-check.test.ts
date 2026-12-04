import { describe, expect, it } from "vitest";
import type { BrowserIncomingMessage, SessionNotification } from "../session-types.js";
import type { SessionTimer } from "../timer-types.js";
import type { LeaderThreadStatus } from "../../shared/thread-status-marker.js";
import { THREAD_WAIT_CHECK_SOURCE } from "../../shared/thread-wait-check.js";
import { questSources } from "../quest-source-index.js";
import {
  buildLeaderWaitReminder,
  describeLeaderWaits,
  dueLeaderWaits,
  finishedQuestWaitNote,
  leaderReadyForWaitCheck,
  sweepLeaderWaitChecks,
  UNBACKED_WAIT_MIN_AGE_MS,
  WAIT_CHECK_IDLE_GRACE_MS,
  type LeaderWaitSweepSession,
  type WaitQuestInfo,
} from "./leader-wait-check.js";

// Waiting threads go stale when what they waited on ends somewhere the leader does not write
// (a side quest's result posted in the asking thread, a landing the queue completes, a request
// handed to a follow-up quest, another leader's quest). These tests pin which waits Takode
// raises, when, and that it only asks: the leader's status is never changed.

const DAY = 24 * 60 * 60 * 1000;
const NOW = 100 * DAY;
const THREAD = "topic:2bd59c8c";

function waiting(
  threadKey: string,
  summary: string,
  timestamp: number,
  messageId = `m-${threadKey}`,
): LeaderThreadStatus {
  return {
    kind: "waiting",
    label: "Thread Waiting",
    threadKey,
    summary,
    messageId,
    timestamp,
    updatedAt: timestamp,
  };
}

function leader(
  statuses: LeaderThreadStatus[],
  overrides: Partial<LeaderWaitSweepSession> = {},
): LeaderWaitSweepSession {
  return {
    id: "leader-1",
    messageHistory: [
      {
        type: "result",
        data: { stop_reason: "end_turn" },
        timestamp: NOW - DAY,
      } as never,
    ],
    notifications: [],
    board: new Map(),
    pendingCodexInputs: [],
    isGenerating: false,
    pendingMessages: [],
    queuedTurnStarts: 0,
    state: {
      leaderThreadStatuses: Object.fromEntries(statuses.map((status) => [status.threadKey, status])),
    },
    ...overrides,
  };
}

function quests(entries: Record<string, WaitQuestInfo>) {
  return async (questId: string) => entries[questId] ?? null;
}

describe("describeLeaderWaits", () => {
  it("calls a wait ended when its quest finished after the leader marked it", async () => {
    // q-2920's thread said "waiting for the landing queue"; the queue completed the quest later.
    const session = leader([waiting("q-2920", "waiting for the landing queue", NOW - 5 * DAY)]);
    const [wait] = await describeLeaderWaits(session, {
      loadQuest: quests({
        "q-2920": { status: "done", completedAt: NOW - 4 * DAY },
      }),
      timers: [],
    });
    expect(wait!.state).toEqual({ kind: "ended", why: "q-2920 is done" });
  });

  it("counts quests named in the summary, and an open one backs the wait", async () => {
    // The thread's own quest is done, but it waits on the follow-up its summary names.
    const session = leader([waiting("q-2497", "request in progress in q-2501", NOW - 5 * DAY)]);
    const loadQuest = quests({
      "q-2497": { status: "done", completedAt: NOW - 6 * DAY },
      "q-2501": { status: "in_progress" },
    });
    const [wait] = await describeLeaderWaits(session, {
      loadQuest,
      timers: [],
    });
    expect(wait!.questIds).toEqual(["q-2497", "q-2501"]);
    expect(wait!.state).toEqual({ kind: "backed", by: "q-2501 in progress" });
  });

  it("follows requests handed off to a quest", async () => {
    // t-89's decision was answered and handed to a new quest; the thread was never written in again.
    const handedOff = {
      type: "user_message",
      id: "u561",
      content: "Use xhigh",
      timestamp: NOW - 9 * DAY,
      threadKey: THREAD,
      threadRefs: [
        {
          threadKey: "q-9001",
          questId: "q-9001",
          source: "explicit",
          attachedAt: NOW - 9 * DAY,
        },
      ],
    } as BrowserIncomingMessage;
    const session = leader([waiting(THREAD, "reasoning-effort decision", NOW - 10 * DAY)], {
      messageHistory: [handedOff],
    });
    const [wait] = await describeLeaderWaits(session, {
      loadQuest: quests({
        "q-9001": { status: "done", completedAt: NOW - 2 * DAY },
      }),
      timers: [],
    });
    expect(wait!.questIds).toEqual(["q-9001"]);
    expect(wait!.state).toEqual({ kind: "ended", why: "q-9001 is done" });
  });

  it("follows side quests filed from the thread", async () => {
    questSources.record([
      {
        questId: "q-9002",
        relationships: {
          startedFrom: {
            sessionId: "leader-1",
            messageId: "u7",
            threadKey: "q-9003",
          },
        } as never,
      },
    ]);
    const session = leader([waiting("q-9003", "baselines running", NOW - 3 * DAY)]);
    const [wait] = await describeLeaderWaits(session, {
      loadQuest: quests({
        "q-9003": { status: "done", completedAt: NOW - 4 * DAY },
        "q-9002": { status: "refined" },
      }),
      timers: [],
    });
    expect(wait!.state).toEqual({ kind: "backed", by: "q-9002 refined" });
  });

  it("is backed by an open question or a timer for the thread", async () => {
    const question = {
      id: "n-1",
      category: "needs-input",
      timestamp: NOW - DAY,
      messageId: null,
      threadKey: "q-5",
      questId: "q-5",
      done: false,
    } as SessionNotification;
    const asked = leader([waiting("q-5", "your decision", NOW - 3 * DAY)], {
      notifications: [question],
    });
    const done = quests({
      "q-5": { status: "done", completedAt: NOW - 4 * DAY },
    });
    expect((await describeLeaderWaits(asked, { loadQuest: done, timers: [] }))[0]!.state).toEqual({
      kind: "backed",
      by: "your open question",
    });

    const timer = {
      id: "t3",
      title: "Check q-5 run",
      description: "",
    } as SessionTimer;
    const timed = leader([waiting("q-5", "run finishing", NOW - 3 * DAY)]);
    expect((await describeLeaderWaits(timed, { loadQuest: done, timers: [timer] }))[0]!.state).toEqual({
      kind: "backed",
      by: "timer t3",
    });
  });

  it("backs Main's wait for herd events while the board has work", async () => {
    const status = waiting("main", "waiting for herd events", NOW - 3 * DAY);
    const busy = leader([status], {
      board: new Map([["q-1", { questId: "q-1", createdAt: 1 }]]),
    });
    const idle = leader([status]);
    const load = quests({});
    expect((await describeLeaderWaits(busy, { loadQuest: load, timers: [] }))[0]!.state.kind).toBe("backed");
    expect((await describeLeaderWaits(idle, { loadQuest: load, timers: [] }))[0]!.state.kind).toBe("unbacked");
  });

  it("calls a wait ended when its question was answered after the mark", async () => {
    const answered = {
      id: "n-2",
      category: "needs-input",
      timestamp: NOW - 3 * DAY,
      messageId: null,
      threadKey: THREAD,
      done: true,
      doneAt: NOW - 2 * DAY,
    } as SessionNotification;
    const session = leader([waiting(THREAD, "Jiayi deciding on host size", NOW - 3 * DAY)], {
      notifications: [answered],
    });
    const [wait] = await describeLeaderWaits(session, {
      loadQuest: quests({}),
      timers: [],
    });
    expect(wait!.state).toEqual({
      kind: "ended",
      why: "your question there was answered",
    });
  });

  it("calls a wait with nothing tied to it unbacked, and ignores Ready threads", async () => {
    // The quest finished before the mark, so the mark was about something else Takode cannot see.
    const ready = {
      ...waiting("q-8", "done", NOW - DAY),
      kind: "ready" as const,
      label: "Thread Ready" as const,
    };
    const session = leader([waiting("q-7", "three investigations in Work", NOW - 3 * DAY), ready]);
    const waits = await describeLeaderWaits(session, {
      loadQuest: quests({
        "q-7": { status: "done", completedAt: NOW - 4 * DAY },
      }),
      timers: [],
    });
    expect(waits.map((wait) => [wait.threadKey, wait.state.kind])).toEqual([["q-7", "unbacked"]]);
  });
});

describe("dueLeaderWaits", () => {
  const ended = { kind: "ended", why: "q-1 is done" } as const;
  const status = waiting("q-1", "landing", NOW - 2 * DAY, "m-1");

  it("raises an ended wait once per mark, and again after the leader marks it anew", () => {
    const wait = { threadKey: "q-1", status, questIds: ["q-1"], state: ended };
    expect(dueLeaderWaits([wait], undefined, NOW)).toEqual([wait]);
    expect(dueLeaderWaits([wait], { "q-1": { messageId: "m-1", remindedAt: NOW - 1000 } }, NOW)).toEqual([]);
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
    const backed = {
      ...old,
      state: { kind: "backed", by: "q-2 in progress" } as const,
    };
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
      messageHistory: [
        {
          type: "result",
          data: {},
          timestamp: NOW - WAIT_CHECK_IDLE_GRACE_MS + 1,
        } as never,
      ],
    });
    expect(leaderReadyForWaitCheck(recent, NOW)).toBe(false);
  });

  it("leaves a leader whose last turn was interrupted alone", () => {
    // An interrupt means the user is steering the leader; a reminder would cut in.
    const interrupted = leader([], {
      messageHistory: [
        {
          type: "result",
          data: { stop_reason: "interrupted" },
          timestamp: NOW - DAY,
        } as never,
      ],
    });
    expect(leaderReadyForWaitCheck(interrupted, NOW)).toBe(false);
  });
});

describe("sweepLeaderWaitChecks", () => {
  function deps(overrides: Partial<Parameters<typeof sweepLeaderWaitChecks>[2]> = {}) {
    const injected: Array<{
      sessionId: string;
      content: string;
      threadKey: string;
      source: string;
    }> = [];
    return {
      injected,
      deps: {
        isActiveLeader: () => true,
        loadQuest: quests({
          "q-2920": { status: "done", completedAt: NOW - 4 * DAY },
        }),
        timersFor: () => [],
        inject: (session: LeaderWaitSweepSession, message: ReturnType<typeof buildLeaderWaitReminder>) =>
          injected.push({
            sessionId: session.id,
            content: message.content,
            threadKey: message.route.threadKey,
            source: message.agentSource.sessionId,
          }),
        persistSession: () => {},
        ...overrides,
      },
    };
  }

  it("wakes an idle leader once with the threads to settle, leaving their status alone", async () => {
    const session = leader([waiting("q-2920", "waiting for the landing queue", NOW - 5 * DAY)]);
    const { injected, deps: sweepDeps } = deps();
    expect(await sweepLeaderWaitChecks([session], NOW, sweepDeps)).toEqual(["leader-1"]);
    expect(injected).toHaveLength(1);
    expect(injected[0]).toMatchObject({
      threadKey: "q-2920",
      source: THREAD_WAIT_CHECK_SOURCE.sessionId,
    });
    expect(injected[0]!.content).toContain("- q-2920, Waiting since");
    expect(injected[0]!.content).toContain("q-2920 is done");
    expect(session.state.leaderThreadStatuses!["q-2920"]!.kind).toBe("waiting");

    // Already raised for this mark: the next sweep stays quiet.
    expect(await sweepLeaderWaitChecks([session], NOW + 60_000, sweepDeps)).toEqual([]);
    expect(injected).toHaveLength(1);
  });

  it("skips sessions that are not active leaders, and busy leaders", async () => {
    const status = waiting("q-2920", "waiting for the landing queue", NOW - 5 * DAY);
    const notLeader = deps({ isActiveLeader: () => false });
    expect(await sweepLeaderWaitChecks([leader([status])], NOW, notLeader.deps)).toEqual([]);
    const busy = deps();
    expect(await sweepLeaderWaitChecks([leader([status], { isGenerating: true })], NOW, busy.deps)).toEqual([]);
    expect([...notLeader.injected, ...busy.injected]).toEqual([]);
  });
});

describe("finishedQuestWaitNote", () => {
  it("asks to settle a finished quest's thread only while it is Waiting", () => {
    const statuses = { "q-12": waiting("q-12", "waiting for landing", NOW) };
    expect(finishedQuestWaitNote(statuses, "q-12")).toContain(
      'Your thread q-12 is still marked Waiting ("waiting for landing")',
    );
    expect(finishedQuestWaitNote(statuses, "q-13")).toBeNull();
    const ready = {
      "q-12": {
        ...statuses["q-12"],
        kind: "ready" as const,
        label: "Thread Ready" as const,
      },
    };
    expect(finishedQuestWaitNote(ready, "q-12")).toBeNull();
  });
});
