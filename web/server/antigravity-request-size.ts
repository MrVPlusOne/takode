/**
 * Keeps Antigravity sessions' model requests within Copilot's size limit
 * (`COPILOT_MAX_REQUEST_BYTES`) by having Antigravity compact its conversation in
 * time, and tells the session's adapter when Antigravity compacts.
 *
 * Antigravity sends its whole conversation with every request, and the gateway adds
 * back the images it read, so requests only grow until Antigravity compacts. Its own
 * compaction goes by tokens and comes far too late for images (a conversation of 1.4 MB
 * of text and 3.7 MB of renders was at 42% of its tokens). The gateway sees every
 * request and answer, so it measures them here, with every image the conversation
 * would carry (`attachReadImages`):
 *
 * - Before a turn's first message, the adapter asks whether the conversation's last
 *   request, plus its answer, plus the message would pass the limit
 *   (`overflowingRequestBytes`), and if so sends `/compact` first.
 * - Within a turn, Antigravity decides to compact before its next model call from the
 *   prompt tokens the gateway reports with each answer. When an answer that continues
 *   the turn (tool calls) would let the next request pass the limit, its reported
 *   prompt tokens are raised past Antigravity's compaction point
 *   (`COMPACTION_POINT_TOKENS`), so it compacts there and keeps working, as on any long
 *   task. The next request is predicted as the conversation's last request, plus the
 *   answer, plus the most a step of this session has added so far. The context meter
 *   shows the raised count until the compaction's next request reports the real one.
 *   When Antigravity goes on without compacting (a newer agy may compact elsewhere),
 *   the gateway is told (`onTriggerMissed`) and alerts the user.
 *
 * The gateway's fitting (`attachReadImages`, `withinRequestLimit`) is only the fallback
 * for a step that alone outgrows the limit, a model that cannot be made to compact
 * this way, or a first turn after a server restart: measurements live in memory.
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
/**
 * Prompt tokens to report so Antigravity compacts before its next call, by model. agy
 * 1.5.24 compacts Gemini 4 Neon and Carbon past 512K reported tokens; past 983,040
 * (Copilot's prompt limit) it first cuts the oldest messages, which dropped the
 * task's own request from the summary, so the value sits between. Its other Gemini
 * models compact only past 983,040, which always cuts, so they are not made to.
 */
const COMPACTION_POINT_TOKENS: Record<string, number> = {
  "gemini-4-neon": 600_000,
  "gemini-4-carbon": 600_000,
};

interface ConversationSize {
  /** The last request, with every image the conversation would carry. */
  requestBytes: number;
  /** What its answer adds to the next request; 0 until the answer has ended. */
  answerBytes: number;
  /** Requests since the conversation last compacted (or began). */
  requests: number;
}

interface SessionSizes {
  /** By conversation (its system prompt): the main one, and sub-agents' and titles' when theirs differ. */
  conversations: Map<string, ConversationSize>;
  /** The most one step (a request's tool results) has added to a conversation of this session. */
  largestStepBytes: number;
  /**
   * The conversation and request Antigravity was made to compact after (its message
   * count), until its next request shows whether it did (`TriggerMissed`).
   */
  awaitingCompaction?: { key: string; messages: number; model: string };
}

/** Antigravity sent its next request without compacting, although the gateway reported its compaction point. */
export interface TriggerMissed {
  model: string;
  reportedTokens: number;
}

/** What the session's adapter hears about Antigravity's compactions. */
export interface CompactionListener {
  /** Antigravity asked the model for its compaction summary. */
  started(): void;
  /** The summary arrived; the conversation continues from it. */
  finished(summary: string): void;
}

const sessions = new Map<string, SessionSizes>();
const listeners = new Map<string, CompactionListener>();

/**
 * Tell `listener` about the session's compactions (one listener per session, the
 * latest). Returns what stops it.
 */
export function listenForCompactions(sessionId: string, listener: CompactionListener): () => void {
  listeners.set(sessionId, listener);
  return () => {
    if (listeners.get(sessionId) === listener) listeners.delete(sessionId);
  };
}

/**
 * Watch a model request the gateway sends for a session, `bytes` large with every
 * image its conversation reads: the returned stream passes its streamed answer
 * through, measured, with the reported prompt tokens raised when Antigravity should
 * compact before its next call (see the module comment).
 */
