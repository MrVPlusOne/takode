/**
 * Labels and Not now on what a leader's threads and questions hold for the user (see
 * `shared/attention-triage.ts`): the Scribe labels them (`takode scribe triage`), the user puts one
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
import type { BoardRow, SessionNotification } from "../session-types.js";
import { isActualHumanUserMessage } from "../user-message-classification.js";
import { getUserVisibleSessionNotifications } from "./session-notification-controller.js";
import { openYourMoveMarks, yourMoveKey } from "./your-move.js";

type SessionLike = any;

interface TriageDeps {
  /** Also republishes the session's projections, where browsers read the labels. */
  persistSession: (session: SessionLike) => void;
}

/** Thread entries nothing touched for this long are dropped. */
const KEPT_MS = 30 * 24 * 60 * 60 * 1000;
/** A stated time this far past asks the Scribe to label the item again. */
const PASSED_MS = 60 * 60 * 1000;
/** Put off this often since its label: the Scribe is asked to label it again. */
export const RELABEL_AFTER_NOT_NOW = 2;

/**
 * The key an item is kept under: a question's notification ID, else the conversation its thread
 * reads in (like Your move marks). Null for a ref that names neither.
 */
export function triageKey(ref: string): string | null {
  const trimmed = ref.trim().toLowerCase();
  if (isQuestionTriageRef(trimmed)) return trimmed;
  return yourMoveKey(trimmed);
}

/**
 * The Scribe's labels. A line whose item is gone (a question answered, an unknown ref) is skipped
 * with the reason, so a late label never lands on something that changed. `through` is when the
 * message the Scribe works from was sent: a thread result newer than that is not judged yet.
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
    const label: AttentionLabel = {
      effort: line.effort,
      waits: line.waits,
      step: line.step,
      at: now,
      ...(line.by !== undefined ? { by: line.by } : {}),
      ...(question ? {} : { through: Math.min(input.through, now) }),
    };
    items[key] = { ...items[key], label, board: boardFacts(session, key) };
    saved.push(line.ref);
  }
  if (saved.length) {
    session.state.leaderTriage = pruned(session, items, now);
    deps.persistSession(session);
  }
  return { saved, skipped };
}

/**
 * Not now: the item goes behind the rest of its lane until something new arrives in it. It stays
 * unread, unanswered and counted, and nothing alerts later. Returns the item's triage, or null for
 * a ref that names nothing.
 */
export function putOffAttentionItem(
  session: SessionLike,
  ref: string,
  deps: TriageDeps,
  now = Date.now(),
): AttentionTriage | null {
  const key = triageKey(ref);
  if (!key || (isQuestionTriageRef(key) && !openQuestion(session, key))) return null;
  const previous: AttentionTriage = session.state.leaderTriage?.[key] ?? {};
  const triage: AttentionTriage = { ...previous, notNowAt: now, notNowCount: (previous.notNowCount ?? 0) + 1 };
  session.state.leaderTriage = pruned(session, { ...session.state.leaderTriage, [key]: triage }, now);
  deps.persistSession(session);
  return triage;
}

/**
 * The items for the leader tab projection: open questions and recent threads, newest first, bounded.
 * What the board said when each was labelled stays on the server.
 */
export function projectedAttentionTriage(session: SessionLike): Record<string, AttentionTriage> {
  const items: Record<string, AttentionTriage & { board?: string }> = session.state?.leaderTriage ?? {};
  return Object.fromEntries(
    Object.entries(items)
      .filter(([key]) => !isQuestionTriageRef(key) || openQuestion(session, key))
      .sort(([, left], [, right]) => touchedAt(right) - touchedAt(left))
      .slice(0, ATTENTION_TRIAGE_MAX_ITEMS)
      .map(([key, { board: _board, ...triage }]) => [key, triage]),
  );
}

/** What a Scribe should label besides its message's new questions and results. */
export interface AttentionLabelRequests {
  /** Open questions, threads with an unread result and marked threads, none of them judged since. */
  unlabeled: Array<{ ref: string; what: string }>;
  /**
   * Items to label again: put off twice since their label, past their stated time, a question whose
   * thread got a new result or a message of the user's since, or one whose board links changed.
   * `since` tells this occasion of a reason from an earlier one (a second result after the first).
   */
  again: Array<{ ref: string; why: string; label?: AttentionLabel; since?: number }>;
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
      threadNews.get(yourMoveKey(ownerThread(notification)) ?? ""),
    );
  }
  for (const notification of openResults(session)) {
    const key = yourMoveKey(ownerThread(notification));
    if (!key || key === "main") continue;
    const newest = newestResultAt(session, key);
    consider(key, threadAddress(key), `unread result: ${notification.summary ?? ""}`, newest);
  }
  for (const [key, mark] of Object.entries(openYourMoveMarks(session))) {
    consider(key, threadAddress(key), `Your move: ${mark.note}`, 0);
  }
  return { unlabeled, again };
}

/** A triage entry as the server keeps it: with what the board said of the item when it was labelled. */
type StoredTriage = AttentionTriage & { board?: string };

/** What arrived in a question's thread: its newest result, and the user's newest message there. */
interface ThreadNews {
  resultAt: number;
  userAt: number;
}

/**
 * Of the refs a Scribe's message asked it to label, the ones it hasn't labelled since `since` that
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
 * result (the decision, not a finished quest's notice after it), else its Your move mark. Undefined
 * when neither is open.
 */
export function labelArrivedAt(session: SessionLike, ref: string): number | undefined {
  const key = triageKey(ref);
  if (!key) return undefined;
  if (isQuestionTriageRef(key)) return openQuestions(session).find((question) => question.id === key)?.timestamp;
  return newestResultAt(session, key) || openYourMoveMarks(session)[key]?.setAt || undefined;
}

function againReason(
  session: SessionLike,
  key: string,
  triage: StoredTriage,
  now: number,
  news: ThreadNews | undefined,
): { why: string; since?: number } | null {
  const label = triage.label!;
  if ((triage.notNowCount ?? 0) >= RELABEL_AFTER_NOT_NOW && (triage.notNowAt ?? 0) > label.at) {
    return { why: `the user put it off ${triage.notNowCount} times` };
  }
  if (label.by !== undefined && label.by < now - PASSED_MS && label.at < label.by)
    return { why: "its time has passed" };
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
    const key = yourMoveKey(ownerThread(question));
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
    const key = yourMoveKey(leaderMessageThreadKey(message as Parameters<typeof leaderMessageThreadKey>[0]));
    const thread = key ? news.get(key) : undefined;
    if (thread && typeof message.timestamp === "number") thread.userAt = Math.max(thread.userAt, message.timestamp);
  }
  return news;
}

/**
 * What the leader's board says an item holds up, to notice when that changes: for a question, the
 * quest it pauses or is open about; for a quest's thread, the quests its row waits for.
 */
function boardFacts(session: SessionLike, key: string): string {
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
    if (yourMoveKey(ownerThread(notification)) !== key) continue;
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
  return Math.max(triage.label?.at ?? 0, triage.notNowAt ?? 0);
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
