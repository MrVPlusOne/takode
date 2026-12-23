/**
 * Labels and Not now on what a leader's threads and questions hold for the user (see
 * `shared/attention-triage.ts`): the assistant labels them (`takode assistant triage`), the user puts one
 * off from the Needs attention list, and browsers get both through the leader tab projection. Kept
 * on the leader session, so they survive restarts. Nothing here alerts, counts or answers anything.
 */
import {
  ATTENTION_TRIAGE_MAX_ITEMS,
  isQuestionTriageRef,
  type AttentionLabel,
  type AttentionTriage,
  type AttentionTriageLine,
} from "../../shared/attention-triage.js";
import { leaderMessageThreadKey } from "../../shared/leader-thread-response-routing.js";
import { threadAddress } from "../../shared/topic-thread-key.js";
import { isRootAgentHistoryMessage } from "../root-agent-feed-message.js";
import type { PhoneAlertOptions } from "../phone-alert-status.js";
import { questSources } from "../quest-source-index.js";
import type { BoardRow, BrowserIncomingMessage, SessionNotification } from "../session-types.js";
import { isActualHumanUserMessage } from "../user-message-classification.js";
import { FLOW_MS, FROM_LEAD_MS, urgentFrom, type UserAvailability } from "../../shared/attention-order.js";
import { getUserVisibleSessionNotifications } from "./session-notification-controller.js";
import { openYourTurnMarks, yourTurnKey } from "./your-turn.js";

type SessionLike = any;

interface TriageDeps {
  /** Also republishes the session's projections, where browsers read the labels. */
  persistSession: (session: SessionLike) => void;
}

let userAvailability: () => UserAvailability | null = () => null;

/** Where the projection reads when the user is around (their usual away hours, a declared absence). */
export function setUserAvailability(source: () => UserAvailability | null): void {
  userAvailability = source;
}

/** Thread entries nothing touched for this long are dropped. */
const KEPT_MS = 30 * 24 * 60 * 60 * 1000;
/** A stated time this far past asks the assistant to label the item again. */
const PASSED_MS = 60 * 60 * 1000;
/** Put off this often since its label: the assistant is asked to label it again. */
export const RELABEL_AFTER_NOT_NOW = 2;
/** Looks at an ask, left unanswered, after which the assistant judges it again (it may be too big). */
export const RELABEL_AFTER_LOOKS = 4;

/**
 * The key an item is kept under: a question's notification ID, else the conversation its thread
 * reads in (like Your turn marks). Null for a ref that names neither.
 */
export function triageKey(ref: string): string | null {
  const trimmed = ref.trim().toLowerCase();
  if (isQuestionTriageRef(trimmed)) return trimmed;
  return yourTurnKey(trimmed);
}

/**
 * The assistant's labels. A line whose item is gone (a question answered, an unknown ref) is skipped
 * with the reason, so a late label never lands on something that changed. `through` is when the
 * message the assistant works from was sent: a thread result newer than that is not judged yet.
 */
