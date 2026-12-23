// @vitest-environment jsdom
/**
 * Who the status row holds besides the leader's quest tabs: its other threads, the leader log
 * while something from Main still waits there, and questions other sessions (its workers) ask about
 * its quests, which open the question where it was asked.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
const needsInput = vi.hoisted(() => ({ entries: [] as unknown[] }));
vi.mock("../hooks/useGlobalNeedsInputEntries.js", () => ({
  useGlobalNeedsInputEntries: () => ({ entries: needsInput.entries, mutedEntries: [], sdkSessions: [] }),
}));
const openAttentionItem = vi.hoisted(() => vi.fn());
vi.mock("../hooks/useNextAttention.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../hooks/useNextAttention.js")>()),
  openAttentionItem,
}));
vi.mock("./sidebar-threads/LeaderThreadsList.js", () => ({
  LeaderThreadsList: ({ leaderId, section }: { leaderId: string; section?: string }) => (
    <div data-testid="leader-section">{`${leaderId}:${section}`}</div>
  ),
}));
const threads = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock("../utils/leader-threads.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/leader-threads.js")>()),
  useLeaderThreads: () => threads.list,
}));
import { useStore } from "../store.js";
import type { LeaderThreadStatus } from "../../shared/thread-status-marker.js";
import {
  createLeaderThreadTabsProjectionEnvelope,
  createLeaderThreadTabsProjectionTab,
  createLeaderThreadTabsProjectionValue,
} from "../test-fixtures/leader-thread-tabs-projection.js";
import { ThreadTabRail, useLeaderThreadChips, type PrimaryThreadChip } from "./WorkBoardThreadTabs.js";

afterEach(() => {
  cleanup();
  needsInput.entries = [];
  threads.list = [];
  openAttentionItem.mockReset();
  latestMembers = [];
  useStore.setState({ sdkSessions: [], syncedProjectionValues: new Map(), syncedProjectionKeys: new Set() } as never);
});

/** The row's members as the rail computes them (`useLeaderThreadChips`), from the last render. */
let latestMembers: PrimaryThreadChip[] = [];
function MembersProbe(props: Parameters<typeof useLeaderThreadChips>[0]) {
  latestMembers = useLeaderThreadChips(props);
  return null;
}

function chip(threadKey: string, overrides: Partial<PrimaryThreadChip> = {}): PrimaryThreadChip {
  return {
    threadKey,
    questId: threadKey,
    title: `Title ${threadKey}`,
    needsInput: false,
    mutedNeedsInput: false,
    blueNudge: false,
    canClose: false,
    updatedAt: 0,
    ...overrides,
  };
}

function question(sessionId: string, sessionNum: number, questId: string, timestamp = 5) {
  return {
    sessionId,
    sessionNum,
    sessionName: `Worker ${sessionNum}`,
    notification: {
      id: `n-${sessionId}`,
      category: "needs-input",
      summary: "Resume?",
      timestamp,
      questId,
      done: false,
    },
  };
}

function renderRail(
  tabs: PrimaryThreadChip[],
  mainState?: PrimaryThreadChip,
  threadStatuses?: Record<string, LeaderThreadStatus>,
) {
  const onSelectThread = vi.fn();
  render(
    <>
      <ThreadTabRail
        tabs={tabs}
        mainState={mainState}
        threadStatuses={threadStatuses}
        sessionId="leader"
        currentThreadKey="main"
        onSelectThread={onSelectThread}
        board={{ helpers: null, open: false, dots: [], onToggle: () => {} }}
      />
      <MembersProbe
        sessionId="leader"
        tabs={tabs}
        {...(mainState ? { mainState } : {})}
        currentThreadKey="main"
        {...(threadStatuses ? { threadStatuses } : {})}
      />
    </>,
  );
  return onSelectThread;
}

/** The leader as the attention rows know it: listed, with these quests in its tabs. */
function leaderWithTabs(threadKeys: string[]) {
  useStore.setState({
    sdkSessions: [{ sessionId: "leader", isOrchestrator: true, state: "connected", cwd: "/", createdAt: 1 }],
  } as never);
  useStore.getState().applySyncedProjectionSnapshot(
    createLeaderThreadTabsProjectionEnvelope({
      key: "leader",
      value: createLeaderThreadTabsProjectionValue({
        tabs: threadKeys.map((threadKey) => createLeaderThreadTabsProjectionTab(threadKey)),
      }),
    }),
  );
}

