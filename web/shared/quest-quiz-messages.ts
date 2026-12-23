import type { BrowserIncomingMessage } from "../server/session-types.js";
import { parseQuestQuizDirectiveLine } from "./marker-lines.js";

const MARKDOWN_FENCE_RE = /^\s*(`{3,}|~{3,})/;

/** The quests whose quizzes a leader's message starts, outside code blocks; none for other messages. */
export function questQuizIdsOf(message: BrowserIncomingMessage): string[] {
  const text = questQuizMessageText(message);
  return text ? questQuizIds(text) : [];
}

function questQuizIds(text: string): string[] {
  const ids: string[] = [];
  let fence: { marker: string; length: number } | null = null;
  for (const line of text.split(/\r?\n/)) {
    const token = line.match(MARKDOWN_FENCE_RE)?.[1];
    if (fence) {
      if (token && token[0] === fence.marker && token.length >= fence.length) fence = null;
      continue;
    }
    if (token) {
      fence = { marker: token[0]!, length: token.length };
      continue;
    }
    const questId = parseQuestQuizDirectiveLine(line);
    if (questId) ids.push(questId);
  }
  return ids;
}

function questQuizMessageText(message: BrowserIncomingMessage): string | null {
  if (message.type === "leader_user_message") return message.content;
  if (message.type !== "assistant" || message.parent_tool_use_id !== null) return null;
  return message.message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
}