export function labelAttentionItems(
  session: SessionLike,
  lines: readonly AttentionTriageLine[],
  input: { through: number; now?: number },
  deps: TriageDeps,
): { saved: string[]; skipped: Array<{ ref: string; why: string }> } {
  const now = input.now ?? Date.now();
  const saved: string[] = [];
  const skipped: Array<{ ref: string; why: string }> = [];
  const items: Record<string, StoredTriage> = { ...session.state.leaderTriage };
  for (const line of lines) {
    const key = triageKey(line.ref);
    if (!key) {
      skipped.push({ ref: line.ref, why: "not a question (n-N) or thread (q-N, t-N, main)" });
      continue;
    }
    const question = isQuestionTriageRef(key);
    if (question && !openQuestion(session, key)) {
      skipped.push({ ref: line.ref, why: "that question was answered or is gone" });
      continue;
    }
    // FYI drops an item to the bottom: never for something the user owes an answer or a step.
    if (
      line.effort === "fyi" &&
      (question || openYourTurnMarks(session)[key] || line.by !== undefined || line.from !== undefined)
    ) {
      skipped.push({
        ref: line.ref,
        why: "fyi is only for results that ask nothing (not a question, a Your turn or a stated time)",
      });
      continue;
    }
    const given: AttentionLabel = {
      effort: line.effort,
      waits: line.waits,
      ...(line.who ? { who: line.who.trim() } : {}),
      step: line.step,
      at: now,
      ...(line.by !== undefined ? { by: line.by } : {}),
      ...(line.from !== undefined ? { from: line.from } : {}),
      ...(line.ready && !question ? { ready: true } : {}),
      ...(question ? {} : { through: Math.min(input.through, now) }),
    };
    const { duringWork: _work, beforeRead: _read, ...previous } = items[key] ?? {};
    const unread = !question && openResults(session).some((result) => yourTurnKey(ownerThread(result)) === key);
    const label = unread ? withUnreadTier(session, key, given, previous.label) : given;
    items[key] = {
      ...previous,
      label,
      board: boardFacts(session, key),
      ...(unread ? { beforeRead: true } : {}),
      // A thread's step judged while its work ran (held, not `ready`) is judged again once it settles.
      ...(!question && !label.ready && label.effort !== "fyi" && threadWorking(session, key)
        ? { duringWork: true }
        : {}),
    };
    saved.push(line.ref);
  }
  if (saved.length) {
    session.state.leaderTriage = pruned(session, items, now);
    deps.persistSession(session);
  }
  return { saved, skipped };
}

/**
 * A thread's label while results of its are unread: one that judges only the newest ("landed") must not
 * drop an earlier report nobody has read to FYI or a glance, so the more pressing of the two says where
 * the thread goes. A label given again for the same results is a correction and stands.
 */
function withUnreadTier(
  session: SessionLike,
  key: string,
  given: AttentionLabel,
  previous: AttentionLabel | undefined,
): AttentionLabel {
  const tier = ({ effort }: AttentionLabel) => (effort === "fyi" ? 0 : effort === "quick" ? 1 : 2);
  if (!previous || previous.waits !== "none" || given.waits !== "none" || tier(previous) <= tier(given)) return given;
  const covered = previous.through ?? previous.at;
  const results = openResults(session).filter((result) => yourTurnKey(ownerThread(result)) === key);
  const stillUnread = results.some((result) => result.timestamp <= covered);
  const newer = results.some((result) => result.timestamp > covered);
  return stillUnread && newer ? { ...previous, at: given.at, through: given.through } : given;
}

/**
 * Not now: the item goes to Later until something new arrives in it or the user brings it back, or
 * with `until`, until then (`wakeDueLaterItems` brings it back to its place and tells the phone). It
 * stays unread and unanswered; a question there is quiet meanwhile (`put-off-items.ts`). `by`: a leader did it for the user, with the user's words.
 * Putting off a question puts off what else waits in its thread with it: the user pressed Later on the
 * thread's one row. Returns the item's triage, or null for a ref that names nothing.
 */
export function putOffAttentionItem(
  session: SessionLike,
  ref: string,
  deps: TriageDeps,
  now = Date.now(),
  options: { until?: number; by?: AttentionTriage["putOffBy"] } = {},
): AttentionTriage | null {
  return updateTriage(
    session,
    ref,
    deps,
    now,
    ({ laterUntil, laterUntilBefore: _before, putOffBy: _by, ...previous }) => ({
      ...previous,
      notNowAt: now,
      notNowCount: (previous.notNowCount ?? 0) + 1,
      ...(previous.notNowAt !== undefined ? { notNowBeforeAt: previous.notNowAt } : {}),
      // Undo restores the Later this one replaced, with its time.
      ...(laterUntil !== undefined ? { laterUntilBefore: laterUntil } : {}),
      ...(options.until !== undefined ? { laterUntil: options.until } : {}),
      ...(options.by ? { putOffBy: options.by } : {}),
    }),
  );
}

