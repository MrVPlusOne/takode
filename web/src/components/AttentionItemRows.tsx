import { useState, type ReactNode } from "react";
import { LONG_PRESS_TARGET_CLASS, useLongPress } from "../hooks/useLongPress.js";
import { attentionItemMenuItems, attentionPlaceMenuItems } from "../utils/attention-item-menu.js";
import {
  attentionPlaceKey,
  attentionSection,
  countNewThings,
  type AttentionSection,
  type NextAttentionItem,
} from "../utils/next-attention.js";
import { firstUnreadResult } from "../utils/notification-navigation.js";
import type { AttentionThreadTitles } from "../hooks/useAttentionThreadTitles.js";
import { LEADER_LOG_LABEL, MAIN_THREAD_KEY } from "../utils/thread-projection.js";
import { isTopicViewKey } from "../../shared/topic-thread-key.js";
import {
  ATTENTION_SECTION_TITLE,
  AttentionKindIcon,
  BellIcon,
  YourMoveIcon,
  attentionKindOf,
  formatRelativeTime,
} from "./AttentionKind.js";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu.js";
import { NotifyMeIcon } from "./NotifyMe.js";
import { ClockIcon, formatSnoozeUntil } from "./RemindLaterChoices.js";
import { NewThreadIcon, TopicIcon } from "./library/library-icons.js";
import { LeaderProfilePortraitImage } from "./LeaderProfilePortraitButton.js";
import { YourMoveRow } from "./YourMoveRows.js";
import { finishYourMove } from "../api/your-move.js";
import type { YourMoveItem } from "../utils/your-move.js";
import type { LeaderProfilePortrait } from "../../shared/leader-profile-portraits.js";

const QUEST_THREAD = /^q-\d+$/;

const GROUP_ARIA_LABEL: Record<AttentionSection, string> = {
  "needs-input": "Questions for you",
  urgent: "Urgent results",
  reminder: "Reminders that came due",
  "notify-me": "Notify Me results",
  unread: "Unread results",
  "your-move": "Threads waiting on your move",
};

/**
 * The row's first line: what needs attention. Where it lives goes on the second
 * line. A tracked thread without a result has nothing new to say, so its first
 * line is its title, which the second line then leaves out.
 */
export function attentionItemLabel(item: NextAttentionItem): string {
  if (item.kind === "your-move") return item.mark.note;
  if (item.kind === "unread" && item.remindAt !== undefined) return `Reminder ${formatSnoozeUntil(item.remindAt)}`;
  if (item.kind === "unread" && item.notification) return unreadMessageLabel(item.summary);
  if (item.kind === "unread") return item.threadKey === null ? "Latest result" : item.summary || "New result";
  // The second line names the thread a reminder brings back.
  if (item.kind === "notify-me" && item.entry.pending?.reminder) return "Reminder";
  if (item.kind === "notify-me") return item.entry.pending?.summary || withoutQuestId(item.label, item.threadKey ?? "");
  return item.label;
}

/**
 * One unread message's words, without the thread its summary starts with ("Answer in q-12 | ",
 * "Thread ready: q-12 | "): the row's second line names the thread already.
 */
export function unreadMessageLabel(summary: string | undefined): string {
  const text = (summary ?? "").trim();
  const words = text
    .replace(/^(?:Answer|Report) in [^|]+\|\s*/i, "")
    .replace(/^Thread ready: [^|]+\|\s*/i, "")
    .replace(/^q-\d+ ready for review:\s*/i, "Finished: ");
  return words || text || "New result";
}

/** Muted prompts and tracked threads without a result take quiet icons, so they never read as waiting. */
export function ItemIcon({ item }: { item: NextAttentionItem }) {
  if (item.kind === "unread" && item.remindAt !== undefined)
    return (
      <span className="inline-flex text-cc-muted">
        <ClockIcon />
      </span>
    );
  if (item.kind === "needs-input" && item.entry.notification.muted)
    return <BellIcon className="h-3.5 w-3.5 shrink-0 text-cc-muted" />;
  if (item.kind === "notify-me" && !item.entry.pending) return <NotifyMeIcon className="h-3.5 w-3.5" />;
  return <AttentionKindIcon kind={attentionKindOf(item)} />;
}

/**
 * The thread tab an item belongs to, for its second line: "q-12" with the
 * tab's title, or "Main". Null for session-level items and for sessions
 * without thread tabs, whose second line names the session instead. A tab
 * title stays put while the leader moves on to other quests.
 */
