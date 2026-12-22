import { BATCH_MESSAGE_SOURCE } from "../shared/batches.js";
import type { BrowserIncomingMessage, ContentBlock } from "./session-types.js";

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
export function trimmedHistory(history: BrowserIncomingMessage[], summary: string): BrowserIncomingMessage[] {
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
    agentSource: { ...BATCH_MESSAGE_SOURCE },
  };
  return [brief, report, note].filter((message): message is BrowserIncomingMessage => !!message);
}