/** Undo of the last Not now ("Moved to Later · Undo"): the item goes back where it was. */
export function undoPutOff(session: SessionLike, ref: string, deps: TriageDeps, now = Date.now()) {
  return updateTriage(
    session,
    ref,
    deps,
    now,
    ({ notNowAt: _at, notNowBeforeAt, notNowCount, laterUntil: _until, laterUntilBefore, putOffBy: _by, ...rest }) => ({
      ...rest,
      ...(notNowBeforeAt !== undefined ? { notNowAt: notNowBeforeAt } : {}),
      ...(notNowBeforeAt !== undefined && laterUntilBefore !== undefined ? { laterUntil: laterUntilBefore } : {}),
      ...(notNowCount && notNowCount > 1 ? { notNowCount: notNowCount - 1 } : {}),
    }),
  );
}

/** Bring back: out of Later, back to its place in the list. */
export function bringAttentionItemToTop(session: SessionLike, ref: string, deps: TriageDeps, now = Date.now()) {
  return updateTriage(session, ref, deps, now, ({ laterUntil: _until, ...previous }) => ({
    ...previous,
    bringAt: now,
  }));
}

/**
 * Items whose timed Later came due go back to their place in the list (brought back, as Bring back
 * does), and items whose label's `from` is close (a step only possible from then) come up from
 * Everything else; either way the phone is told, as for a snoozed question. Runs in the bridge's 30 s sweep; items
 * that came due while the server was down wake on its first sweep.
 */
export function wakeDueLaterItems(
  sessions: Iterable<SessionLike>,
  now: number,
  deps: TriageDeps & {
    getLauncherSessionInfo?: (sessionId: string) => { archived?: boolean } | null | undefined;
    scheduleNotification?: (
      sessionId: string,
      category: "question" | "completed",
      detail: string,
      options?: PhoneAlertOptions,
    ) => void;
  },
): number {
  let woken = 0;
  for (const session of sessions) {
    const items: Record<string, StoredTriage> | undefined = session.state?.leaderTriage;
    if (!items || deps.getLauncherSessionInfo?.(session.id)?.archived) continue;
    const later = Object.keys(items).filter((key) => (items[key]!.laterUntil ?? Infinity) <= now);
    const coming = Object.keys(items).filter((key) => !later.includes(key) && fromComesUp(items[key]!, now));
    const due = [...later, ...coming];
    if (!due.length) continue;
    session.state.leaderTriage = {
      ...items,
      ...Object.fromEntries(later.map((key) => [key, { ...omitLaterUntil(items[key]!), bringAt: now }])),
      ...Object.fromEntries(coming.map((key) => [key, { ...items[key]!, fromWoken: items[key]!.label!.from }])),
    };
    deps.persistSession(session);
    // One alert per thread, for what still waits: its question first, else the thread itself.
    const alerted = new Set<string>();
    for (const key of [...due].sort((a, b) => Number(isQuestionTriageRef(b)) - Number(isQuestionTriageRef(a)))) {
      const question = isQuestionTriageRef(key)
        ? ((session.notifications ?? []) as SessionNotification[]).find((n) => n.id === key && !n.done)
        : undefined;
      if (isQuestionTriageRef(key) && !question) continue;
      const thread = question ? (yourTurnKey(ownerThread(question)) ?? "main") : key;
      if (alerted.has(thread) || (!question && !threadWaits(session, thread))) continue;
      alerted.add(thread);
      deps.scheduleNotification?.(
        session.id,
        question ? "question" : "completed",
        `Reminder: ${question?.summary || threadAddress(thread)}`,
        {
          // The user picked Later's time, so it rings then; a label's `from` is the assistant's reading.
          ...(later.includes(key) ? { alarm: true } : {}),
          skipReadCheck: true,
          threadKey: thread,
          ...(question ? { notificationId: question.id } : {}),
        },
      );
    }
    woken += due.length;
  }
  return woken;
}

/** Whether anything besides a question waits on the user in a thread: an unread result, a watched one, a Your turn. */
function threadWaits(session: SessionLike, thread: string): boolean {
  return waitingThreads(session).has(thread);
}

/** The threads with an unread result, a watched result or a Your turn. */
function waitingThreads(session: SessionLike): Set<string> {
  const results = openResults(session).map((result) => yourTurnKey(ownerThread(result)));
  const watched = Object.entries(session.state?.threadMonitoring?.threads ?? {})
    .filter(([, thread]) => (thread as { pending?: unknown } | undefined)?.pending)
    .map(([key]) => key);
  return new Set([
    ...results.filter((key): key is string => !!key),
    ...Object.keys(openYourTurnMarks(session)),
    ...watched,
  ]);
}

