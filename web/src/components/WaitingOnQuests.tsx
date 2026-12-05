import { useMemo } from "react";
import { useStore } from "../store.js";
import type { BoardParticipantStatus, QuestListPreview, QuestmasterTask } from "../types.js";
import { getQuestJourneyPhaseForState, getQuestJourneyPresentation } from "../../shared/quest-journey.js";
import { findQuestJourneyContext, resolveQuestSessionTargets } from "../utils/quest-journey-context.js";
import { getQuestPhaseTextStyle } from "../utils/quest-phase-theme.js";
import { navigateToSessionThread, openQuestOverlayRouteAware } from "../utils/routing.js";
import { QuestInlineLink } from "./QuestInlineLink.js";
import { useQuestRecord } from "./QuestSummaryCard.js";

/** Where a waited-on quest stands, as its row shows it: its phase, else its quest status, and its worker. */
export interface WaitedOnQuestInfo {
  title: string | null;
  /** Phase label (Work, Memory...) while on a board, else "Done" or the quest's status. */
  stateLabel: string | null;
  phase: ReturnType<typeof getQuestJourneyPhaseForState>;
  worker: Pick<BoardParticipantStatus, "sessionNum" | "status"> | null;
  /** The leader whose thread tab is the quest's; null opens the quest itself. */
  leaderSessionId: string | null;
}

/**
 * A quest tab's footer card while its row waits on other quests (`--wait-for q-N`): one line per
 * quest with its title and where it stands, opening that quest's thread, where its own worker
 * preview shows the work. It takes the place of the owner's activity, which says nothing while
 * the owner only waits.
 */
export function WaitingOnQuests({ questIds }: { questIds: readonly string[] }) {
  return (
    <section
      className="w-full max-w-2xl rounded-lg border border-l-2 border-cc-border/70 border-l-cc-warning/70 bg-cc-warning/[0.06] px-2.5 py-1.5 font-sans-ui"
      aria-label={`Waiting on ${questIds.join(", ")}`}
      data-thread-status-card
      data-testid="waiting-on-quests"
    >
      <div className="flex items-center gap-1.5 text-[11px] font-medium text-cc-fg/80">
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-300/70" aria-hidden="true" />
        {questIds.length === 1 ? "Waiting on another quest" : `Waiting on ${questIds.length} quests`}
      </div>
      <ul className="mt-1 space-y-0.5">
        {questIds.map((questId) => (
          <WaitedOnQuestLine key={questId} questId={questId} />
        ))}
      </ul>
    </section>
  );
}

function WaitedOnQuestLine({ questId }: { questId: string }) {
  const info = useWaitedOnQuestInfo(questId);
  const leaderNum = useStore(
    (state) => state.sdkSessions.find((session) => session.sessionId === info.leaderSessionId)?.sessionNum,
  );
  const openThread = () => {
    if (!info.leaderSessionId) return openQuestOverlayRouteAware(questId);
    navigateToSessionThread(info.leaderSessionId, questId, false, leaderNum ?? info.leaderSessionId);
  };
  return (
    <li className="flex min-w-0 items-center gap-1.5 text-xs" data-testid="waiting-on-quest">
      {/* The ID is a real quest link (hover preview, details); the rest of the line goes to its thread. */}
      <span className="shrink-0 font-mono-code">
        <QuestInlineLink questId={questId} surface="chat-feed" />
      </span>
      <button
        type="button"
        onClick={openThread}
        className="flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded px-1 text-left hover:bg-cc-hover/70 cursor-pointer"
        title={info.leaderSessionId ? `Open ${questId}'s thread` : `Open ${questId}`}
      >
        <span className="min-w-0 truncate text-cc-fg/90">{info.title ?? questId}</span>
        {info.stateLabel && (
          <span
            className="shrink-0 text-cc-muted"
            style={info.phase ? getQuestPhaseTextStyle(info.phase) : undefined}
            data-testid="waiting-on-quest-state"
          >
            {info.stateLabel}
          </span>
        )}
        {info.worker?.sessionNum != null && (
          <span
            className="inline-flex shrink-0 items-center gap-1 font-mono-code text-[11px] text-cc-muted"
            title={info.worker.status === "running" ? "Its worker is working" : `Its worker is ${info.worker.status}`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${info.worker.status === "running" ? "bg-cc-success" : "bg-cc-muted/50"}`}
              aria-hidden="true"
            />
            {/* Phones keep the dot and give the title the room. */}
            <span className="hidden sm:inline">#{info.worker.sessionNum}</span>
          </span>
        )}
        <span aria-hidden="true" className="ml-auto shrink-0 pl-1 text-cc-muted">
          ›
        </span>
      </button>
    </li>
  );
}

function useWaitedOnQuestInfo(questId: string): WaitedOnQuestInfo {
  const record = useQuestRecord(questId);
  const titlePreview = useStore((state) => state.questTitlePreviews?.get(questId.toLowerCase())?.title ?? null);
  const sessionBoards = useStore((state) => state.sessionBoards);
  const completedBoards = useStore((state) => state.sessionCompletedBoards);
  const rowStatuses = useStore((state) => state.sessionBoardRowStatuses);
  const sdkSessions = useStore((state) => state.sdkSessions);
  return useMemo(
    () =>
      describeWaitedOnQuest(
        questId,
        record,
        titlePreview,
        findQuestJourneyContext(
          record ?? ({ questId } as QuestListPreview),
          sessionBoards,
          completedBoards,
          rowStatuses,
        ),
        sdkSessions,
      ),
    [completedBoards, questId, record, rowStatuses, sdkSessions, sessionBoards, titlePreview],
  );
}

export function describeWaitedOnQuest(
  questId: string,
  record: QuestmasterTask | QuestListPreview | null,
  titlePreview: string | null,
  context: ReturnType<typeof findQuestJourneyContext>,
  sdkSessions: Parameters<typeof resolveQuestSessionTargets>[2],
): WaitedOnQuestInfo {
  const active = context && !context.completed ? context : null;
  const phase = active ? getQuestJourneyPhaseForState(active.row.status) : null;
  const done = record?.status === "done" || !!context?.completed;
  const stateLabel = phase
    ? phase.label
    : active
      ? (getQuestJourneyPresentation(active.row.status)?.label ?? active.row.status ?? null)
      : done
        ? record && "cancelled" in record && record.cancelled
          ? "Cancelled"
          : "Done"
        : (record?.status.replace("_", " ") ?? null);
  const worker = active?.rowStatus?.worker ?? null;
  return {
    title: record?.title ?? active?.row.title ?? titlePreview,
    stateLabel,
    phase,
    worker: worker ? { sessionNum: worker.sessionNum, status: worker.status } : null,
    leaderSessionId: resolveQuestSessionTargets(record ?? ({ questId } as QuestListPreview), context, sdkSessions)
      .leaderSessionId,
  };
}
