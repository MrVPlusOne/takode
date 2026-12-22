import { useEffect, useState } from "react";
import { useHomeLinesCache } from "../home/HomeExtras.js";
import { useStore } from "../../store.js";
import { QuestThreadBanner, QuestThreadFeedChips, type QuestThreadBannerRow } from "../QuestThreadBanner.js";
import { WorkerHelpersFixtureContext } from "../WorkerHelpers.js";
import { QuestBatchesFixtureContext } from "../QuestBatches.js";
import { playgroundFigureBatch } from "./playground-batches.js";
import { playgroundReviewerHelpers, playgroundSubagentHelper } from "./playground-worker-helpers.js";
import {
  PLAYGROUND_HANDOFF_LEADER_SESSION_ID,
  PLAYGROUND_HANDOFF_LEADER_SESSION_NUM,
  usePlaygroundHandoffLeaderSession,
} from "./leader-thread-tabs-projection-fixtures.js";

export function PlaygroundQuestBannerExamples() {
  usePlaygroundHandoffLeaderSession();
  const compactQuestThreadBannerRows: Array<{ label: string; threadKey: string; row: QuestThreadBannerRow }> = [
    {
      label: "Active Work phase",
      threadKey: "q-9001",
      row: {
        threadKey: "q-9001",
        questId: "q-9001",
        title: "Finish data-flow cleanup",
        boardStatus: "WORKING",
        commitShas: ["abc1234def5678", "def5678abc1234"],
        section: "active" as const,
        journey: {
          mode: "active" as const,
          phaseIds: ["alignment", "work", "memory"],
          currentPhaseId: "work",
          phaseNotes: { "1": "Work owns implementation, validation, and sync evidence." },
        },
        journeyDurationSummary: {
          phaseDurationsMs: [60_000],
          activePhaseStartedAt: Date.now() - 180_000,
        },
        rowStatus: {
          worker: { sessionId: "playground-thread-worker", sessionNum: 1321, name: "Clear Mesa", status: "running" },
        },
        boardRow: {
          questId: "q-9001",
          title: "Finish data-flow cleanup",
          worker: "playground-thread-worker",
          workerNum: 1321,
          status: "WORKING",
          createdAt: 1,
          updatedAt: 2,
        },
      },
    },
    {
      label: "Queued wait",
      threadKey: "q-968",
      row: {
        threadKey: "q-968",
        questId: "q-968",
        title: "Show wait target in thread banner",
        boardStatus: "QUEUED",
        commitShas: [],
        section: "active" as const,
        journey: {
          mode: "active" as const,
          phaseIds: ["alignment", "work", "memory"],
          currentPhaseId: "work",
        },
        boardRow: {
          questId: "q-968",
          title: "Show wait target in thread banner",
          status: "QUEUED",
          waitFor: ["#1801", "q-1367", "free-worker"],
          updatedAt: 1,
        },
      },
    },
    {
      label: "Stale queued after done",
      threadKey: "q-1812",
      row: {
        threadKey: "q-1812",
        questId: "q-1812",
        title: "Clear stale queued thread header",
        status: "done",
        boardStatus: "QUEUED",
        commitShas: [],
        section: "done" as const,
        journey: {
          mode: "active" as const,
          phaseIds: ["alignment", "work", "memory"],
          currentPhaseId: "work",
        },
        boardRow: {
          questId: "q-1812",
          title: "Clear stale queued thread header",
          status: "QUEUED",
          waitFor: ["free-worker"],
          updatedAt: 1,
        },
      },
    },
    {
      label: "Completed Journey",
      threadKey: "q-9004",
      row: {
        threadKey: "q-9004",
        questId: "q-9004",
        title: "Finish completed Journey display",
        boardStatus: "DONE",
        section: "done" as const,
        journey: {
          mode: "active" as const,
          phaseIds: ["alignment", "work", "memory"],
          currentPhaseId: "memory",
          phaseNotes: { "1": "Work completed with verification evidence.", "2": "Memory closed durable state." },
        },
        journeyDurationSummary: {
          phaseDurationsMs: [60_000, null, 120_000],
          activePhaseStartedAt: null,
        },
        boardRow: { questId: "q-9004", title: "Finish completed Journey display", worker: "worker-964", updatedAt: 1 },
        rowStatus: {
          worker: { sessionId: "playground-thread-worker-done", sessionNum: 1321, status: "idle" },
          reviewer: { sessionId: "playground-thread-reviewer-done", sessionNum: 1323, status: "idle" },
        },
      },
    },
    {
      label: "Quiet header during a user checkpoint",
      threadKey: "q-9005",
      row: {
        threadKey: "q-9005",
        questId: "q-9005",
        title: "Review the navigation comparison and next steps",
        boardStatus: "USER_CHECKPOINTING",
        commitShas: ["abc1234def5678", "def5678abc1234"],
        section: "active",
        journey: {
          mode: "active",
          phaseIds: ["alignment", "work", "user-checkpoint", "work", "memory"],
          currentPhaseId: "user-checkpoint",
          activePhaseIndex: 2,
        },
        boardRow: {
          questId: "q-9005",
          title: "Review the navigation comparison and next steps",
          status: "USER_CHECKPOINTING",
          waitForInput: ["n-430"],
          worker: "playground-thread-worker",
          workerNum: 1321,
          updatedAt: 1,
        },
        rowStatus: {
          worker: { sessionId: "playground-thread-worker", sessionNum: 1321, name: "Clear Mesa", status: "idle" },
        },
      },
    },
    {
      label: "Work with an open question that does not pause it",
      threadKey: "q-9009",
      row: {
        threadKey: "q-9009",
        questId: "q-9009",
        title: "Tighten relay reconnect backoff",
        boardStatus: "WORKING",
        section: "active",
        journey: { mode: "active", phaseIds: ["work", "memory"], currentPhaseId: "work", activePhaseIndex: 0 },
        boardRow: {
          questId: "q-9009",
          title: "Tighten relay reconnect backoff",
          status: "WORKING",
          openQuestions: ["n-431", "n-432"],
          worker: "playground-thread-worker",
          workerNum: 1321,
          updatedAt: 1,
        },
      },
    },
    {
      label: "Quest another leader now runs",
      threadKey: "q-9006",
      row: {
        threadKey: "q-9006",
        questId: "q-9006",
        title: "Restart must not hang on accepted work",
        boardStatus: "WORKING",
        section: "active",
        ownership: "other-leader",
        leaderSessionId: PLAYGROUND_HANDOFF_LEADER_SESSION_ID,
        leaderSessionNum: PLAYGROUND_HANDOFF_LEADER_SESSION_NUM,
        journey: {
          mode: "active",
          phaseIds: ["work", "memory"],
          currentPhaseId: "work",
          activePhaseIndex: 0,
        },
        boardRow: {
          questId: "q-9006",
          title: "Restart must not hang on accepted work",
          worker: "playground-handoff-worker",
          workerNum: 2919,
          status: "WORKING",
          createdAt: 1,
          updatedAt: 2,
        },
      },
    },
    {
      label: "Quest on no leader's board",
      threadKey: "q-9007",
      row: {
        threadKey: "q-9007",
        questId: "q-9007",
        title: "Investigate the stale worker preview",
        section: "active",
        ownership: "off-board",
      },
    },
    {
      label: "Completed quest with a long title",
      threadKey: "q-9008",
      row: {
        threadKey: "q-9008",
        questId: "q-9008",
        title: "Per-session attention navigator in the feed status chip",
        boardStatus: "DONE",
        section: "done",
        commitShas: ["abc1234def5678"],
        journey: { mode: "active", phaseIds: ["work", "memory", "landing"], currentPhaseId: "landing" },
        boardRow: {
          questId: "q-9008",
          title: "Per-session attention navigator in the feed status chip",
          worker: "playground-thread-worker",
          workerNum: 1321,
          status: "DONE",
          completedAt: 3,
          updatedAt: 3,
        },
      },
    },
    {
      label: "Worker session banner with timer",
      threadKey: "q-966",
      row: {
        threadKey: "q-966",
        questId: "q-966",
        title: "Polish current quest banner chips",
        status: "in_progress",
        boardStatus: "WORKING",
        section: "active" as const,
        leaderSessionId: "playground-thread-panel-wait-for",
        leaderSessionNum: 1286,
        journey: {
          mode: "active" as const,
          phaseIds: ["alignment", "work", "memory"],
          currentPhaseId: "work",
        },
        rowStatus: {
          worker: { sessionId: "playground-worker-banner", sessionNum: 1364, status: "idle" },
        },
      },
    },
  ];
  const [checkpoint, setCheckpoint] = useState(false);
  const checkpointRow = compactQuestThreadBannerRows[4].row;
  const mobileRow: QuestThreadBannerRow = {
    ...checkpointRow,
    boardStatus: checkpoint ? "USER_CHECKPOINTING" : "WORKING",
    journey: {
      ...checkpointRow.journey!,
      currentPhaseId: checkpoint ? "user-checkpoint" : "work",
      activePhaseIndex: checkpoint ? 2 : 1,
    },
    rowStatus: {
      ...checkpointRow.rowStatus,
      reviewer: { sessionId: "playground-older-reviewer", sessionNum: 1450, status: "disconnected" },
    },
  };
  // A working quest whose row also waits on two helper sessions: its card lists all three workers.
  const workRow = compactQuestThreadBannerRows[0].row;
  const helpersRow: QuestThreadBannerRow = {
    ...workRow,
    rowStatus: {
      ...workRow.rowStatus,
      helpers: [
        { sessionId: "playground-thread-helper-a", sessionNum: 1401, status: "running" },
        { sessionId: "playground-thread-helper-b", sessionNum: 1402, status: "idle" },
      ],
    },
    boardRow: { ...workRow.boardRow!, waitFor: ["#1401", "#1402"] },
  };
  // The worker waits on 14 `codex exec` reviewers its background shell started; a helper session runs a sub-agent.
  const helperFixture = {
    [workRow.rowStatus?.worker?.sessionId ?? workRow.boardRow?.worker ?? ""]: playgroundReviewerHelpers(Date.now()),
    "playground-thread-helper-a": [playgroundSubagentHelper(Date.now())],
  };
  // The working quest runs 28 per-figure builds as a batch under its owner.
  const workQuestId = workRow.questId ?? compactQuestThreadBannerRows[0].threadKey;
  const batchFixture = { [workQuestId]: [playgroundFigureBatch(workQuestId, Date.now())] };
  return (
    <>
      <div className="grid max-w-5xl gap-3 lg:grid-cols-2">
        {compactQuestThreadBannerRows.map(({ label, row, threadKey }) => (
          <div key={threadKey} className="overflow-hidden rounded-lg border border-cc-border bg-cc-card">
            <div className="border-b border-cc-border/70 px-3 py-1.5 text-[10px] font-medium uppercase tracking-[0.08em] text-cc-muted/70">
              {label}
            </div>
            <QuestThreadBanner
              row={row}
              threadKey={threadKey}
              variant={label === "Worker session banner with timer" ? "session" : "thread"}
              currentSessionId={label === "Worker session banner with timer" ? "playground-worker-banner" : undefined}
              diffSessionId={
                label === "Worker session banner with timer"
                  ? "playground-worker-banner"
                  : PLAYGROUND_HANDOFF_LEADER_SESSION_ID
              }
            />
          </div>
        ))}
      </div>
      <div
        data-testid="playground-mobile-participant-labels"
        className="w-[320px] max-w-full overflow-hidden rounded-lg border border-cc-border bg-cc-card"
      >
        <div className="border-b border-cc-border/70 px-3 py-1.5 text-[10px] font-medium uppercase tracking-[0.08em] text-cc-muted/70">
          Mobile 320px full role labels
        </div>
        <QuestThreadBanner
          row={compactQuestThreadBannerRows[0].row}
          threadKey={compactQuestThreadBannerRows[0].threadKey}
          diffSessionId={PLAYGROUND_HANDOFF_LEADER_SESSION_ID}
        />
        <QuestThreadBanner
          row={compactQuestThreadBannerRows[compactQuestThreadBannerRows.length - 1].row}
          threadKey={compactQuestThreadBannerRows[compactQuestThreadBannerRows.length - 1].threadKey}
          variant="session"
          currentSessionId="playground-worker-banner"
          diffSessionId="playground-worker-banner"
        />
        {/* A side quest: the branch icon after the number says its answer is given in Main. */}
        <QuestThreadBanner
          row={compactQuestThreadBannerRows[5].row}
          threadKey={compactQuestThreadBannerRows[5].threadKey}
          diffSessionId={PLAYGROUND_HANDOFF_LEADER_SESSION_ID}
          sideQuestOf={{ leaderId: PLAYGROUND_HANDOFF_LEADER_SESSION_ID, threadKey: "main" }}
        />
        <QuestThreadBanner
          row={compactQuestThreadBannerRows[7].row}
          threadKey={compactQuestThreadBannerRows[7].threadKey}
          diffSessionId={PLAYGROUND_HANDOFF_LEADER_SESSION_ID}
        />
      </div>

      <div
        data-testid="playground-mobile-quest-banner"
        className="w-full max-w-[430px] overflow-hidden rounded-lg border border-cc-border bg-cc-card"
      >
        <div className="flex flex-wrap items-center gap-2 border-b border-cc-border/70 px-3 py-1.5 text-xs">
          <span>Mobile banner: collapse, then change phase</span>
          <button
            type="button"
            className="rounded px-2 py-1 text-cc-primary hover:bg-cc-hover"
            onClick={() => setCheckpoint((value) => !value)}
          >
            {checkpoint ? "Show Work" : "Show User Checkpoint"}
          </button>
        </div>
        <QuestThreadBanner
          row={mobileRow}
          threadKey={mobileRow.threadKey}
          monitorSessionId="playground-mobile-banner"
          diffSessionId={PLAYGROUND_HANDOFF_LEADER_SESSION_ID}
        />
      </div>

      <div
        data-testid="playground-quest-banner-leader-thread"
        className="w-full overflow-hidden rounded-lg border border-cc-border bg-cc-card"
      >
        <div className="border-b border-cc-border/70 px-3 py-1.5 text-[10px] font-medium uppercase tracking-[0.08em] text-cc-muted/70">
          A leader's quest thread: name and actions on the strip, the quest's state floating in the feed
        </div>
        <QuestThreadBanner
          row={compactQuestThreadBannerRows[8].row}
          threadKey={compactQuestThreadBannerRows[8].threadKey}
          monitorSessionId="playground-mobile-banner"
          diffSessionId={PLAYGROUND_HANDOFF_LEADER_SESSION_ID}
          singleLine
          onMoveToSide={() => {}}
        />
        <div className="relative h-20 bg-cc-bg">
          <div className="absolute inset-x-3 top-2 flex">
            <QuestThreadFeedChips
              row={compactQuestThreadBannerRows[8].row}
              threadKey={compactQuestThreadBannerRows[8].threadKey}
              diffSessionId={PLAYGROUND_HANDOFF_LEADER_SESSION_ID}
            />
          </div>
        </div>
      </div>

      <div
        data-testid="playground-quest-feed-chips-helpers"
        className="w-full overflow-hidden rounded-lg border border-cc-border bg-cc-card"
      >
        <div className="border-b border-cc-border/70 px-3 py-1.5 text-[10px] font-medium uppercase tracking-[0.08em] text-cc-muted/70">
          A working quest's chip in the feed: its card lists the board worker and the helpers its row waits on, then the
          helpers they run inside themselves (agent CLIs, sub-agents, background commands)
        </div>
        <div className="relative h-20 bg-cc-bg">
          <div className="absolute inset-x-3 top-2 flex justify-end">
            <WorkerHelpersFixtureContext.Provider value={helperFixture}>
              <QuestThreadFeedChips
                row={helpersRow}
                threadKey={helpersRow.threadKey}
                diffSessionId={PLAYGROUND_HANDOFF_LEADER_SESSION_ID}
              />
            </WorkerHelpersFixtureContext.Provider>
          </div>
        </div>
      </div>

      <div
        data-testid="playground-quest-feed-chips-batch"
        className="w-full overflow-hidden rounded-lg border border-cc-border bg-cc-card"
      >
        <div className="border-b border-cc-border/70 px-3 py-1.5 text-[10px] font-medium uppercase tracking-[0.08em] text-cc-muted/70">
          A quest running a batch: the chip beside its phase counts finished items; its card folds open to each item
        </div>
        <div className="relative h-20 bg-cc-bg">
          <div className="absolute inset-x-3 top-2 flex justify-end">
            <QuestBatchesFixtureContext.Provider value={batchFixture}>
              <QuestThreadFeedChips
                row={workRow}
                threadKey={compactQuestThreadBannerRows[0].threadKey}
                diffSessionId={PLAYGROUND_HANDOFF_LEADER_SESSION_ID}
              />
            </QuestBatchesFixtureContext.Provider>
          </div>
        </div>
      </div>

      <PlaygroundQuestStripWithUpdate row={compactQuestThreadBannerRows[0].row} />
    </>
  );
}

