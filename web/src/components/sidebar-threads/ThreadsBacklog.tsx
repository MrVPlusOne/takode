import { proceedPlanNote } from "../../utils/proceed-plan.js";
import { useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useGlobalNeedsInputEntries } from "../../hooks/useGlobalNeedsInputEntries.js";
import { openAttentionItem } from "../../hooks/useNextAttention.js";
import { useAttentionThreadTitles } from "../../hooks/useAttentionThreadTitles.js";
import { useStore } from "../../store.js";
import { attentionItemMenuItems } from "../../utils/attention-item-menu.js";
import { attentionThreadOf, waitingThreads, type AttentionThreadOwners } from "../../utils/attention-threads.js";
import { buildAttentionBacklog, collectThreadReminders, type NextAttentionItem } from "../../utils/next-attention.js";
import { useRememberedFold } from "../../utils/remembered-folds.js";
import { useYourMoves, yourMoveMenuItems } from "../../utils/your-move.js";
import { ContextMenu, type ContextMenuItem } from "../ContextMenu.js";
import { NextChevron } from "../AttentionKind.js";
import { formatSnoozeUntil } from "../RemindLaterChoices.js";
import { WaitingEndLine, ThreadRowButton, waitingThreadRow } from "./ThreadsList.js";
import type { LeaderThreadsInput, ThreadRow } from "./SidebarThreadsMode.js";

/** What the line counts: muted questions, and snoozed questions, reminders and Your moves. */
export interface ThreadsBacklogCounts {
  muted: number;
  snoozed: number;
}

/**
 * The muted and snoozed part of the attention list, as one quiet line under what waits
 * (`backlogLabel`), only while it holds something; it unfolds in place into thread rows. Kept from
 * the old top-bar list (Dec 19): a muted question still holds up its agent and must stay findable
 * across sessions, and a session's own Next chip hides when it has only snoozed items. None of it
 * counts or comes up with Next until it is active again. Threads Notify Me watches without a result
 * are not listed (Jiayi, Dec 19: tracking costs nothing and lasts until Stop tracking, so they never
 * cleared; a new result shows as an ordinary waiting thread anyway).
 */
export function ThreadsBacklog({
  owners,
  leaders,
  leaderId,
  onOpen,
  endLine,
}: {
  owners: AttentionThreadOwners;
  leaders: readonly LeaderThreadsInput[];
  /** Only this leader's (its Home): items whose thread `owners` place under it. */
  leaderId?: string;
  /** Opens what a row points to (`go`), closing the card first when the list is one. */
  onOpen: (go: () => void) => void;
  /** Draws the line where the other threads start after it (when nothing waits above it). */
  endLine: boolean;
}) {
  const { mutedEntries } = useGlobalNeedsInputEntries();
  const [folded, toggle] = useRememberedFold("threads:backlog", true);
  const reminderSource = useStore(
    useShallow((s) => ({
      sdkSessions: s.sdkSessions,
      syncedProjectionValues: s.syncedProjectionValues,
      syncedProjectionKeys: s.syncedProjectionKeys,
    })),
  );
  const reminders = useMemo(() => collectThreadReminders(reminderSource), [reminderSource]);
  const { snoozed: yourMoveSnoozed } = useYourMoves();
  const items = useMemo(() => {
    const backlog = buildAttentionBacklog({ muted: mutedEntries, tracked: [], reminders });
    const marks: NextAttentionItem[] = yourMoveSnoozed.map((mark) => ({
      kind: "your-move",
      mark,
      key: mark.key,
      sessionId: mark.sessionId,
      threadKey: mark.threadKey,
      label: mark.note,
      timestamp: mark.setAt,
    }));
    const all = [...backlog.muted, ...backlog.reminders, ...marks];
    if (!leaderId) return all;
    return all.filter((item) => {
      const thread = attentionThreadOf(item, owners);
      return thread.leader && thread.sessionId === leaderId;
    });
  }, [mutedEntries, reminders, yourMoveSnoozed, leaderId, owners]);
  const counts = backlogCounts(items);
  const titles = useAttentionThreadTitles(items);
  const sdkSessions = useStore((s) => s.sdkSessions);
  const [menu, setMenu] = useState<{ item: NextAttentionItem; x: number; y: number } | null>(null);
  const rows = useMemo(() => {
    if (folded) return [];
    const nodes = new Map(leaders.map(({ node }) => [node.leader.id, node]));
    return waitingThreads(items, owners).map((thread) => {
      const first = thread.items[0]!;
      const row = waitingThreadRow(thread, (sessionId) => nodes.get(sessionId), titles);
      // Quiet: nothing here counts until it is active again.
      const quiet: ThreadRow = {
        ...row,
        counts: { permission: 0, unread: 0, running: 0 },
        group: "idle",
        label: backlogNote(first),
      };
      return { row: quiet, item: first };
    });
  }, [folded, items, owners, leaders, titles]);

  const total = counts.muted + counts.snoozed;
  if (total === 0) return null;
  const label = backlogLabel(counts);
  return (
    <div data-testid="threads-backlog">
      {menu && <ContextMenu x={menu.x} y={menu.y} items={backlogMenuItems(menu.item)} onClose={() => setMenu(null)} />}
      <button
        type="button"
        onClick={toggle}
        aria-expanded={!folded}
        className="flex w-full items-center gap-1 rounded-lg px-2 py-1 text-left text-[11px] text-cc-muted transition-colors hover:bg-cc-hover cursor-pointer"
        data-testid="threads-backlog-toggle"
        title={`${folded ? "Show" : "Hide"} ${BACKLOG_EXPLAINED}`}
      >
        <NextChevron className={`h-3 w-3 shrink-0 transition-transform ${folded ? "" : "rotate-90"}`} />
        <span className="min-w-0 truncate">{label}</span>
      </button>
      {!folded && (
        <div className="space-y-0.5" data-ui-list="threads-backlog">
          {rows.length === 0 && <p className="px-2 py-1 text-[11px] text-cc-muted">Loading…</p>}
          {rows.map(({ row, item }) => (
            <ThreadRowButton
              key={row.key}
              row={row}
              current={false}
              onOpen={() => onOpen(() => openAttentionItem(item, sdkSessions))}
              onOpenMenu={(x, y) => setMenu({ item, x, y })}
              onHoverStart={() => {}}
              onHoverEnd={() => {}}
            />
          ))}
        </div>
      )}
      {endLine && <WaitingEndLine />}
    </div>
  );
}