/**
 * The label's `from` has come within `FROM_LEAD_MS` and hasn't brought the item up yet. Not for a
 * label given once its time had already come, nor an item the user put off since it was labelled.
 */
function fromComesUp(item: StoredTriage, now: number): boolean {
  const from = item.label?.from;
  if (from === undefined || item.fromWoken === from || now < from - FROM_LEAD_MS) return false;
  if (item.label!.at >= from - FROM_LEAD_MS) return false;
  return (item.notNowAt ?? 0) <= item.label!.at;
}

function omitLaterUntil({ laterUntil: _until, ...rest }: StoredTriage): StoredTriage {
  return rest;
}

/** Looks counted from the item's label on: a new label starts the count again. */
function nextLooks(triage: StoredTriage | undefined, now: number): NonNullable<StoredTriage["looks"]> {
  const looks = triage?.looks;
  const labelAt = triage?.label?.at ?? 0;
  return looks && looks.since >= labelAt ? { ...looks, count: looks.count + 1 } : { count: 1, since: now };
}

/**
 * The user looked at these asks (a question's card, a Your turn chip) and left them unanswered. It
 * never moves them: their rows show Later in plain sight from then on. A look that began (`since`)
 * before the item was brought back doesn't count.
 */
export function markAttentionItemsSeen(
  session: SessionLike,
  refs: readonly string[],
  since: number,
  deps: TriageDeps,
  now = Date.now(),
): string[] {
  const seen: string[] = [];
  const items: Record<string, StoredTriage> = { ...session.state.leaderTriage };
  for (const ref of refs) {
    const key = triageKey(ref);
    if (!key || (isQuestionTriageRef(key) && !openQuestion(session, key))) continue;
    if ((items[key]?.bringAt ?? 0) > since) continue;
    items[key] = { ...items[key], seenAt: now, looks: nextLooks(items[key], now) };
    seen.push(ref);
  }
  if (seen.length) {
    session.state.leaderTriage = pruned(session, items, now);
    deps.persistSession(session);
  }
  return seen;
}

function updateTriage(
  session: SessionLike,
  ref: string,
  deps: TriageDeps,
  now: number,
  change: (previous: StoredTriage) => StoredTriage,
): AttentionTriage | null {
  const key = triageKey(ref);
  if (!key || (isQuestionTriageRef(key) && !openQuestion(session, key))) return null;
  const items: Record<string, StoredTriage> = { ...session.state.leaderTriage };
  const thread = isQuestionTriageRef(key) ? workThread(session, key) : "";
  for (const changed of thread && threadWaits(session, thread) ? [key, thread] : [key]) {
    items[changed] = change(items[changed] ?? {});
  }
  session.state.leaderTriage = pruned(session, items, now);
  deps.persistSession(session);
  return items[key]!;
}

/**
 * The items for the leader tab projection: open questions and recent threads, newest first, bounded,
 * with what the server knows of their work: `paused` for a question a quest on the board waits on,
 * `working` where agent work runs in the item's thread. What the board said when each was labelled
 * stays on the server.
 */
