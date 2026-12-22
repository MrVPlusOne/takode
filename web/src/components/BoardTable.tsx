/**
 * Shared board table rendering used by both the inline BoardBlock (chat feed)
 * and the persistent WorkBoardBar (bottom widget for orchestrator sessions).
 *
 * Extracted so the table layout, QuestLink hover cards, and WorkerLink hover
 * cards are defined once and reused.
 */
import { useState, useRef, useMemo, useEffect, useCallback, useLayoutEffect, memo, type MouseEvent } from "react";
import { createHoverPreviewPortal } from "./HoverPreview.js";
import { useStore } from "../store.js";
import { useLongPress } from "../hooks/useLongPress.js";
import { openQuestOverlayRouteAware } from "../utils/routing.js";
import { questMenuItems } from "../utils/quest-menu.js";
import { ContextMenu } from "./ContextMenu.js";
import {
  QUEST_JOURNEY_STATES,
  formatWaitForRefLabel,
  getQuestJourneyPresentation,
  getQuestJourneyPhaseForState,
  getWaitForRefKind,
  type QuestJourneyPlanState,
} from "../../shared/quest-journey.js";
import { QuestHoverCard } from "./QuestHoverCard.js";
import { SessionInlineLink } from "./SessionInlineLink.js";
import {
  deriveSessionStatus,
  SessionStatusDot,
  waitingStatusLabel,
  waitingStatusShortLabel,
} from "./SessionStatusDot.js";
import { SessionHostBadge } from "./HostBadge.js";
import { useParticipantSessionStatusDotProps } from "./session-participant-status.js";
import {
  isCompletedJourneyPresentationStatus,
  QuestJourneyPreviewCard,
  QuestJourneyTimeline,
} from "./QuestJourneyTimeline.js";
import type { BoardParticipantStatus, BoardRowSessionStatus } from "../types.js";
import type { QuestmasterTask } from "../types.js";
import { getQuestPhaseTextStyle } from "../utils/quest-phase-theme.js";

/** A row in the leader's work board (matches server BoardRow). */
export interface BoardRowData {
  questId: string;
  title?: string;
  questTldr?: string;
  worker?: string;
  workerNum?: number;
  journey?: QuestJourneyPlanState;
  status?: string;
  waitFor?: string[];
  waitForInput?: string[];
  /** Leader questions to the user that stay open without pausing Work. */
  openQuestions?: string[];
  createdAt?: number;
  threadTabActivatedAt?: number;
  updatedAt: number;
  completedAt?: number;
}

export type BoardTableMode = "active" | "completed";

const HEADER_CELL_CLASSNAME = "px-3 py-2 text-left font-semibold whitespace-nowrap";

const SESSION_LINK_CLASSNAME =
  "font-mono-code text-cc-attention hover:text-cc-attention-strong hover:underline decoration-dotted underline-offset-2";

const JOURNEY_STATUS_PRIORITY = new Map([...QUEST_JOURNEY_STATES].reverse().map((status, index) => [status, index]));

function statusPriority(status?: string): number {
  if (!status) return Number.MAX_SAFE_INTEGER - 1;
  return JOURNEY_STATUS_PRIORITY.get(status as (typeof QUEST_JOURNEY_STATES)[number]) ?? Number.MAX_SAFE_INTEGER;
}

function compareByRecencyDesc(a: BoardRowData, b: BoardRowData): number {
  return b.updatedAt - a.updatedAt || a.questId.localeCompare(b.questId);
}

function isQueuedRowStatus(status?: string): boolean {
  return (status || "").trim().toUpperCase() === "QUEUED";
}