/** What the line counts: muted questions, and every snoozed question, reminder and Your move. */
function backlogCounts(items: readonly NextAttentionItem[]): ThreadsBacklogCounts {
  const muted = items.filter(
    (item) => item.kind === "needs-input" && item.entry.notification.snoozedUntil === undefined,
  ).length;
  return { muted, snoozed: items.length - muted };
}

/** The line's hover text: what it holds and why none of it counts. */
const BACKLOG_EXPLAINED =
  "what you set aside: questions you muted or snoozed, and threads and Your moves you asked to be reminded of later. None of it counts or comes up with Next until it is back.";

/**
 * The line's words, saying what it holds (Jiayi, Dec 19: "Tracked 10" didn't say what it was), as
 * "Set aside: 2 muted · 1 snoozed".
 */
export function backlogLabel({ muted, snoozed }: ThreadsBacklogCounts): string {
  const parts = [muted > 0 && `${muted} muted`, snoozed > 0 && `${snoozed} snoozed`].filter(Boolean);
  return `Set aside: ${parts.join(" · ")}`;
}

/** The second line of a backlog row: why it is here and, when snoozed, when it comes back. */
function backlogNote(item: NextAttentionItem): string {
  if (item.kind === "needs-input") {
    const { snoozedUntil, summary } = item.entry.notification;
    const note = snoozedUntil !== undefined ? `Snoozed until ${formatSnoozeUntil(snoozedUntil)}` : `Muted: ${summary}`;
    // It may still go ahead on its default while set aside; Wait for me is in the row's menu.
    const plan = proceedPlanNote(item.entry.notification);
    return plan ? `${note} · ${plan}` : note;
  }
  if (item.kind === "unread" && item.remindAt !== undefined) return `Reminder ${formatSnoozeUntil(item.remindAt)}`;
  if (item.kind === "your-move")
    return item.mark.snoozedUntil !== undefined
      ? `Your move, back ${formatSnoozeUntil(item.mark.snoozedUntil)}`
      : `Your move: ${item.mark.note}`;
  return item.label;
}

/** A backlog row's actions: Unmute or Cancel snooze, Change or Cancel reminder, Dismiss. */
function backlogMenuItems(item: NextAttentionItem): ContextMenuItem[] {
  if (item.kind === "your-move") return yourMoveMenuItems(item.sessionId, item.mark.threadKey);
  return attentionItemMenuItems(item);
}