export function projectedAttentionTriage(session: SessionLike): Record<string, AttentionTriage> {
  const items: Record<string, StoredTriage> = { ...session.state?.leaderTriage };
  // A stated time's urgency counted in hours the user is around: only the server knows their habits.
  const availability = userAvailability();
  for (const [key, item] of Object.entries(items)) {
    if (!availability || item.label?.by === undefined) continue;
    items[key] = { ...item, urgentAt: urgentFrom(item.label, availability)! };
  }
  const wrote = recentlyWritten(session, Date.now());
  const work = (key: string, thread: string | null) => {
    const wroteAt = thread ? wrote.get(thread) : undefined;
    const nearAt = thread ? linkedWriteAt(session, thread, wrote) : undefined;
    if (wroteAt !== undefined || nearAt !== undefined) {
      items[key] = {
        ...items[key],
        ...(wroteAt !== undefined ? { wroteAt } : {}),
        ...(nearAt !== undefined ? { nearAt } : {}),
      };
    }
    const paused = isQuestionTriageRef(key) && boardFacts(session, key).startsWith("pauses ");
    const working = !!thread && threadWorking(session, thread);
    if (paused || working) {
      items[key] = { ...items[key], ...(paused ? { paused: true } : {}), ...(working ? { working: true } : {}) };
    }
  };
  for (const question of openQuestions(session)) work(question.id, workThread(session, question.id));
  for (const result of openResults(session)) {
    const key = yourTurnKey(ownerThread(result));
    if (key) work(key, key);
  }
  for (const key of Object.keys(openYourTurnMarks(session))) work(key, key);
  // What waits comes first: past the cap, its rows would lose their next step to threads dealt with since.
  const waiting = waitingTriageRefs(session);
  return Object.fromEntries(
    Object.entries(items)
      .filter(([key]) => !isQuestionTriageRef(key) || openQuestion(session, key))
      .sort(
        ([leftKey, left], [rightKey, right]) =>
          Number(waiting.has(rightKey)) - Number(waiting.has(leftKey)) || touchedAt(right) - touchedAt(left),
      )
      .slice(0, ATTENTION_TRIAGE_MAX_ITEMS)
      .map(([key, { board: _board, fromWoken: _woken, duringWork: _work, ...triage }]) => [key, triage]),
  );
}

/** When the user last wrote in each thread, for the threads they wrote in within `FLOW_MS`. */
function recentlyWritten(session: SessionLike, now: number): Map<string, number> {
  const wrote = new Map<string, number>();
  const history: BrowserIncomingMessage[] = session.messageHistory ?? [];
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const entry = history[index]!;
    if (entry.type !== "user_message") continue;
    if ((entry.timestamp ?? now) < now - FLOW_MS) break;
    if (!isActualHumanUserMessage(entry) || !isRootAgentHistoryMessage(entry)) continue;
    const thread = yourTurnKey(leaderMessageThreadKey(entry));
    if (thread && !wrote.has(thread)) wrote.set(thread, entry.timestamp ?? now);
  }
  return wrote;
}

/** When the user last wrote in a thread `thread` is linked to: its quest was filed there, or that one's quest here. */
function linkedWriteAt(session: SessionLike, thread: string, wrote: ReadonlyMap<string, number>): number | undefined {
  const filedIn = (quest: string) => {
    const source = questSources.get(quest);
    return source?.sessionId === session.id ? yourTurnKey(source!.threadKey) : null;
  };
  const times = [...wrote].filter(
    ([other]) =>
      other !== thread &&
      other !== "main" &&
      thread !== "main" &&
      (filedIn(thread) === other || filedIn(other) === thread),
  );
  return times.length ? Math.max(...times.map(([, at]) => at)) : undefined;
}

/** The refs whose item waits on the user now: open questions, and threads with a result, a mark or a watched result. */
export function waitingTriageRefs(session: SessionLike): Set<string> {
  const waiting = waitingThreads(session);
  const threads = Object.keys(session.state?.leaderTriage ?? {}).filter(
    (key) => !isQuestionTriageRef(key) && waiting.has(key),
  );
  return new Set([...openQuestions(session).map((question) => question.id), ...threads]);
}

/** The thread an item's work runs in: a question's own thread, or the thread itself. */
function workThread(session: SessionLike, key: string): string {
  if (!isQuestionTriageRef(key)) return key;
  const question = openQuestions(session).find((candidate) => candidate.id === key);
  return (question && yourTurnKey(ownerThread(question))) ?? "";
}

/**
 * Whether agent work runs in a thread: its leader marked it Thread Waiting, and its quest (if on the
 * board) isn't only wrapping up.
 */
function threadWorking(session: SessionLike, key: string): boolean {
  return threadWork(session, key) !== null;
}

/**
 * What agent work runs in a thread, as the leader's Thread Waiting summary says; null when none runs.
 * The board alone doesn't say it: replaying the Your turn marks of Dec 18 to 21, quests sat in Work
 * for hours while their workers waited on the user's tests and decisions, and counting the board
 * would have held 70 of 85 marks, 52 of which the user took up meanwhile; the leader's status outside
 * Memory holds 15, most for minutes. A quest in its final Memory has delivered what the user is asked
 * to look at, whatever its leader's status says.
 */