const groupTab = (group: string) =>
  screen.getAllByTestId("thread-tab-group-chip").find((chip) => chip.dataset.group === group);

describe("ThreadTabRail members", () => {
  it("leaves cancelled quests out of the row and its members", () => {
    // Jiayi (Nov 1): a cancelled quest showed as "Not on board" in Idle. It leaves every thread
    // list; search, Questmaster, links and its own thread still reach it.
    useStore.getState().upsertQuestTitlePreview({ questId: "q-7", title: "Dropped", version: 2, cancelled: true });
    try {
      renderRail([chip("q-7", { completed: true }), chip("q-8", { completed: true })]);
      expect(groupTab("idle")!.dataset.count).toBe("1");
      expect(latestMembers.map((member) => member.threadKey)).toEqual(["q-8"]);
    } finally {
      useStore.setState({ questTitlePreviews: new Map() });
    }
  });

  it("puts a worker's question about one of the leader's quests under Your turn, opening the question", () => {
    // q-4 is the leader's; q-99 is not.
    needsInput.entries = [question("worker-1", 3301, "q-4"), question("worker-2", 3302, "q-99")];
    leaderWithTabs(["q-4", "q-5"]);
    renderRail([chip("q-4", { title: "Compress old histories" }), chip("q-5")]);
    const turn = groupTab("needs-input")!;
    expect(turn.dataset.count).toBe("1");
    fireEvent.contextMenu(turn, { clientX: 1, clientY: 1 });
    expect(screen.getByTestId("leader-section").textContent).toBe("leader:turn");
    const member = latestMembers.find((candidate) => candidate.threadKey === "q-4")!;
    expect(member).toMatchObject({ title: "Compress old histories", stateLabel: "Question from #3301" });
    fireEvent.click(turn);
    expect(openAttentionItem).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "needs-input", sessionId: "worker-1" }),
      expect.anything(),
    );
  });

  it("holds the leader's other threads and the leader log while Main has a question", () => {
    threads.list = [
      {
        id: "aa11",
        key: "topic:aa11",
        name: "Tailscale on the phone",
        leaderId: "leader",
        createdAt: 1,
        activityAt: 9,
      },
      // A thread whose first message never arrived is no conversation yet.
      {
        id: "bb22",
        key: "topic:bb22",
        name: "Never sent",
        leaderId: "leader",
        createdAt: 1,
        activityAt: 1,
        empty: true,
      },
    ];
    leaderWithTabs(["q-4"]);
    const main = question("leader", 1, "main");
    needsInput.entries = [{ ...main, notification: { ...main.notification, questId: undefined, threadKey: "main" } }];
    const onSelect = renderRail([chip("q-4")], chip("main", { questId: undefined, title: "Main", needsInput: true }));
    const keys = latestMembers.map((member) => member.threadKey);
    expect(keys).toEqual(["q-4", "topic:aa11", "all"]);
    // Main's question is read in the leader log.
    fireEvent.click(groupTab("needs-input")!);
    expect(onSelect).toHaveBeenCalledWith("all");
  });

  it("puts an idle thread under Idle and the one the leader is answering in under In progress", () => {
    // Jiayi: idle threads under In progress weren't making progress. A thread is In progress only
    // while the leader writes in it (quests: while the board says they run).
    threads.list = [
      { id: "aa11", key: "topic:aa11", name: "Answering now", leaderId: "leader", createdAt: 1, activityAt: 9 },
      { id: "cc33", key: "topic:cc33", name: "Quiet", leaderId: "leader", createdAt: 1, activityAt: 5 },
    ];
    useStore.setState({
      sessionStatus: new Map([["leader", "running"]]),
      activeTurnRoutes: new Map([["leader", { threadKey: "topic:aa11" }]]),
    } as never);
    try {
      renderRail([]);
      const members = Object.fromEntries(latestMembers.map((member) => [member.threadKey, member.running]));
      expect(members).toEqual({ "topic:aa11": true, "topic:cc33": false });
      expect(screen.getAllByTestId("thread-tab-group-chip").map((chip) => chip.dataset.group)).toEqual([
        "idle",
        "in-progress",
      ]);
    } finally {
      useStore.setState({ sessionStatus: new Map(), activeTurnRoutes: new Map() } as never);
    }
  });

  it("counts a thread the leader marked Waiting as In progress, even when its quest is done", () => {
    // Jiayi (Nov 25): a done quest's thread that waits on its side quests sat under Idle. A thread
    // is In progress while the leader's latest status for it is Waiting; Ready or no status is Idle.
    const status = (threadKey: string, kind: "waiting" | "ready"): LeaderThreadStatus => ({
      kind,
      label: kind === "waiting" ? "Thread Waiting" : "Thread Ready",
      threadKey,
      summary: "side quests running",
      messageId: `m-${threadKey}`,
      timestamp: 1,
      updatedAt: 1,
    });
    // The board runs no quest: only statuses can make these threads In progress.
    useStore.getState().applySyncedProjectionSnapshot(
      createLeaderThreadTabsProjectionEnvelope({
        key: "leader",
        value: { ...createLeaderThreadTabsProjectionValue(), runningQuestIds: [] },
      }),
    );
    threads.list = [
      {
        id: "aa11",
        key: "topic:aa11",
        name: "Waiting thread",
        leaderId: "leader",
        createdAt: 1,
        activityAt: 9,
        status: status("topic:aa11", "waiting"),
      },
      {
        id: "cc33",
        key: "topic:cc33",
        name: "Ready thread",
        leaderId: "leader",
        createdAt: 1,
        activityAt: 5,
        status: status("topic:cc33", "ready"),
      },
    ];
    try {
      renderRail(
        [chip("q-1", { completed: true }), chip("q-2", { completed: true }), chip("q-3", { completed: true })],
        undefined,
        { "q-1": status("q-1", "waiting"), "q-2": status("q-2", "ready") },
      );
      const running = () => Object.fromEntries(latestMembers.map((member) => [member.threadKey, member.running]));
      expect(running()).toEqual({
        "q-1": true,
        "q-2": false,
        "q-3": false,
        "topic:aa11": true,
        "topic:cc33": false,
      });
      // A status sent live replaces the loaded one: the leader marks q-1 Ready and q-3 Waiting.
      act(() => {
        useStore.getState().setThreadStatus("leader", "q-1", status("q-1", "ready"));
        useStore.getState().setThreadStatus("leader", "q-3", status("q-3", "waiting"));
      });
      expect(running()).toMatchObject({ "q-1": false, "q-3": true });
    } finally {
      useStore.setState({ threadStatuses: new Map() } as never);
    }
  });

  it("carries the Scribe's Your turn marks on the members, except where a Remind me later waits", () => {
    // The Idle list and Home read the mark from the member. A pending reminder carries the note
    // instead (the attention list hides the mark then too), so the member leaves it off.
    useStore.getState().applySyncedProjectionSnapshot(
      createLeaderThreadTabsProjectionEnvelope({
        key: "leader",
        generation: "your-turn-marks",
        value: {
          ...createLeaderThreadTabsProjectionValue(),
          yourTurn: {
            "q-1": { note: "Decide whether to scale the pilot", setAt: 1 },
            "q-2": { note: "Pick a milestone", setAt: 2 },
            "topic:aa11": { note: "Choose a name", setAt: 3 },
          },
          threadReminders: { "q-2": { remindAt: 5_000 } },
        },
      }),
    );
    threads.list = [{ id: "aa11", key: "topic:aa11", name: "Names", leaderId: "leader", createdAt: 1, activityAt: 9 }];
    try {
      renderRail([
        chip("q-1", { completed: true }),
        chip("q-2", { completed: true }),
        chip("q-3", { completed: true }),
      ]);
      const notes = Object.fromEntries(latestMembers.map((member) => [member.threadKey, member.yourTurn?.note]));
      expect(notes).toEqual({
        "q-1": "Decide whether to scale the pilot",
        "q-2": undefined,
        "q-3": undefined,
        "topic:aa11": "Choose a name",
      });
    } finally {
      useStore.getState().applySyncedProjectionSnapshot(
        createLeaderThreadTabsProjectionEnvelope({
          key: "leader",
          generation: "your-turn-cleared",
          value: createLeaderThreadTabsProjectionValue(),
        }),
      );
    }
  });

  it("uses the slim row on desktop and the taller one on phones", () => {
    // Jiayi (Nov 1): desktop is short on height; on phones the tabs are thumb targets.
    const width = window.innerWidth;
    try {
      for (const [innerWidth, slim] of [
        [1440, "true"],
        [390, "false"],
      ] as const) {
        Object.defineProperty(window, "innerWidth", { configurable: true, value: innerWidth });
        renderRail([chip("q-1")]);
        expect(screen.getByTestId("thread-group-bar").dataset.slim).toBe(slim);
        cleanup();
      }
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    }
  });
});