function topologicallySortStatusGroup(rows: BoardRowData[]): BoardRowData[] {
  if (rows.length <= 1) return [...rows];

  const rowById = new Map(rows.map((row) => [row.questId.toLowerCase(), row]));
  const indegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();

  for (const row of rows) {
    const key = row.questId.toLowerCase();
    indegree.set(key, 0);
    outgoing.set(key, []);
  }

  for (const row of rows) {
    const from = row.questId.toLowerCase();
    const deps = new Set(
      (row.waitFor ?? [])
        .map((dep) => dep.toLowerCase())
        .filter((dep) => dep.startsWith("q-") && rowById.has(dep) && dep !== from),
    );
    for (const dep of deps) {
      outgoing.get(dep)!.push(from);
      indegree.set(from, (indegree.get(from) ?? 0) + 1);
    }
  }

  const queue = rows.filter((row) => (indegree.get(row.questId.toLowerCase()) ?? 0) === 0).sort(compareByRecencyDesc);
  const result: BoardRowData[] = [];

  while (queue.length > 0) {
    const row = queue.shift()!;
    result.push(row);
    for (const neighbor of outgoing.get(row.questId.toLowerCase()) ?? []) {
      const next = (indegree.get(neighbor) ?? 0) - 1;
      indegree.set(neighbor, next);
      if (next === 0) {
        queue.push(rowById.get(neighbor)!);
        queue.sort(compareByRecencyDesc);
      }
    }
  }

  if (result.length !== rows.length) {
    return [...rows].sort(compareByRecencyDesc);
  }

  return result;
}

export function orderBoardRows(board: BoardRowData[], mode: BoardTableMode = "active"): BoardRowData[] {
  if (board.length <= 1) return [...board];
  if (mode === "completed") return [...board].sort(compareByRecencyDesc);

  const grouped = new Map<string, BoardRowData[]>();
  for (const row of board) {
    const key = row.status ?? "";
    const existing = grouped.get(key);
    if (existing) existing.push(row);
    else grouped.set(key, [row]);
  }

  return [...grouped.entries()]
    .sort(([statusA], [statusB]) => {
      const byPriority = statusPriority(statusA || undefined) - statusPriority(statusB || undefined);
      if (byPriority !== 0) return byPriority;
      return statusA.localeCompare(statusB);
    })
    .flatMap(([status, rows]) =>
      isQueuedRowStatus(status) ? topologicallySortStatusGroup(rows) : rows.sort(compareByRecencyDesc),
    );
}

export function formatCompletedTime(timestamp?: number): string {
  if (!timestamp || timestamp <= 0) return "\u2014";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(timestamp));
}

/** Clickable quest ID link with hover preview card -- navigates to Questmaster detail view. */
export function QuestLink({ questId }: { questId: string }) {
  const quests = useStore((s) => s.quests);
  const [hoverRect, setHoverRect] = useState<DOMRect | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    },
    [],
  );

  const quest = useMemo(
    () => quests.find((q) => q.questId.toLowerCase() === questId.toLowerCase()) ?? null,
    [questId, quests],
  );

  const handleClick = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      useStore.getState().openQuestOverlay(questId);
    },
    [questId],
  );

  function handleMouseEnter(e: MouseEvent<HTMLButtonElement>) {
    if (!quest) return;
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    setHoverRect(e.currentTarget.getBoundingClientRect());
  }

  function handleMouseLeave() {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => setHoverRect(null), 100);
  }

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        className="font-mono-code text-cc-info hover:text-cc-info-strong hover:underline cursor-pointer transition-colors"
      >
        {questId}
      </button>
      {quest && hoverRect && (
        <QuestHoverCard
          quest={quest}
          anchorRect={hoverRect}
          onMouseEnter={() => {
            if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
          }}
          onMouseLeave={() => setHoverRect(null)}
        />
      )}
    </>
  );
}

/** Clickable session link with the shared orange inline-session styling. */
export function WorkerLink({ sessionId, sessionNum }: { sessionId: string; sessionNum?: number }) {
  return (
    <SessionInlineLink sessionId={sessionId} sessionNum={sessionNum} className={SESSION_LINK_CLASSNAME}>
      {`#${sessionNum ?? "?"}`}
    </SessionInlineLink>
  );
}

function BoardSessionEntry({
  participant,
  sessionId,
  sessionNum,
}: {
  participant?: BoardParticipantStatus | null;
  sessionId?: string;
  sessionNum?: number;
}) {
  const resolvedSessionId = participant?.sessionId ?? sessionId ?? null;
  const resolvedSessionNum = participant?.sessionNum ?? sessionNum ?? undefined;
  const dotProps = useParticipantSessionStatusDotProps(resolvedSessionId, participant?.status);
  if (!resolvedSessionId) return null;
  // An idle participant that is waiting names what it waits for, so the board does not look stalled.
  const waiting = dotProps && deriveSessionStatus(dotProps) === "waiting";
  const timerCount = dotProps?.activeTimerCount ?? 0;

  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      {dotProps && <SessionStatusDot className="mt-0" {...dotProps} />}
      <SessionInlineLink
        sessionId={resolvedSessionId}
        sessionNum={resolvedSessionNum}
        className={SESSION_LINK_CLASSNAME}
      >
        {`#${resolvedSessionNum ?? "?"}`}
      </SessionInlineLink>
      <SessionHostBadge sessionId={resolvedSessionId} />
      {waiting && (
        <span
          data-testid="board-participant-waiting"
          className="min-w-0 max-w-[16rem] truncate text-[11px] text-cc-success"
          title={waitingStatusLabel(timerCount, dotProps.waits)}
        >
          {waitingStatusShortLabel(timerCount, dotProps.waits)}
        </span>
      )}
    </span>
  );
}