export function attentionThreadPlace(
  item: NextAttentionItem,
  threads?: AttentionThreadTitles,
): AttentionThreadPlace | null {
  const key = item.threadKey?.trim().toLowerCase();
  if (!key) return null;
  if (key === MAIN_THREAD_KEY)
    return threads?.hasThreadTabs(item.sessionId) ? { thread: LEADER_LOG_LABEL, title: "" } : null;
  if (item.kind === "notify-me" && !item.entry.pending) return { thread: key, title: "" };
  // A topic conversation or user thread has no short ID worth showing: it reads by its name alone.
  if (isTopicViewKey(key)) return { thread: threads?.titleFor(item.sessionId, key) ?? "Thread", title: "" };
  const fallback =
    item.kind === "notify-me" ? withoutQuestId(item.entry.title, key) : item.kind === "unread" ? item.label : "";
  return { thread: key, title: threads?.titleFor(item.sessionId, key) ?? fallback };
}

export interface AttentionThreadPlace {
  thread: string;
  title: string;
}

function withoutQuestId(title: string, questId: string): string {
  const trimmed = title.trim();
  return trimmed.toLowerCase().startsWith(`${questId} `) ? trimmed.slice(questId.length).trim() : trimmed;
}

/**
 * One item in an attention list: what it is and where it lives. Tapping it goes there, like a
 * thread tab group's rows; right-click or long-press opens the actions that fit its kind (see
 * `attentionItemMenuItems`).
 * The second line names the thread tab it belongs to ("q-12 Title · #2851 ·
 * 5m ago", or "Main · #2851 · …"), and `sessionLabel` for session-level items
 * without a thread. `sessionTag` is the short session reference kept beside a
 * thread; lists inside one session leave both out. `isNext` marks the item the
 * list's Next step opens.
 */
export function AttentionItemRow({
  item,
  onOpen,
  sessionLabel,
  sessionTag,
  threads,
  isNext = false,
  note,
  topic,
}: {
  item: NextAttentionItem;
  onOpen: (item: NextAttentionItem) => void;
  sessionLabel?: string;
  sessionTag?: string;
  threads?: AttentionThreadTitles;
  isNext?: boolean;
  /** A one-line note on it, such as why it matters now (the Scribe's, in a leader's overview). */
  note?: string;
  /** The Library topic its thread is filed under, named before the thread (a session's own list). */
  topic?: string | null;
}) {
  const label = attentionItemLabel(item);
  return (
    <AttentionRowButton
      name={label}
      onOpen={() => onOpen(item)}
      // Built when opened, so actions reflect the current state (such as which session is on screen).
      menuItems={() => withClearYourMove(attentionItemMenuItems(item), item.yourMove)}
      isNext={isNext}
      testId="attention-item-row"
      kind={attentionKindOf(item)}
    >
      <span className="mt-0.5">
        <ItemIcon item={item} />
      </span>
      <span className="block min-w-0 flex-1">
        <span className="flex min-w-0 items-start gap-2">
          <span className="min-w-0 flex-1 truncate text-[12px] text-cc-fg/90">{label}</span>
          {isNext && <NextMark />}
        </span>
        <AttentionItemPlace
          place={attentionThreadPlace(item, threads)}
          sessionLabel={sessionLabel}
          sessionTag={sessionTag}
          timestamp={item.timestamp}
          topic={topic}
        />
        {note && <AttentionNote note={note} />}
        {item.yourMove && <YourMoveLine note={item.yourMove.note} />}
      </span>
    </AttentionRowButton>
  );
}

/**
 * The row's second line: the topic and thread tab (or session) first, then the short session tag
 * and age, which never truncate. Like the breadcrumb, a topic comes before its thread ("Topic ›
 * q-12 Title"); a thread named like its topic (the topic's own conversation) shows the name once.
 */