export function threadWork(session: SessionLike, key: string): string | null {
  const status = session.state?.leaderThreadStatuses?.[key];
  if (status?.kind !== "waiting") return null;
  const row: BoardRow | undefined = session.board?.get?.(key);
  if (WRAPPING_UP.has((row?.status ?? "").trim().toUpperCase())) return null;
  return status.summary?.trim() || "work running";
}

/** Board phases that only wrap a quest up: what it delivered no longer changes. */
const WRAPPING_UP = new Set(["MEMORY", "BOOKKEEPING"]);

/** What the assistant should label besides its message's new questions and results. */
export interface AttentionLabelRequests {
  /** Open questions, threads with an unread result and marked threads, none of them judged since. */
  unlabeled: Array<{ ref: string; what: string }>;
  /**
   * Items to label again: put off twice since their label, past their stated time, a question whose
   * thread got a new result or a message of the user's since, or one whose board links changed.
   * `since` tells this occasion of a reason from an earlier one (a second result after the first).
   * `rides`: worth asking only along with other news, not a turn of its own.
   */
  again: Array<{
    ref: string;
    why: string;
    label?: AttentionLabel;
    since?: number;
    looks?: StoredTriage["looks"];
    rides?: boolean;
  }>;
}

/**
 * The leader's items waiting on the user that need a (new) label: open questions and threads not
 * labelled since their newest result, marked threads without a label, and labelled items the user
 * keeps putting off or whose time has passed. `exclude` leaves out refs the message lists anyway.
 */
export function attentionLabelRequests(
  session: SessionLike,
  exclude: ReadonlySet<string>,
  now = Date.now(),
): AttentionLabelRequests {
  const items: Record<string, StoredTriage> = session.state?.leaderTriage ?? {};
  const unlabeled: AttentionLabelRequests["unlabeled"] = [];
  const again: AttentionLabelRequests["again"] = [];
  const seen = new Set<string>();
  const consider = (key: string, ref: string, what: string, newestAt: number, news?: ThreadNews) => {
    if (seen.has(key) || exclude.has(ref)) return;
    seen.add(key);
    const triage = items[key];
    const label = triage?.label;
    if (!label || (label.through ?? label.at) < newestAt) return void unlabeled.push({ ref, what });
    const reason = againReason(session, key, triage, now, news);
    if (reason) again.push({ ref, ...reason, label });
  };
  const questions = openQuestions(session);
  const threadNews = questionThreadNews(session, questions, items);
  for (const notification of questions) {
    consider(
      notification.id,
      notification.id,
      `question in ${threadAddress(ownerThread(notification))}: ${notification.summary ?? ""}`,
      0,
      threadNews.get(yourTurnKey(ownerThread(notification)) ?? ""),
    );
  }
  for (const notification of openResults(session)) {
    const key = yourTurnKey(ownerThread(notification));
    if (!key || key === "main") continue;
    const newest = newestResultAt(session, key);
    consider(key, threadAddress(key), `unread result: ${notification.summary ?? ""}`, newest);
  }
  for (const [key, mark] of Object.entries(openYourTurnMarks(session))) {
    consider(key, threadAddress(key), `Your turn: ${mark.note}`, 0);
  }
  return { unlabeled, again };
}

/** A triage entry as the server keeps it: with what the board said of the item when it was labelled. */
/**
 * `fromWoken`: the label's `from` whose time already brought the item up (and told the phone).
 * `duringWork`: a thread's label given while agent work ran there (not `ready`).
 */
type StoredTriage = AttentionTriage & {
  board?: string;
  fromWoken?: number;
  duringWork?: boolean;
};

/** What arrived in a question's thread: its newest result, and the user's newest message there. */
interface ThreadNews {
  resultAt: number;
  userAt: number;
}

/**
 * Of the refs the assistant's message asked it to label, the ones it hasn't labelled since `since` that
 * still need one: answered, read or relabelled items drop out, and a newer result goes with the
 * next message instead.
 */
