/** A handoff's result as the server reports it. */
export interface ThreadHandoffResult {
  ok?: boolean;
  sessionId?: string;
  questId: string;
  /** Set when the quest isn't on the board yet: the handoff happens when `takode board set` puts it there. */
  pending?: boolean;
  userMessageIds?: string[];
  handedOffUserMessageIds?: string[];
  alreadyHandedOffUserMessageIds?: string[];
  /** Requests the user wrote in the destination's own thread: nothing to move. */
  alreadyInThreadUserMessageIds?: string[];
  notificationIds?: string[];
  alreadyHandedOffNotificationIds?: string[];
  /** The side chat that became the quest's thread with this handoff. */
  chatBecameQuestThread?: string;
  error?: string;
  /** Why a handoff was refused, when the CLI words it differently: the request was already answered. */
  reason?: "answered";
}

/** One line saying what a handoff did, or what it will do once the quest is on the board. */
export function formatHandoffResult(result: ThreadHandoffResult): string {
  if (result.error) return `Not handed off to ${result.questId}: ${result.error}`;
  if (result.pending) {
    return `${(result.userMessageIds ?? []).join(", ")} will be handed off to ${result.questId} when \`takode board set\` puts it on your board.`;
  }
  const changed = formatIds(result.handedOffUserMessageIds ?? [], result.notificationIds ?? []);
  const unchanged = formatIds(
    result.alreadyHandedOffUserMessageIds ?? [],
    result.alreadyHandedOffNotificationIds ?? [],
  );
  const inThread = result.alreadyInThreadUserMessageIds ?? [];
  const already = inThread.length
    ? `${inThread.join(", ")} ${inThread.length === 1 ? "is" : "are"} already in ${result.questId}'s thread.`
    : "";
  const summary = changed
    ? `Handed off to ${result.questId}: ${changed}.${already ? ` ${already}` : ""}`
    : already || `No changes for ${result.questId}.`;
  const chat = result.chatBecameQuestThread
    ? ` The side chat ${result.chatBecameQuestThread} is now ${result.questId}'s thread: answer in ${result.questId}.`
    : "";
  return `${summary}${unchanged ? ` Already handed off: ${unchanged}.` : ""}${chat}`;
}

function formatIds(userMessageIds: string[], notificationIds: string[]): string {
  return [userMessageIds.join(", "), notificationIds.length > 0 ? `notifications ${notificationIds.join(", ")}` : ""]
    .filter(Boolean)
    .join("; ");
}