function SessionCell({ row, rowStatus }: { row: BoardRowData; rowStatus?: BoardRowSessionStatus }) {
  const hasWorker = !!row.worker || !!rowStatus?.worker;
  const hasReviewer = !!rowStatus?.reviewer;
  if (!hasWorker && !hasReviewer) return <span className="text-cc-muted">{"\u2014"}</span>;

  return (
    <div className="flex min-w-0 flex-row flex-wrap items-center gap-x-3 gap-y-1">
      {hasWorker && (
        <BoardSessionEntry participant={rowStatus?.worker} sessionId={row.worker} sessionNum={row.workerNum} />
      )}
      {hasReviewer && <BoardSessionEntry participant={rowStatus?.reviewer} />}
    </div>
  );
}

/** Renders a single wait-for dependency -- QuestLink for q-N, WorkerLink for #N. */
function WaitForRef({ depRef }: { depRef: string }) {
  const sdkSessions = useStore((s) => s.sdkSessions);

  if (getWaitForRefKind(depRef) === "session") {
    const num = parseInt(depRef.slice(1), 10);
    const session = sdkSessions.find((s) => s.sessionNum === num);
    if (session) {
      return <WorkerLink sessionId={session.sessionId} sessionNum={num} />;
    }
    // Session not found in store -- render as plain text
    return <span className="font-mono-code text-cc-muted">{depRef}</span>;
  }
  if (getWaitForRefKind(depRef) === "quest") {
    return <QuestLink questId={depRef} />;
  }
  return <span className="text-cc-muted">{formatWaitForRefLabel(depRef)}</span>;
}

function WaitForInputRef({ notificationId, open = false }: { notificationId: string; open?: boolean }) {
  const match = /^n-(\d+)$/i.exec(notificationId.trim());
  const label = match ? match[1] : notificationId;
  if (open)
    return (
      <span className="text-cc-muted" title="Open question that does not pause Work">{`open question ${label}`}</span>
    );
  return <span className="text-cc-attention">{`input ${label}`}</span>;
}