export function labelsLeft(session: SessionLike, refs: readonly string[], since: number): string[] {
  const requests = attentionLabelRequests(session, new Set());
  const needed = new Set([...requests.unlabeled, ...requests.again].map((item) => triageKey(item.ref)));
  const items: Record<string, StoredTriage> = session.state?.leaderTriage ?? {};
  return refs.filter((ref) => {
    const key = triageKey(ref);
    return !!key && needed.has(key) && (items[key]?.label?.at ?? 0) < since;
  });
}

/**
 * When the item a label judges arrived: a question when it was asked, a thread its newest unread
 * result (the decision, not a finished quest's notice after it), else its Your turn mark. Undefined
 * when neither is open.
 */
export function labelArrivedAt(session: SessionLike, ref: string): number | undefined {
  const key = triageKey(ref);
  if (!key) return undefined;
  if (isQuestionTriageRef(key)) return openQuestions(session).find((question) => question.id === key)?.timestamp;
  return newestResultAt(session, key) || openYourTurnMarks(session)[key]?.setAt || undefined;
}

function againReason(
  session: SessionLike,
  key: string,
  triage: StoredTriage,
  now: number,
  news: ThreadNews | undefined,
): { why: string; since?: number; looks?: StoredTriage["looks"]; rides?: boolean } | null {
  const label = triage.label!;
  if ((triage.notNowCount ?? 0) >= RELABEL_AFTER_NOT_NOW && (triage.notNowAt ?? 0) > label.at) {
    return { why: `the user put it off ${triage.notNowCount} times` };
  }
  // The count rides along apart from `why`, which tells this occasion from the next: a further look
  // updates the count without asking again.
  const looks = triage.looks;
  if (looks && looks.count >= RELABEL_AFTER_LOOKS && looks.since >= label.at) {
    return { why: "the user keeps looking at it without answering", since: looks.since, looks };
  }
  if (label.by !== undefined && label.by < now - PASSED_MS && label.at < label.by)
    return { why: "its time has passed" };
  // The work a not-yet waited on finished: the step is the user's now, and may have changed.
  if (label.waits === "not-yet" && !threadWorking(session, workThread(session, key))) {
    return { why: "the work it waited on finished" };
  }
  // A thread's step judged while its work ran comes up once the work settles: the work may have
  // changed it, done it or undone it.
  if (triage.duringWork && !threadWorking(session, key)) {
    return { why: "the work in its thread settled" };
  }
  // The mark outlived its result: what is left may be a reply, something optional, or nothing. The rows
  // already read right by rule (`stepKindOf`, the Optional lane), so it only refines them.
  if (triage.beforeRead && openYourTurnMarks(session)[key]) {
    const unread = openResults(session).some((result) => yourTurnKey(ownerThread(result)) === key);
    if (!unread) return { why: "the user has read its result", since: label.at, rides: true };
  }
  // An open question's step can change without the question changing: a new overview arrives, or
  // the user says something in its thread without answering it there.
  if (news && news.resultAt > label.at) return { why: "a new result arrived in its thread", since: news.resultAt };
  if (news && news.userAt > label.at) {
    return { why: "the user wrote in its thread without answering it", since: news.userAt };
  }
  // Labels kept before the board was recorded with them are not compared.
  const board = boardFacts(session, key);
  if (triage.board !== undefined && triage.board !== board) {
    return { why: "the board changed what it holds up", since: hashOf(board) };
  }
  return null;
}

/**
 * Per thread holding a labelled open question, what arrived there after the oldest of those labels:
 * the newest result (a finished quest's notice only when nothing else came) and the user's newest
 * message. Reads the history back only to that label.
 */
function questionThreadNews(
  session: SessionLike,
  questions: readonly SessionNotification[],
  items: Readonly<Record<string, StoredTriage>>,
): Map<string, ThreadNews> {
  const news = new Map<string, ThreadNews>();
  let oldest = Number.POSITIVE_INFINITY;
  for (const question of questions) {
    const labelAt = items[question.id]?.label?.at;
    const key = yourTurnKey(ownerThread(question));
    if (labelAt === undefined || !key) continue;
    oldest = Math.min(oldest, labelAt);
    news.set(key, { resultAt: newestResultAt(session, key, { read: true }), userAt: 0 });
  }
  if (!news.size) return news;
  const history: unknown[] = session.messageHistory ?? [];
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const message = history[index] as { timestamp?: unknown } | undefined;
    if (typeof message?.timestamp === "number" && message.timestamp < oldest) break;
    if (!message || !isRootAgentHistoryMessage(message as never) || !isActualHumanUserMessage(message as never))
      continue;
    const key = yourTurnKey(leaderMessageThreadKey(message as Parameters<typeof leaderMessageThreadKey>[0]));
    const thread = key ? news.get(key) : undefined;
    if (thread && typeof message.timestamp === "number") thread.userAt = Math.max(thread.userAt, message.timestamp);
  }
  return news;
}