export function watchModelRequest(
  sessionId: string,
  body: Record<string, any>,
  bytes: number,
  onTriggerMissed?: (missed: TriggerMissed) => void,
): TransformStream<Uint8Array, Uint8Array> {
  const session: SessionSizes = sessions.get(sessionId) ?? { conversations: new Map(), largestStepBytes: 0 };
  sessions.set(sessionId, session);
  const messages: any[] = Array.isArray(body.messages) ? body.messages : [];
  const key = createHash("sha256")
    .update(JSON.stringify(messages[0] ?? null))
    .digest("hex");
  const last = messages.at(-1);
  const awaited = session.awaitingCompaction;
  if (last?.role === "user" && typeof last.content === "string" && COMPACTION_PROMPT.test(last.content)) {
    session.awaitingCompaction = undefined;
    listeners.get(sessionId)?.started();
    return answerStream({
      onEnd: (answer) => {
        // The compacted conversation is measured afresh from its next request.
        session.conversations.clear();
        listeners.get(sessionId)?.finished(answer.text.trim());
      },
    });
  }

  // The conversation's next request: shorter once compacted (also when its summary request
  // was not recognized), the same again when its last request is retried, and longer when
  // Antigravity went on without compacting.
  if (awaited?.key === key && messages.length !== awaited.messages) {
    session.awaitingCompaction = undefined;
    if (messages.length > awaited.messages) {
      onTriggerMissed?.({ model: awaited.model, reportedTokens: COMPACTION_POINT_TOKENS[awaited.model] ?? 0 });
    }
  }
  const previous = session.conversations.get(key);
  if (previous) {
    const step = bytes - previous.requestBytes - previous.answerBytes;
    session.largestStepBytes = Math.max(session.largestStepBytes, step);
  }
  const size: ConversationSize = { requestBytes: bytes, answerBytes: 0, requests: (previous?.requests ?? 0) + 1 };
  session.conversations.set(key, size);
  const compactionPoint = COMPACTION_POINT_TOKENS[body.model];
  // Decided once per answer: Copilot can report usage in more than one event.
  let compact: boolean | undefined;
  const shouldCompact = (answer: StreamedAnswer): boolean => {
    if (!compactionPoint || answer.toolCallBytes === 0) return false;
    // Right after a compaction, compacting again could not make the next step fit.
    if (size.requests < 2) return false;
    const next = bytes + answerBytes(answer) + session.largestStepBytes;
    if (next <= COPILOT_MAX_REQUEST_BYTES) return false;
    console.log(
      `[antigravity-gateway] Session ${sessionId}'s next request may reach ${next} bytes; ` +
        `reporting ${compactionPoint} prompt tokens so Antigravity compacts first`,
    );
    session.awaitingCompaction = { key, messages: messages.length, model: body.model };
    return true;
  };
  return answerStream({
    promptTokens: (answer, reported) => {
      compact ??= shouldCompact(answer);
      return compact ? Math.max(reported, compactionPoint) : reported;
    },
    onEnd: (answer) => {
      size.answerBytes = answerBytes(answer);
    },
  });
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

/** For tests: forget every session and listener. */
export function resetRequestSizesForTest(): void {
  sessions.clear();
  listeners.clear();
}

/** The parts of a streamed answer that the next request repeats. */
interface StreamedAnswer {
  text: string;
  /** Bytes of the tool calls' names and arguments. */
  toolCallBytes: number;
}

/** What an answer adds to the next request of its conversation. */
function answerBytes(answer: StreamedAnswer): number {
  return Buffer.byteLength(JSON.stringify({ role: "assistant", content: answer.text })) + answer.toolCallBytes;
}

/**
 * A chat-completions event stream passed through line by line: the answer is collected
 * as it goes, `promptTokens` may change the usage it reports (the answer is complete
 * by then: usage comes last), and `onEnd` gets the answer once the stream ended.
 */
function answerStream(hooks: {
  promptTokens?: (answer: StreamedAnswer, reported: number) => number;
  onEnd: (answer: StreamedAnswer) => void;
}): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const answer: StreamedAnswer = { text: "", toolCallBytes: 0 };
  let buffered = "";
  const passLine = (line: string): string => {
    if (!line.startsWith("data:")) return line;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") return line;
    let event: any;
    try {
      event = JSON.parse(data);
    } catch {
      return line;
    }
    for (const choice of event?.choices ?? []) {
      if (typeof choice?.delta?.content === "string") answer.text += choice.delta.content;
      for (const call of choice?.delta?.tool_calls ?? []) {
        answer.toolCallBytes += Buffer.byteLength(JSON.stringify(call?.function ?? {}));
      }
    }
    const reported = event?.usage?.prompt_tokens;
    if (!hooks.promptTokens || typeof reported !== "number") return line;
    const tokens = hooks.promptTokens(answer, reported);
    if (tokens === reported) return line;
    event.usage.prompt_tokens = tokens;
    if (typeof event.usage.total_tokens === "number") event.usage.total_tokens += tokens - reported;
    return `data: ${JSON.stringify(event)}${line.endsWith("\r") ? "\r" : ""}`;
  };
  return new TransformStream({
    transform(chunk, controller) {
      buffered += decoder.decode(chunk, { stream: true });
      const end = buffered.lastIndexOf("\n");
      if (end < 0) return;
      const lines = buffered.slice(0, end).split("\n");
      buffered = buffered.slice(end + 1);
      controller.enqueue(encoder.encode(`${lines.map(passLine).join("\n")}\n`));
    },
    flush(controller) {
      buffered += decoder.decode();
      if (buffered) controller.enqueue(encoder.encode(passLine(buffered)));
      hooks.onEnd(answer);
    },
  });
}