function JourneyHoverCard({
  row,
  journeyStatus,
  quest,
  anchorRect,
  onMouseEnter,
  onMouseLeave,
}: {
  row: BoardRowData;
  journeyStatus?: string;
  quest?: QuestmasterTask;
  anchorRect: DOMRect;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const zoomLevel = useStore((state) => state.zoomLevel ?? 1);
  const cardWidth = 380;
  const gap = 6;
  const left = anchorRect.left;
  const top = anchorRect.bottom + gap;

  useLayoutEffect(() => {
    if (!cardRef.current) return;
    const rect = cardRef.current.getBoundingClientRect();
    const el = cardRef.current;
    if (rect.right > window.innerWidth - 8) {
      el.style.left = `${Math.max(8, window.innerWidth - cardWidth - 8)}px`;
    }
    if (rect.bottom > window.innerHeight - 8) {
      el.style.top = `${Math.max(8, anchorRect.top - rect.height - gap)}px`;
    }
    if (rect.top < 8) {
      el.style.top = "8px";
    }
  }, [anchorRect]);

  if (!row.journey) return null;

  return createHoverPreviewPortal(
    <div
      ref={cardRef}
      className="fixed z-50 pointer-events-auto hidden-on-touch"
      style={{ left, top, width: cardWidth, transform: `scale(${zoomLevel})`, transformOrigin: "top left" }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      data-testid="board-journey-hover-card"
    >
      <div className="rounded-lg border border-cc-border bg-cc-card p-2.5 shadow-xl">
        <QuestJourneyPreviewCard
          journey={row.journey}
          status={journeyStatus}
          quest={{ questId: row.questId, title: quest?.title ?? row.title }}
          onQuestClick={() => useStore.getState().openQuestOverlay(row.questId)}
        />
      </div>
    </div>,
    document.body,
  );
}

function StatusCell({ row, mode }: { row: BoardRowData; mode: BoardTableMode }) {
  const status = row.status;
  const quests = useStore((s) => s.quests);
  const [hoverRect, setHoverRect] = useState<DOMRect | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    },
    [],
  );

  const quest = useMemo(
    () => quests.find((candidate) => candidate.questId.toLowerCase() === row.questId.toLowerCase()),
    [quests, row.questId],
  );
  const journeyStatus =
    mode === "completed" ||
    isCompletedJourneyPresentationStatus(quest?.status) ||
    isCompletedJourneyPresentationStatus(row.status)
      ? "done"
      : row.status;

  function handleJourneyMouseEnter(e: MouseEvent<HTMLDivElement>) {
    if (!row.journey?.phaseIds?.length) return;
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    setHoverRect(e.currentTarget.getBoundingClientRect());
  }

  function handleJourneyMouseLeave() {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => setHoverRect(null), 100);
  }

  if (!status) return <span className="text-cc-muted">{"\u2014"}</span>;

  if (row.journey?.phaseIds?.length) {
    return (
      <>
        <div
          className="max-w-full"
          onMouseEnter={handleJourneyMouseEnter}
          onMouseLeave={handleJourneyMouseLeave}
          data-testid="board-journey-hover-target"
        >
          <QuestJourneyTimeline journey={row.journey} status={journeyStatus} compact />
        </div>
        {hoverRect && (
          <JourneyHoverCard
            row={row}
            journeyStatus={journeyStatus}
            quest={quest}
            anchorRect={hoverRect}
            onMouseEnter={() => {
              if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
            }}
            onMouseLeave={() => setHoverRect(null)}
          />
        )}
      </>
    );
  }

  const phase = getQuestJourneyPhaseForState(status);
  if (phase) {
    return (
      <span className="block max-w-full truncate text-cc-fg" style={getQuestPhaseTextStyle(phase)}>
        {phase.label}
      </span>
    );
  }

  const presentation = getQuestJourneyPresentation(status);
  return <span className="block max-w-full truncate text-cc-muted">{presentation?.label ?? status}</span>;
}

