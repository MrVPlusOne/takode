/**
 * With Assistant Order on, a leader's new result sounds only once its Scribe has labelled it, and
 * not at all while it sits in FYI (Jiayi, Dec 21: FYI results are a weak unread; the sound should
 * come only when a thread becomes something to read). A result is FYI either at once, while its
 * thread still has work running and no label, or when the Scribe labels it `fyi` about half a
 * minute after it arrived; the sound waits for that label.
 *
 * A held thread is decided again whenever its leader session is saved (a label, a read, a change of
 * work all save it) and once HOLD_MAX_MS after it arrived:
 * - read meanwhile: nothing sounds;
 * - FYI by its label, or put off (Later): it stays quiet;
 * - FYI while unlabelled and its thread works: it keeps waiting, and sounds if it later leaves FYI;
 * - anywhere else: it sounds once it has a label, or at HOLD_MAX_MS without one (a busy Scribe can
 *   take minutes, and a result that needs reading should not wait that long).
 *
 * Holds live in memory: one held through a server restart never sounds, as alerts lost in a
 * reconnect gap don't.
 */
import { buildAttentionList } from "../attention-list.js";
import type { SessionNotification } from "../session-types.js";
import { setResultAlertHold } from "./session-notification-controller.js";
import { yourMoveKey } from "./your-move.js";

type SessionLike = any;

/** How long a result's sound waits for its label at most. */
export const HOLD_MAX_MS = 2 * 60_000;

interface Hold {
  session: SessionLike;
  /** The thread as the attention list names it (`AttentionListEntry.ref`). */
  ref: string;
  ring: () => void;
  /** HOLD_MAX_MS has passed: an unlabelled result outside FYI sounds now. */
  due: boolean;
  timer: ReturnType<typeof setTimeout>;
}

/** Per leader session ID, its held threads by ref. */
const holds = new Map<string, Map<string, Hold>>();
/** Leaders whose holds are decided again at the end of the current task. */
const queued = new Set<string>();
let assistantOrder: () => boolean = () => false;

/** Starts holding result sounds while `isOn` (the Assistant Order setting) holds. */
export function startResultAlertHold(isOn: () => boolean): void {
  assistantOrder = isOn;
  setResultAlertHold({ hold });
}

/** The leader's session was saved: its held threads are decided again, once per burst of saves. */
export function reconsiderHeldResults(leaderId: string): void {
  if (!holds.has(leaderId) || queued.has(leaderId)) return;
  queued.add(leaderId);
  queueMicrotask(() => {
    queued.delete(leaderId);
    for (const held of [...(holds.get(leaderId)?.values() ?? [])]) decide(held);
  });
}

/** Stops holding and drops every hold (for tests): nothing held sounds. */
export function stopResultAlertHold(): void {
  setResultAlertHold(null);
  assistantOrder = () => false;
  for (const leader of holds.values()) for (const held of leader.values()) clearTimeout(held.timer);
  holds.clear();
  queued.clear();
}

function hold(session: SessionLike, threadKey: string, ring: () => void): boolean {
  if (!assistantOrder()) return false;
  const ref = yourMoveKey(threadKey) ?? "main";
  const leader = holds.get(session.id) ?? new Map<string, Hold>();
  holds.set(session.id, leader);
  // A second result while the first waits: the same hold judges the thread as it is then.
  if (leader.has(ref)) return true;
  const held: Hold = { session, ref, ring, due: false, timer: setTimeout(() => decideWhenDue(held), HOLD_MAX_MS) };
  leader.set(ref, held);
  return true;
}

function decideWhenDue(held: Hold): void {
  held.due = true;
  decide(held);
}

function decide(held: Hold): void {
  const verdict = verdictFor(held);
  if (verdict === "wait") return;
  release(held);
  if (verdict === "ring") held.ring();
}

function verdictFor(held: Hold): "ring" | "quiet" | "wait" {
  // Turned off meanwhile: results sound as they do without the assistant order.
  if (!assistantOrder()) return "ring";
  const unsounded = ((held.session.notifications ?? []) as SessionNotification[]).some(
    (notification) =>
      notification.unsounded && !notification.done && yourMoveKey(notification.threadKey ?? "main") === held.ref,
  );
  // Read meanwhile (or sounded with a later result): nothing left to sound for.
  if (!unsounded) return "quiet";
  const entries = buildAttentionList([
    {
      sessionId: held.session.id,
      sessionNum: null,
      name: "",
      isLeader: true,
      herded: false,
      session: held.session,
      titleOf: () => "",
    },
  ]);
  const place = entries.find((entry) => entry.ref === held.ref && entry.kind !== "question" && entry.kind !== "urgent");
  // An open question there holds the thread's place, and already sounded for itself; the result
  // sounds as it did before the assistant order. Its tab closed: it is not in the list at all.
  if (!place) return "ring";
  if (place.lane === "later") return "quiet";
  if (place.lane === "fyi") return place.label ? "quiet" : "wait";
  return place.label || held.due ? "ring" : "wait";
}

function release(held: Hold): void {
  clearTimeout(held.timer);
  const leader = holds.get(held.session.id);
  leader?.delete(held.ref);
  if (leader?.size === 0) holds.delete(held.session.id);
}
