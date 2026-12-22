import { BATCH_MESSAGE_SOURCE } from "../shared/batches.js";
import type { BrowserIncomingMessage, ContentBlock } from "./session-types.js";

/**
 * Whether a message to the session still has to reach its backend. Input Codex refused stays in its
 * list to be shown and retried by hand, but nothing will deliver it.
 */
export function hasUndeliveredInput(session: {
  pendingMessages: readonly unknown[];
  pendingCodexInputs: readonly { deliveryState?: string }[];
}): boolean {
  return (
    session.pendingMessages.length > 0 || session.pendingCodexInputs.some((input) => input.deliveryState !== "failed")
  );
}

/**
 * When someone last wrote to the session: the user, or another session (`isSession`), such as its
 * leader. Messages of Takode's own (timers, reminders, councils) do not count.
 */
export function lastWrittenToAt(
  history: readonly BrowserIncomingMessage[],
  isSession: (sessionId: string) => boolean,
): number {
  const written = history.findLast(
    (message) => message.type === "user_message" && (!message.agentSource || isSession(message.agentSource.sessionId)),
  );
  return (written?.type === "user_message" && written.timestamp) || 0;
}

/**
 * The session's last top-level answer when it came after its latest message,
 * else null: that message still waits for a reply.
 */
export function lastReply(history: readonly BrowserIncomingMessage[]): string | null {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const message = history[index]!;
    if (message.type === "user_message") return null;
    if (message.type !== "assistant" || message.parent_tool_use_id) continue;
    const text = assistantText(message.message?.content ?? []);
    if (text) return text;
  }
  return null;
}

function assistantText(content: readonly ContentBlock[]): string {
  return content
    .filter((block): block is Extract<ContentBlock, { type: "text" }> => block.type === "text")
    .map((block) => block.text)
    .join("\n\n")
    .trim();
}

/**
 * What an archived item keeps of its conversation: its brief (its first
 * message), its final report and a note saying where the rest is.
 */
export function trimmedHistory(
  history: BrowserIncomingMessage[],
  summary: string,
  source: { sessionId: string; sessionLabel?: string } = BATCH_MESSAGE_SOURCE,
): BrowserIncomingMessage[] {
  const brief = history.find((message) => message.type === "user_message");
  let report: BrowserIncomingMessage | undefined;
  for (let index = history.length - 1; index >= 0 && !report; index -= 1) {
    const message = history[index]!;
    if (message.type === "assistant" && !message.parent_tool_use_id && assistantText(message.message?.content ?? []))
      report = message;
  }
  const now = Date.now();
  const note: BrowserIncomingMessage = {
    type: "user_message",
    content: summary,
    timestamp: now,
    id: `batch-archived-${now}`,
    agentSource: { ...source },
  };
  return [brief, report, note].filter((message): message is BrowserIncomingMessage => !!message);
}