export function AttentionItemPlace({
  place,
  sessionLabel,
  sessionTag,
  timestamp,
  topic,
}: {
  place: AttentionThreadPlace | null;
  sessionLabel?: string;
  sessionTag?: string;
  timestamp: number;
  topic?: string | null;
}) {
  const tail = [place ? sessionTag : null, timestamp > 0 ? formatRelativeTime(timestamp) : null].filter(Boolean);
  const lead = place ? null : sessionLabel;
  const topicName = topic && place && topic !== place.thread ? topic : null;
  return (
    <span
      className="mt-0.5 flex min-w-0 items-baseline gap-1 text-[10px] text-cc-muted"
      data-testid="attention-item-place"
    >
      {topicName && (
        <span
          className="inline-flex min-w-0 max-w-[45%] shrink-0 items-baseline gap-1"
          data-testid="attention-item-topic"
        >
          <TopicIcon className="h-3 w-3 shrink-0 self-center text-cc-primary" />
          <span className="truncate font-medium text-cc-fg/70">{topicName}</span>
          <span aria-hidden="true">›</span>
        </span>
      )}
      {place ? (
        <span className="min-w-0 truncate">
          <span className="font-medium text-cc-fg/70">{place.thread}</span>
          {place.title && <span> {place.title}</span>}
        </span>
      ) : (
        lead && <span className="min-w-0 truncate">{lead}</span>
      )}
      {tail.length > 0 && (
        <span className="shrink-0">
          {place || lead ? "· " : ""}
          {tail.join(" · ")}
        </span>
      )}
    </span>
  );
}

/**
 * Items grouped by section, in queue order: the order the Next steps visit them. Unread answers
 * are grouped by their Library topic under a small heading. `kinds` picks which sections to show
 * (the feed inbox renders its prompts itself).
 */
export function AttentionItemSections({
  items,
  kinds,
  onOpen,
  sessionLabelFor,
  sessionTagFor,
  threads,
  nextKey,
  noteFor,
  topicFor,
  portraitFor,
}: {
  items: readonly NextAttentionItem[];
  kinds: readonly AttentionSection[];
  onOpen: (item: NextAttentionItem) => void;
  sessionLabelFor?: (item: NextAttentionItem) => string | undefined;
  sessionTagFor?: (item: NextAttentionItem) => string | undefined;
  threads?: AttentionThreadTitles;
  nextKey?: string | null;
  /** A one-line note per item (a place takes its first item's). */
  noteFor?: (item: NextAttentionItem) => string | undefined;
  /** The topic to name as a small tag on a row's second line (the session list's rows). */
  topicFor?: (item: NextAttentionItem) => string | null | undefined;
  /** A leader's portrait, for the rows of threads across sessions. */
  portraitFor?: (item: NextAttentionItem) => LeaderProfilePortrait | undefined;
}) {
  const row = (item: NextAttentionItem) => (
    <AttentionItemRow
      key={item.key}
      item={item}
      onOpen={onOpen}
      sessionLabel={sessionLabelFor?.(item)}
      sessionTag={sessionTagFor?.(item)}
      threads={threads}
      isNext={item.key === nextKey}
      note={noteFor?.(item)}
      topic={topicFor?.(item)}
    />
  );
  return (
    <>
      {kinds.map((kind) => {
        const group = items.filter((item) => attentionSection(item) === kind);
        if (group.length === 0) return null;
        return (
          <section
            key={kind}
            className="border-t border-cc-border/60 first:border-t-0"
            aria-label={GROUP_ARIA_LABEL[kind]}
            data-attention-section={kind}
          >
            <div className="flex items-center justify-between bg-cc-hover/20 px-3 py-1.5">
              <span className="text-[11px] font-medium text-cc-muted">{ATTENTION_SECTION_TITLE[kind]}</span>
              <span className="text-[10px] text-cc-muted/70">
                {kind === "unread" ? byPlace(group).length : group.length}
              </span>
            </div>
            <div className="divide-y divide-cc-border/20">
              {kind === "unread"
                ? byPlace(group).map((place) => (
                    <AttentionPlaceRow
                      key={place.key}
                      items={place.items}
                      onOpen={onOpen}
                      sessionTag={sessionTagFor?.(place.items[0]!)}
                      sessionLabel={sessionLabelFor?.(place.items[0]!)}
                      portrait={portraitFor?.(place.items[0]!)}
                      topic={topicFor?.(place.items[0]!)}
                      threads={threads}
                      isNext={place.items.some((item) => item.key === nextKey)}
                      note={noteFor?.(place.items[0]!)}
                    />
                  ))
                : kind === "your-move"
                  ? group.map((item) =>
                      item.kind === "your-move" ? (
                        <YourMoveRow
                          key={item.key}
                          item={item.mark}
                          onOpen={() => onOpen(item)}
                          threads={threads}
                          sessionTagFor={() => sessionTagFor?.(item)}
                          portraitFor={() => portraitFor?.(item)}
                          isNext={item.key === nextKey}
                        />
                      ) : null,
                    )
                  : group.map(row)}
            </div>
          </section>
        );
      })}
    </>
  );
}

