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
import { threadAddress } from "../../shared/topic-thread-key.js";
import type { SessionNotification } from "../session-types.js";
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
  const items: Record<string, AttentionTriage> = { ...session.state.leaderTriage };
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
    items[key] = { ...items[key], label };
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

/** The items for the leader tab projection: open questions and recent threads, newest first, bounded. */
export function projectedAttentionTriage(session: SessionLike): Record<string, AttentionTriage> {
  const items: Record<string, AttentionTriage> = session.state?.leaderTriage ?? {};
  return Object.fromEntries(
    Object.entries(items)
      .filter(([key]) => !isQuestionTriageRef(key) || openQuestion(session, key))
      .sort(([, left], [, right]) => touchedAt(right) - touchedAt(left))
      .slice(0, ATTENTION_TRIAGE_MAX_ITEMS),
  );
}

/** What a Scribe should label besides its message's new questions and results. */
export interface AttentionLabelRequests {
  /** Open questions, threads with an unread result and marked threads, none of them judged since. */
  unlabeled: Array<{ ref: string; what: string }>;
  /** Items to label again: put off twice since their label, or past their stated time. */
  again: Array<{ ref: string; why: string; label?: AttentionLabel }>;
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
  const items: Record<string, AttentionTriage> = session.state?.leaderTriage ?? {};
  const unlabeled: AttentionLabelRequests["unlabeled"] = [];
  const again: AttentionLabelRequests["again"] = [];
  const seen = new Set<string>();
  const consider = (key: string, ref: string, what: string, newestAt: number) => {
    if (seen.has(key) || exclude.has(ref)) return;
    seen.add(key);
    const triage = items[key];
    const label = triage?.label;
    if (!label || (label.through ?? label.at) < newestAt) return void unlabeled.push({ ref, what });
    const why = againReason(triage, now);
    if (why) again.push({ ref, why, label });
  };
  for (const notification of openQuestions(session)) {
    consider(
      notification.id,
      notification.id,
      `question in ${threadAddress(ownerThread(notification))}: ${notification.summary ?? ""}`,
      0,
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

function againReason(triage: AttentionTriage, now: number): string | null {
  const label = triage.label!;
  if ((triage.notNowCount ?? 0) >= RELABEL_AFTER_NOT_NOW && (triage.notNowAt ?? 0) > label.at) {
    return `the user put it off ${triage.notNowCount} times`;
  }
  if (label.by !== undefined && label.by < now - PASSED_MS && label.at < label.by) return "its time has passed";
  return null;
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

function newestResultAt(session: SessionLike, key: string): number {
  let newest = 0;
  for (const notification of openResults(session)) {
    if (yourMoveKey(ownerThread(notification)) === key) newest = Math.max(newest, notification.timestamp);
  }
  return newest;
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
