import type { BrowserIncomingMessage } from "./session-types.js";
import { formatAnnotatedMessage } from "../shared/conversation-annotations.js";

/** A long text's beginning and end with "…" between; a short one whole. */
export function headAndTail(text: string, head: number, tail: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= head + tail) return clean;
  const end = clean.slice(-tail);
  // Start the end at a word, unless it is one long word.
  const space = end.indexOf(" ");
  return `${clean.slice(0, head).trimEnd()} … ${space > 0 && space < 40 ? end.slice(space + 1) : end}`;
}

/** A history message's text: a user message with its comments, or an answer's text blocks. */
export function historyMessageText(message: BrowserIncomingMessage): string {
  if (message.type === "user_message") {
    return formatAnnotatedMessage(typeof message.content === "string" ? message.content : "", message.annotations);
  }
  if (message.type !== "assistant") return "";
  return (message.message?.content ?? []).map((block) => (block.type === "text" ? block.text : "")).join("\n");
}