/**
 * What the leader's board says an item holds up, to notice when that changes: for a question, the
 * quest it pauses or is open about; for a quest's thread, the quests its row waits for.
 */
export function boardFacts(session: SessionLike, key: string): string {
  const rows: BoardRow[] = session.board?.values ? [...(session.board.values() as Iterable<BoardRow>)] : [];
  if (isQuestionTriageRef(key)) {
    const blocking = rows.find((row) => row.waitForInput?.includes(key));
    if (blocking) return `pauses ${blocking.questId}`;
    const open = rows.find((row) => row.openQuestions?.includes(key));
    return open ? `open in ${open.questId}` : "";
  }
  const row = rows.find((candidate) => candidate.questId === key);
  return row?.waitFor?.length ? `waits for ${[...row.waitFor].sort().join(", ")}` : "";
}

/** A number for a text, to tell one board state from another in the once-a-day ask guard. */
function hashOf(text: string): number {
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) hash = (hash * 31 + text.charCodeAt(index)) | 0;
  return hash;
}

function openQuestions(session: SessionLike): SessionNotification[] {
  return ((session.notifications ?? []) as SessionNotification[]).filter(
    (notification) => notification.category === "needs-input" && !notification.done && !notification.muted,
  );
}

function openQuestion(session: SessionLike, id: string): boolean {
  return ((session.notifications ?? []) as SessionNotification[]).some(
    (notification) => notification.id === id && notification.category === "needs-input" && !notification.done,
  );
}

/** Unread results as the user's counts see them (old hidden ones left out). */
function openResults(session: SessionLike): SessionNotification[] {
  return getUserVisibleSessionNotifications(session).filter(
    (notification) => notification.category === "review" && !notification.done,
  );
}

/**
 * When the thread's newest unread result arrived (read ones too with `read`: a glance at a new
 * overview doesn't settle the question it bears on), for whether a label covers it. A finished
 * quest's notice counts only when nothing else is unread: it follows the answer that holds the
 * decision a minute or two later and changes nothing about it (`shared/attention-order.ts`).
 */
function newestResultAt(session: SessionLike, key: string, options: { read?: boolean } = {}): number {
  let newest = 0;
  let newestCompletion = 0;
  const results = options.read
    ? ((session.notifications ?? []) as SessionNotification[]).filter(
        (notification) => notification.category === "review",
      )
    : openResults(session);
  for (const notification of results) {
    if (yourTurnKey(ownerThread(notification)) !== key) continue;
    if (notification.unreadReason === "quest-complete")
      newestCompletion = Math.max(newestCompletion, notification.timestamp);
    else newest = Math.max(newest, notification.timestamp);
  }
  return newest || newestCompletion;
}

function ownerThread(notification: SessionNotification): string {
  return notification.threadKey?.trim() || notification.questId || "main";
}

function touchedAt(triage: AttentionTriage): number {
  return Math.max(
    triage.label?.at ?? 0,
    triage.notNowAt ?? 0,
    triage.seenAt ?? 0,
    triage.bringAt ?? 0,
    triage.laterUntil ?? 0,
  );
}

/** Drops answered questions and threads nothing touched for `KEPT_MS`. */
function pruned(
  session: SessionLike,
  items: Record<string, AttentionTriage>,
  now: number,
): Record<string, AttentionTriage> {
  return Object.fromEntries(
    Object.entries(items).filter(([key, triage]) =>
      isQuestionTriageRef(key) ? openQuestion(session, key) : now - touchedAt(triage) < KEPT_MS,
    ),
  );
}
