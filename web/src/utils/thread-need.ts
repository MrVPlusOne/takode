import { isYourTurnShown } from "../../shared/your-turn.js";
import { normalizeThreadKey } from "../../shared/leader-projection.js";
import { useStore } from "../store.js";
import type { AppState } from "../store-types.js";
import { yourTurnFace } from "./attention-state.js";
import { resolveLeaderThreadTabsProjection } from "./leader-thread-tabs-resolver.js";

/** What a leader's thread still wants from the user, the most pressing first. */
export type ThreadNeed = "question" | "your-turn" | "unread";

/** In the words the Threads list uses, for hover texts and labels. */
export const THREAD_NEED_LABELS: Record<ThreadNeed, string> = {
  question: "Question for you",
  "your-turn": "Your turn",
  unread: "Unread result",
};

/** What the thread still wants from the user now; null when nothing, also for what they put off. */
export function useThreadNeed(leaderId: string | null, threadKey: string): ThreadNeed | null {
  return useStore((state) => (leaderId ? threadNeed(state, leaderId, normalizeThreadKey(threadKey)) : null));
}

function threadNeed(state: AppState, leaderId: string, key: string): ThreadNeed | null {
  const projection = resolveLeaderThreadTabsProjection(state, leaderId).value;
  const attention = projection?.tabs.find((tab) => tab.threadKey === key)?.attention;
  if (attention?.needsInput) return "question";
  if (attention?.reviewUnread) return "unread";
  const mark = projection?.yourTurn?.[key];
  if (!mark || !isYourTurnShown(mark, Date.now()) || projection?.threadReminders?.[key]) return null;
  // Its step comes after work still running there, or is optional or put off: nothing to do now.
  if (projection?.threadStatuses[key]?.kind === "waiting") return null;
  if (state.assistantOrderEnabled && yourTurnFace(mark, projection?.triage?.[key]).quiet) return null;
  return "your-turn";
}
