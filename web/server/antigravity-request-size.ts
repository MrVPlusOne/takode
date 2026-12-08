/**
 * How large an Antigravity session's next model request will be, so the session can
 * compact its conversation before a new message would take that request past Copilot's
 * size limit (`COPILOT_MAX_REQUEST_BYTES`).
 *
 * Antigravity sends its whole conversation with every request, and the gateway adds
 * back the images it read, so requests only grow until Antigravity compacts. Its own
 * compaction goes by tokens and comes far too late for images (a conversation of 1.4 MB
 * of text and 3.7 MB of renders was at 42% of its tokens). The gateway sees every
 * request, so it measures them here, with every image the conversation would carry
 * (`attachReadImages`), and the answer each one gets. The next request of a
 * conversation is its last one, plus that answer, plus the new message; when that
 * passes the limit, the adapter sends `/compact` first, which summarizes the
 * conversation while it still fits, and sends the message after it. Growth within a
 * turn (tool results, images read) cannot be compacted ahead of time; the gateway's
 * fitting (`attachReadImages`, `withinRequestLimit`) keeps those requests within the
 * limit until the next message compacts.
 *
 * Measurements live in memory: after a server restart a session's first turn is
 * measured before its size is known.
 */
import { createHash } from "node:crypto";
import { COPILOT_MAX_REQUEST_BYTES } from "./antigravity-copilot-gateway.js";

/**
 * What Antigravity adds to a request with a message, beyond the message's text: the
 * `<USER_REQUEST>` and `<ADDITIONAL_METADATA>` wrapping (about 160 bytes, measured with
 * agy 1.5.24 against Copilot) and, after a restart or a settings change, a system note
 * of up to about 500 bytes. Everything else in the prediction is measured exactly or
 * overestimated (each image by about 150 bytes), so this is the only margin.
 */
const MESSAGE_WRAPPING_BYTES = 1024;
/** The instruction agy 1.5.24 ends its compaction request with (it asks for a summary). */
const COMPACTION_PROMPT = /^You have been working on the task described above/;

interface ConversationSize {
  /** The last request, with every image the conversation would carry. */
  requestBytes: number;
  /** What its answer adds to the next request; 0 until the answer has ended. */
  answerBytes: number;
}

interface SessionSizes {
  /** By conversation (its system prompt): the main one, and sub-agents' and titles' when theirs differ. */
  conversations: Map<string, ConversationSize>;
  /** The summary of the session's last compaction, until the adapter takes it. */
  summary?: string;
}

const sessions = new Map<string, SessionSizes>();

/**
 * Note a model request the gateway sends for a session, `bytes` large with every image
 * its conversation reads. Returns what to call with its answer's text and tool calls
 * once that has ended.
 */
export function noteModelRequest(
  sessionId: string,
  body: Record<string, any>,
  bytes: number,
): (answer: StreamedAnswer) => void {
  const session: SessionSizes = sessions.get(sessionId) ?? { conversations: new Map() };
  sessions.set(sessionId, session);
  const messages: any[] = Array.isArray(body.messages) ? body.messages : [];
  const last = messages.at(-1);
  if (last?.role === "user" && typeof last.content === "string" && COMPACTION_PROMPT.test(last.content)) {
    return (answer) => {
      if (answer.text.trim()) session.summary = answer.text.trim();
    };
  }
  const key = createHash("sha256")
    .update(JSON.stringify(messages[0] ?? null))
    .digest("hex");
  const size: ConversationSize = { requestBytes: bytes, answerBytes: 0 };
  session.conversations.set(key, size);
  return (answer) => {
    size.answerBytes =
      Buffer.byteLength(JSON.stringify({ role: "assistant", content: answer.text })) + answer.toolCallBytes;
  };
}

/**
 * How large the session's next request would be with `message` added, when that is
 * more than Copilot takes; null when it fits or nothing was measured yet.
 */
export function overflowingRequestBytes(sessionId: string, message: string): number | null {
  const conversations = sessions.get(sessionId)?.conversations;
  if (!conversations?.size) return null;
  // The main conversation, which holds everything the session read, is the largest.
  const largest = Math.max(...[...conversations.values()].map((size) => size.requestBytes + size.answerBytes));
  const next = largest + Buffer.byteLength(JSON.stringify(message)) + MESSAGE_WRAPPING_BYTES;
  return next > COPILOT_MAX_REQUEST_BYTES ? next : null;
}

/** After a compaction: forget the sizes it made stale, and return its summary, if the gateway saw one. */
export function takeCompactionSummary(sessionId: string): string | undefined {
  const session = sessions.get(sessionId);
  if (!session) return undefined;
  sessions.delete(sessionId);
  return session.summary;
}

/** For tests: forget every session. */
export function resetRequestSizesForTest(): void {
  sessions.clear();
}

/** The parts of a streamed answer that the next request repeats. */
export interface StreamedAnswer {
  text: string;
  /** Bytes of the tool calls' names and arguments. */
  toolCallBytes: number;
}

/**
 * Collects a chat-completions event stream's answer from its raw bytes: the reply
 * text and the size of its tool calls. Feed it every chunk, then read `answer()`.
 */
export function streamedAnswerReader(): { push(chunk: Uint8Array): void; answer(): StreamedAnswer } {
  const decoder = new TextDecoder();
  let buffered = "";
  let text = "";
  let toolCallBytes = 0;
  const readLine = (line: string) => {
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") return;
    try {
      for (const choice of JSON.parse(data).choices ?? []) {
        if (typeof choice?.delta?.content === "string") text += choice.delta.content;
        for (const call of choice?.delta?.tool_calls ?? []) {
          toolCallBytes += Buffer.byteLength(JSON.stringify(call?.function ?? {}));
        }
      }
    } catch {
      // A comment or a broken event adds nothing the next request repeats.
    }
  };
  return {
    push(chunk) {
      buffered += decoder.decode(chunk, { stream: true });
      let newline = buffered.indexOf("\n");
      while (newline >= 0) {
        readLine(buffered.slice(0, newline));
        buffered = buffered.slice(newline + 1);
        newline = buffered.indexOf("\n");
      }
    },
    answer() {
      readLine(buffered);
      buffered = "";
      return { text, toolCallBytes };
    },
  };
}