const UPDATE_QUEST_ID = "q-9050";
const UPDATE_LEADER_ID = "playground-strip-leader";

/** A leader's strip: the quest title, then the thread's update after its mark. */
function PlaygroundQuestStripWithUpdate({ row }: { row: QuestThreadBannerRow }) {
  useEffect(() => {
    useHomeLinesCache.setState((state) => ({
      byLeader: {
        ...state.byLeader,
        [UPDATE_LEADER_ID]: {
          [UPDATE_QUEST_ID]: { text: "Side chats now open one at a time; the column scrolls as before" },
        },
      },
    }));
  }, []);
  return (
    <div
      data-testid="playground-quest-banner-update"
      className="w-full max-w-[640px] overflow-hidden rounded-lg border border-cc-border bg-cc-card"
    >
      <div className="border-b border-cc-border/70 px-3 py-1.5 text-[10px] font-medium uppercase tracking-[0.08em] text-cc-muted/70">
        Strip with the thread's update
      </div>
      <QuestThreadBanner
        row={{
          ...row,
          threadKey: UPDATE_QUEST_ID,
          questId: UPDATE_QUEST_ID,
          title: "Chats one at a time in the side column",
        }}
        threadKey={UPDATE_QUEST_ID}
        monitorSessionId={UPDATE_LEADER_ID}
        singleLine
      />
    </div>
  );
}
