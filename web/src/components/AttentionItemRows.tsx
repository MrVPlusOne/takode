import { useState, type ReactNode } from "react";
import { LONG_PRESS_TARGET_CLASS, useLongPress } from "../hooks/useLongPress.js";
import { attentionItemMenuItems, attentionPlaceMenuItems } from "../utils/attention-item-menu.js";
import {
  attentionPlaceKey,
  attentionSection,
  countNewThings,
  isUrgentAttentionItem,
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
  YourMoveBadge,
  YourMoveLine,
  attentionKindOf,
  formatRelativeTime,
} from "./AttentionKind.js";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu.js";
import { NotifyMeIcon } from "./NotifyMe.js";
import { ClockIcon, formatSnoozeUntil } from "./RemindLaterChoices.js";
import { NewThreadIcon, TopicIcon } from "./library/library-icons.js";
import { LeaderProfilePortraitImage } from "./LeaderProfilePortraitButton.js";
import { YourMoveRow } from "./YourMoveRows.js";
import { assistantRowParts, placeMenuItems, type AssistantRowInfo } from "./AttentionAssistantParts.js";
import { dismissYourMove } from "../api/your-move.js";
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
  assist,
}: {
  item: NextAttentionItem;
  onOpen: (item: NextAttentionItem) => void;
  sessionLabel?: string;
  sessionTag?: string;
  threads?: AttentionThreadTitles;
  isNext?: boolean;
  /** A one-line note on it, such as why it matters now (the assistant's, in a leader's overview). */
  note?: string;
  /** The Library topic its thread is filed under, named before the thread (a session's own list). */
  topic?: string | null;
  /** In the assistant order: why it sits here, and Not now. */
  assist?: AssistantRowInfo;
}) {
  const label = attentionItemLabel(item);
  const parts = assistantRowParts(assist);
  // With the assistant's step shown, its Your move note would say the same: a badge marks it instead.
  const stepShown = !!parts.step;
  const yourMoveBadge = item.yourMove && stepShown ? <YourMoveBadge /> : null;
  return (
    <AttentionRowButton
      name={label}
      onOpen={() => onOpen(item)}
      // Built when opened, so actions reflect the current state (such as which session is on screen).
      menuItems={() => withPlaceActions(withClearYourMove(attentionItemMenuItems(item), item.yourMove), assist)}
      isNext={isNext}
      testId="attention-item-row"
      kind={attentionKindOf(item)}
      place={item}
    >
      <span className="mt-0.5">
        <ItemIcon item={item} />
      </span>
      <span className="block min-w-0 flex-1">
        <span className="flex min-w-0 items-start gap-2">
          <span className="min-w-0 flex-1 truncate text-[12px] text-cc-fg/90" title={parts.step ? label : undefined}>
            {parts.step ?? label}
          </span>
          {isNext && <NextMark />}
        </span>
        <AttentionItemPlace
          place={attentionThreadPlace(item, threads)}
          sessionLabel={sessionLabel}
          sessionTag={sessionTag}
          timestamp={item.timestamp}
          topic={topic}
          badge={yourMoveBadge}
          extra={parts.extra}
        />
        {note && <AttentionNote note={note} />}
        {item.yourMove && !stepShown && (
          <YourMoveLine note={item.yourMove.note} testId="attention-your-move-line" prominent={!!assist} />
        )}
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
  badge,
  extra,
}: {
  place: AttentionThreadPlace | null;
  sessionLabel?: string;
  sessionTag?: string;
  timestamp: number;
  topic?: string | null;
  /** Before the line, such as a Your move badge. */
  badge?: ReactNode;
  /** After the age, such as a stated time. */
  extra?: string;
}) {
  const tail = [place ? sessionTag : null, timestamp > 0 ? formatRelativeTime(timestamp) : null, extra].filter(Boolean);
  const lead = place ? null : sessionLabel;
  const topicName = topic && place && topic !== place.thread ? topic : null;
  return (
    <span
      className="mt-0.5 flex min-w-0 items-baseline gap-1 text-[10px] text-cc-muted"
      data-testid="attention-item-place"
    >
      {badge}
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

/** One heading of an attention list and its items, in queue order. */
export interface AttentionGroup {
  id: string;
  title: string;
  ariaLabel: string;
  items: readonly NextAttentionItem[];
}

/** Today's sections (by type), in the order Next visits them. */
export function attentionSectionGroups(
  items: readonly NextAttentionItem[],
  kinds: readonly AttentionSection[],
): AttentionGroup[] {
  return kinds.map((kind) => ({
    id: kind,
    title: ATTENTION_SECTION_TITLE[kind],
    ariaLabel: GROUP_ARIA_LABEL[kind],
    items: items.filter((item) => attentionSection(item) === kind),
  }));
}

/**
 * Items under their group headings, in queue order: the order the Next steps visit them. A thread's
 * unread answers show as one row (its place); a Your move thread as its own row.
 */
export function AttentionItemSections({
  groups,
  onOpen,
  sessionLabelFor,
  sessionTagFor,
  threads,
  nextKey,
  noteFor,
  topicFor,
  portraitFor,
  assistFor,
}: {
  groups: readonly AttentionGroup[];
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
  /** In the assistant order: each place's reason line and Not now. */
  assistFor?: (item: NextAttentionItem) => AssistantRowInfo | undefined;
}) {
  const placeRow = (items: readonly NextAttentionItem[]) => {
    const first = items[0]!;
    const assist = assistFor?.(first);
    if (first.kind === "your-move") {
      return (
        <YourMoveRow
          key={first.key}
          item={first.mark}
          onOpen={() => onOpen(first)}
          threads={threads}
          sessionTagFor={() => sessionTagFor?.(first)}
          portraitFor={() => portraitFor?.(first)}
          isNext={first.key === nextKey}
          assist={assist}
        />
      );
    }
    if (first.kind === "unread" && !isUrgentAttentionItem(first)) {
      return (
        <AttentionPlaceRow
          key={attentionPlaceKey(first)}
          items={items}
          onOpen={onOpen}
          sessionTag={sessionTagFor?.(first)}
          sessionLabel={sessionLabelFor?.(first)}
          portrait={portraitFor?.(first)}
          topic={topicFor?.(first)}
          threads={threads}
          isNext={items.some((item) => item.key === nextKey)}
          note={noteFor?.(first)}
          assist={assist}
        />
      );
    }
    return (
      <AttentionItemRow
        key={first.key}
        item={first}
        onOpen={onOpen}
        sessionLabel={sessionLabelFor?.(first)}
        sessionTag={sessionTagFor?.(first)}
        threads={threads}
        isNext={first.key === nextKey}
        note={noteFor?.(first)}
        topic={topicFor?.(first)}
        assist={assist}
      />
    );
  };
  return (
    <>
      {groups.map((group) => {
        if (group.items.length === 0) return null;
        const places = byPlace(group.items);
        return (
          <section
            key={group.id}
            className="border-t border-cc-border/60 first:border-t-0"
            aria-label={group.ariaLabel}
            data-attention-section={group.id}
          >
            <div className="flex items-center justify-between bg-cc-hover/20 px-3 py-1.5">
              <span className="text-[11px] font-medium text-cc-muted">{group.title}</span>
              <span className="text-[10px] text-cc-muted/70">{places.length}</span>
            </div>
            <div className="divide-y divide-cc-border/20">{places.map((place) => placeRow(place.items))}</div>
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
  assist,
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
  /** In the assistant order: why it sits here, and Not now. */
  assist?: AssistantRowInfo;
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
  const parts = assistantRowParts(assist);
  const stepShown = !!parts.step;
  const yourMoveBadge = yourMove && stepShown ? <YourMoveBadge /> : null;
  const tail = [sessionTag, newest.timestamp > 0 ? formatRelativeTime(newest.timestamp) : null, parts.extra]
    .filter(Boolean)
    .join(" · ");
  return (
    <AttentionRowButton
      name={name}
      onOpen={() => onOpen(first)}
      menuItems={() => withPlaceActions(withClearYourMove(attentionPlaceMenuItems(items, first), yourMove), assist)}
      isNext={isNext}
      testId="attention-place-row"
      kind="unread"
      // The place, not its first answer: a thread's row keeps its name in the UI log as answers arrive.
      place={{ ...first, key: attentionPlaceKey(first) }}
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
          {parts.step ? (
            <span className="min-w-0 flex-1 truncate text-[12px] text-cc-fg/90" data-testid="attention-assistant-title">
              {parts.step}
            </span>
          ) : (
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
          )}
          {isNext && <NextMark />}
        </span>
        {parts.step ? (
          // The step leads: the thread's name and how much is new follow, without the newest's words.
          <span
            className="mt-0.5 flex min-w-0 items-baseline gap-1 text-[10px] text-cc-muted"
            data-testid="attention-place-summary"
          >
            {yourMoveBadge}
            <span className="min-w-0 truncate font-medium text-cc-fg/70" title={fullName}>
              {name}
            </span>
            <span className="shrink-0 text-cc-info">· {newThingsText(items)}</span>
            {tail && <span className="shrink-0">· {tail}</span>}
          </span>
        ) : (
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
            <span className="shrink-0">{tail}</span>
          </span>
        )}
        {note && <AttentionNote note={note} />}
        {yourMove && !stepShown && (
          <YourMoveLine note={yourMove.note} testId="attention-your-move-line" prominent={!!assist} />
        )}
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
  place,
  children,
}: {
  name: string;
  onOpen: () => void;
  menuItems: () => ContextMenuItem[];
  isNext: boolean;
  testId: string;
  kind: string;
  /** What the row opens, for the UI log (an item of the list it is in, and its thread). */
  place?: { key: string; sessionId: string; threadKey: string | null };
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
        data-ui-item={place?.key}
        data-ui-kind={kind}
        data-session-id={place?.sessionId}
        data-thread-key={place?.threadKey ?? undefined}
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
 * Adds "Dismiss Your move" to a row that carries the mark: it ends only the mark, so a wrong one is
 * fixed without marking unseen results read.
 */
/** In the assistant order, Not now leads a row's menu. */
export function withPlaceActions(items: ContextMenuItem[], assist: AssistantRowInfo | undefined): ContextMenuItem[] {
  return [...placeMenuItems(assist?.place), ...items];
}

function withClearYourMove(items: ContextMenuItem[], mark: YourMoveItem | undefined): ContextMenuItem[] {
  if (!mark) return items;
  return [
    ...items,
    {
      label: "Dismiss Your move",
      onClick: () =>
        void dismissYourMove(mark.sessionId, mark.threadKey).catch((error) =>
          console.warn("[your-move] Dismiss Your move failed:", error),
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
