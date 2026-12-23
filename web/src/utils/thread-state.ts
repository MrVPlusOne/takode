import { useStore } from "../store.js";
import { isLeaderThreadRunning, resolveLeaderThreadTabsProjection } from "./leader-thread-tabs-resolver.js";
import { THREAD_NEED_LABELS, useThreadNeed, type ThreadNeed } from "./thread-need.js";
import { normalizeThreadKey } from "./thread-projection.js";

/** Where a leader's thread stands for the user: what it wants from them, else whether work goes on there. */
export type ThreadState = ThreadNeed | "in-progress" | "done" | "idle";

/** In the words the Threads list and the status row use. */
export const THREAD_STATE_LABELS: Record<ThreadState, string> = {
  ...THREAD_NEED_LABELS,
  "in-progress": "In progress",
  done: "Done",
  idle: "Idle",
};

/** The thread's state now, kept current; null until the leader's threads are known. */
export function useThreadState(leaderId: string, threadKey: string): ThreadState | null {
  const key = normalizeThreadKey(threadKey);
  const need = useThreadNeed(leaderId, key);
  const running = useStore((state) => isLeaderThreadRunning(state, leaderId, key));
  const rest = useStore((state) => {
    const projection = resolveLeaderThreadTabsProjection(state, leaderId).value;
    if (!projection) return null;
    const completed = projection.tabs.find((tab) => normalizeThreadKey(tab.threadKey) === key)?.completed;
    return completed ? "done" : "idle";
  });
  return need ?? (running ? "in-progress" : rest);
}
