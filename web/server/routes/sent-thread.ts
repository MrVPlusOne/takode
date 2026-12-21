/**
 * Which of a recipient's threads a message sent with `takode send` goes to.
 */
import * as questStore from "../quest-store.js";
import { threadAddress } from "../../shared/topic-thread-key.js";
import { threadRouteForTarget, type ThreadRouteMetadata } from "../thread-routing-metadata.js";
import { threadConversationKey } from "../topic-views.js";

/** The thread a sender named: `threadKey`, or the older `thread_key` or `questId`; empty when none. */
export function sentThreadKey(body: Record<string, unknown>): string {
  for (const value of [body.threadKey, body.thread_key, body.questId])
    if (typeof value === "string") return value.trim();
  return "";
}

/**
 * Resolve a thread the sender named with `takode send --thread`. A quest that doesn't
 * exist falls back to Main. A thread that became part of another conversation (handed off
 * to a quest, or joined onto an earlier thread) no longer opens on its own, so the message
 * goes to that conversation, where the user reads it. The recipient need not have the thread
 * yet (a handoff starts it), but a quest missing from a leader recipient's board is flagged
 * so a sender who named its own quest instead of the recipient's notices.
 */
export async function resolveSentThread(
  named: ThreadRouteMetadata,
  leaderRecipient: { board: Map<string, unknown>; completedBoard: Map<string, unknown> } | undefined,
): Promise<{
  route: ThreadRouteMetadata;
  report: {
    threadKey: string;
    questNotFound?: string;
    notOnRecipientBoard?: true;
    movedFrom?: string;
  };
}> {
  const conversation = threadConversationKey(named.threadKey);
  const movedFrom = conversation === named.threadKey ? undefined : threadAddress(named.threadKey);
  const route = movedFrom ? threadRouteForTarget(conversation) : named;
  const moved = movedFrom ? { movedFrom } : {};
  const questId = route.questId;
  if (!questId) return { route, report: { threadKey: threadAddress(route.threadKey), ...moved } };
  if (!(await questStore.getQuest(questId))) {
    return {
      route: { threadKey: "main" },
      report: { threadKey: "main", questNotFound: questId },
    };
  }
  const onBoard = !leaderRecipient || leaderRecipient.board.has(questId) || leaderRecipient.completedBoard.has(questId);
  return {
    route,
    report: {
      threadKey: questId,
      ...(onBoard ? {} : { notOnRecipientBoard: true as const }),
      ...moved,
    },
  };
}