/** Shared board table -- renders the rows without any card chrome or collapse logic. */
export const BoardTable = memo(function BoardTable({
  board,
  mode = "active",
  rowSessionStatuses,
  selectedThreadKey,
  onSelectQuestThread,
  leaderSessionId,
}: {
  board: BoardRowData[];
  mode?: BoardTableMode;
  rowSessionStatuses?: Record<string, BoardRowSessionStatus>;
  selectedThreadKey?: string;
  onSelectQuestThread?: (questId: string) => void;
  /** The leader whose board it is: its row menus open each quest's thread there. */
  leaderSessionId?: string;
}) {
  if (board.length === 0) {
    return <div className="px-3 py-3 text-xs text-cc-muted italic">Board is empty</div>;
  }

  const isCompleted = mode === "completed";
  const showThreadAction = !!onSelectQuestThread;
  const normalizedSelectedThread = selectedThreadKey?.toLowerCase();
  const orderedBoard = useMemo(() => orderBoardRows(board, mode), [board, mode]);

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs" data-testid="board-table">
        <thead>
          <tr className="border-b border-cc-border bg-cc-hover/50 text-[11px] text-cc-muted">
            {showThreadAction && <th className={HEADER_CELL_CLASSNAME}>Thread</th>}
            <th className={HEADER_CELL_CLASSNAME}>Quest</th>
            <th className={HEADER_CELL_CLASSNAME}>Title</th>
            <th className={HEADER_CELL_CLASSNAME}>Journey</th>
            <th className={`${HEADER_CELL_CLASSNAME} min-w-[8rem]`}>Sessions</th>
            <th className={HEADER_CELL_CLASSNAME}>{isCompleted ? "Completed Time" : "Wait For"}</th>
          </tr>
        </thead>
        <tbody>
          {orderedBoard.map((row) => {
            const threadKey = row.questId.toLowerCase();
            const selected = normalizedSelectedThread === threadKey;
            return (
              <BoardTableRow
                key={row.questId}
                row={row}
                leaderSessionId={leaderSessionId}
                className={`border-b border-cc-border last:border-0 ${
                  selected ? "bg-cc-primary/10" : "hover:bg-cc-hover"
                }`}
                testId={showThreadAction ? "board-thread-row" : undefined}
                threadKey={showThreadAction ? threadKey : undefined}
              >
                {showThreadAction && (
                  <td className="px-3 py-2 text-left whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => onSelectQuestThread?.(threadKey)}
                      className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium transition-colors ${
                        selected
                          ? "border-cc-primary/50 bg-cc-primary/15 text-cc-primary"
                          : "border-cc-border bg-cc-card text-cc-fg hover:bg-cc-hover"
                      }`}
                      data-testid="board-thread-action"
                      aria-pressed={selected}
                    >
                      <svg className="h-3 w-3 shrink-0" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                        <path
                          d="M3 4.5h10M3 8h7M3 11.5h5"
                          stroke="currentColor"
                          strokeWidth="1.4"
                          strokeLinecap="round"
                        />
                      </svg>
                      <span>{selected ? "Current" : "Jump"}</span>
                    </button>
                  </td>
                )}
                <td className="px-3 py-2 whitespace-nowrap">
                  <QuestLink questId={row.questId} />
                </td>
                <td
                  className="px-3 py-2 min-w-[10rem] max-w-[22rem] truncate font-medium text-cc-fg"
                  title={row.title || undefined}
                >
                  {row.title || "\u2014"}
                </td>
                <td className="px-3 py-2 max-w-[360px] whitespace-nowrap">
                  <StatusCell row={row} mode={mode} />
                </td>
                <td className="px-3 py-2 min-w-[8rem] whitespace-normal">
                  <SessionCell row={row} rowStatus={rowSessionStatuses?.[row.questId]} />
                </td>
                <td className="px-3 py-2 whitespace-nowrap">
                  {isCompleted ? (
                    <span
                      className="text-cc-muted"
                      title={row.completedAt ? new Date(row.completedAt).toLocaleString() : ""}
                    >
                      {formatCompletedTime(row.completedAt)}
                    </span>
                  ) : (
                    <>
                      {(row.waitFor?.length ?? 0) > 0 ||
                      (!isQueuedRowStatus(row.status) &&
                        ((row.waitForInput?.length ?? 0) > 0 || (row.openQuestions?.length ?? 0) > 0)) ? (
                        <span className="flex gap-1.5 flex-wrap">
                          {/* A row in Work can wait on helper sessions as well as on the user's questions. */}
                          {!isQueuedRowStatus(row.status) && (
                            <>
                              {row.waitForInput?.map((notificationId) => (
                                <WaitForInputRef key={notificationId} notificationId={notificationId} />
                              ))}
                              {row.openQuestions?.map((notificationId) => (
                                <WaitForInputRef key={notificationId} notificationId={notificationId} open />
                              ))}
                            </>
                          )}
                          {row.waitFor?.map((dep) => (
                            <WaitForRef key={dep} depRef={dep} />
                          ))}
                        </span>
                      ) : (
                        <span className="text-cc-muted">{"\u2014"}</span>
                      )}
                    </>
                  )}
                </td>
              </BoardTableRow>
            );
          })}
        </tbody>
      </table>
    </div>
  );
});

/**
 * A board row: right-click (or long-press on touch) opens the quest actions search results offer,
 * with the quest's thread in the board's leader and its worker.
 */
function BoardTableRow({
  row,
  leaderSessionId,
  className,
  testId,
  threadKey,
  children,
}: {
  row: BoardRowData;
  leaderSessionId?: string;
  className: string;
  testId?: string;
  threadKey?: string;
  children: React.ReactNode;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const longPress = useLongPress((x, y) => setMenu({ x, y }));
  return (
    <>
      <tr
        className={`${className} pointer-coarse:select-none [-webkit-touch-callout:none]`}
        data-testid={testId}
        data-thread-key={threadKey}
        data-quest-id={row.questId}
        {...longPress.handlers}
        style={longPress.pressStyle}
      >
        {children}
      </tr>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={questMenuItems({
            questId: row.questId,
            open: () => openQuestOverlayRouteAware(row.questId),
            leaderSessionId,
            workerSessionId: row.worker,
          })}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
}