/** Unread items split into their places (queue order already keeps a place together). */
function byPlace(items: readonly NextAttentionItem[]) {
  const places: Array<{ key: string; items: NextAttentionItem[] }> = [];
  for (const item of items) {
    const key = attentionPlaceKey(item);
    const last = places.at(-1);
    if (last?.key === key) last.items.push(item);
    else places.push({ key, items: [item] });
  }
  return places;
}

/**
 * One thread with new things in the attention list, named as the status row and the Threads view
 * name it (Jiayi, Nov 2: rows were Library topics before): a quest by its title, a reopened one by
 * its newest round first, a plain thread by its name, Main as the leader log; with its leader's
 * portrait across sessions. Then how many new answers it holds ("3 new answers", answers to one
 * request counted once) and the newest one's words. Tapping it opens its first unread; the menu
 * marks it all read or brings it back later.
 */
function AttentionPlaceRow({
  items,
  onOpen,
  sessionLabel,
  sessionTag,
  portrait,
  topic,
  threads,
  isNext,
  note,
}: {
  items: readonly NextAttentionItem[];
  onOpen: (item: NextAttentionItem) => void;
  sessionLabel?: string;
  sessionTag?: string;
  /** The leader's portrait, in the list across sessions. */
  portrait?: LeaderProfilePortrait;
  /** Its Library topic, a small tag on the second line (the session list's rows). */
  topic?: string | null;
  threads?: AttentionThreadTitles;
  isNext: boolean;
  note?: string;
}) {
  const first = firstUnreadItem(items);
  const yourMove = items.find((item) => item.yourMove)?.yourMove;
  const newest = items.reduce((latest, item) => (item.timestamp > latest.timestamp ? item : latest), items[0]!);
  const threadPlace = attentionThreadPlace(first, threads);
  const questId = threadPlace && QUEST_THREAD.test(threadPlace.thread) ? threadPlace.thread : null;
  // A quest is named by its title alone, as in the Threads view; hovering shows its number.
  const name = threadPlace
    ? questId
      ? threadPlace.title || questId
      : threadPlace.thread
    : (sessionLabel ?? "Latest result");
  const fullName = questId ? `${questId} ${name}` : name;
  return (
    <AttentionRowButton
      name={name}
      onOpen={() => onOpen(first)}
      menuItems={() => withClearYourMove(attentionPlaceMenuItems(items, first), yourMove)}
      isNext={isNext}
      testId="attention-place-row"
      kind="unread"
    >
      <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center">
        {portrait ? (
          <span title={sessionLabel} className="flex">
            <LeaderProfilePortraitImage portrait={portrait} size="sm" />
          </span>
        ) : (
          <AttentionKindIcon kind="unread" />
        )}
      </span>
      <span className="block min-w-0 flex-1">
        <span className="flex min-w-0 items-start gap-2">
          <span
            className="flex min-w-0 flex-1 gap-1.5 text-[12px] text-cc-fg/90"
            title={fullName}
            data-testid="attention-place-name"
          >
            <span className="min-w-0 truncate">
              {!questId && threadPlace && isTopicViewKey(first.threadKey ?? "") && (
                <NewThreadIcon className="mr-1 inline h-3 w-3 align-[-1px] text-cc-primary" />
              )}
              {name}
            </span>
          </span>
          {isNext && <NextMark />}
        </span>
        <span
          className="mt-0.5 flex min-w-0 items-baseline gap-1 text-[10px] text-cc-muted"
          data-testid="attention-place-summary"
        >
          {topic && topic !== name && (
            <span
              className="inline-flex min-w-0 max-w-[35%] shrink-0 items-baseline gap-1"
              data-testid="attention-item-topic"
            >
              <TopicIcon className="h-3 w-3 shrink-0 self-center text-cc-primary" />
              <span className="truncate font-medium text-cc-fg/70">{topic}</span>
              <span aria-hidden="true">·</span>
            </span>
          )}
          <span className="shrink-0 text-cc-info">{newThingsText(items)}</span>
          <span className="min-w-0 truncate">· {attentionItemLabel(newest)}</span>
          <span className="shrink-0">
            {[sessionTag, newest.timestamp > 0 ? formatRelativeTime(newest.timestamp) : null]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </span>
        {note && <AttentionNote note={note} />}
        {yourMove && <YourMoveLine note={yourMove.note} />}
      </span>
    </AttentionRowButton>
  );
}

/**
 * A row of the attention list as one button (Jiayi, Dec 10: a small Go to was the only way in, unlike
 * the thread tab groups' rows). `name` is what it opens, read as "Go to <name>"; its inside holds
 * no other control. Right-click or long-press opens `menuItems`, and the long-press never also opens the row.
 */
export function AttentionRowButton({
  name,
  onOpen,
  menuItems,
  isNext,
  testId,
  kind,
  children,
}: {
  name: string;
  onOpen: () => void;
  menuItems: () => ContextMenuItem[];
  isNext: boolean;
  testId: string;
  kind: string;
  children: ReactNode;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const longPress = useLongPress((x, y) => {
    const items = menuItems();
    if (items.length > 0) setMenu({ x, y, items });
  });
  return (
    <>
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Go to ${name}`}
        {...longPress.handlers}
        style={longPress.pressStyle}
        className={`flex w-full items-start gap-2 px-3 py-2 text-left transition-colors cursor-pointer hover:bg-cc-hover/40 focus-visible:outline-none focus-visible:bg-cc-hover/40 ${LONG_PRESS_TARGET_CLASS} ${isNext ? "bg-cc-hover/30" : ""}`}
        data-testid={testId}
        data-attention-kind={kind}
        data-attention-next={isNext ? "true" : undefined}
      >
        {children}
      </button>
      {/* Outside the row, so taps and right-clicks in the menu do not reach the row's gesture handlers. */}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </>
  );
}

/** Marks the row the list's Next step opens. */
export function NextMark() {
  return (
    <span className="shrink-0 rounded border border-cc-border/70 px-1 py-px text-[10px] font-medium text-cc-muted">
      Next
    </span>
  );
}

/**
 * The thread is also the user's move: a quiet line under the row that already stands for it (Dec 11
 * deep brainstorm: each thread shows and counts once). Once the row goes, the thread moves to the
 * Your move section.
 */
function YourMoveLine({ note }: { note: string }) {
  return (
    <span
      className="mt-0.5 flex min-w-0 items-center gap-1 text-[11px] text-cc-fg/75"
      title={`Your move: ${note}`}
      data-testid="attention-your-move-line"
    >
      <YourMoveIcon className="h-3 w-3 shrink-0" />
      <span className="shrink-0 font-medium">Your move</span>
      <span className="min-w-0 truncate">· {note}</span>
    </span>
  );
}

/**
 * Adds "Clear Your move" to a row that carries the mark: it ends only the mark, so a wrong one is
 * fixed without marking unseen results read.
 */
function withClearYourMove(items: ContextMenuItem[], mark: YourMoveItem | undefined): ContextMenuItem[] {
  if (!mark) return items;
  return [
    ...items,
    {
      label: "Clear Your move",
      onClick: () =>
        void finishYourMove(mark.sessionId, mark.threadKey).catch((error) =>
          console.warn("[your-move] Clear Your move failed:", error),
        ),
    },
  ];
}

/** A row's one-line note, under its place line. */
function AttentionNote({ note }: { note: string }) {
  return (
    <span className="mt-0.5 block truncate text-[11.5px] text-cc-fg/75" title={note} data-testid="attention-note">
      {note}
    </span>
  );
}

/** "3 new answers", "1 new answer, 1 finished": answers to one request count once. */
export function newThingsText(items: readonly NextAttentionItem[]): string {
  const finished = items.filter(
    (item) => item.kind === "unread" && item.notification?.unreadReason === "quest-complete",
  );
  const rest = items.filter((item) => !finished.includes(item));
  const answers = countNewThings(rest);
  const parts = [
    answers ? `${answers} new ${answers === 1 ? "answer" : "answers"}` : null,
    finished.length ? `${finished.length} finished` : null,
  ];
  return parts.filter(Boolean).join(", ");
}

/** The place's first unread, where opening it lands: answers and reports oldest first, then finished quests. */
export function firstUnreadItem(items: readonly NextAttentionItem[]): NextAttentionItem {
  const withNotification = items.filter((item) => item.kind === "unread" && item.notification);
  const notifications = withNotification.flatMap((item) =>
    item.kind === "unread" && item.notification ? [item.notification] : [],
  );
  const first = firstUnreadResult(notifications, () => true);
  return withNotification.find((item) => item.kind === "unread" && item.notification === first) ?? items[0]!;
}
