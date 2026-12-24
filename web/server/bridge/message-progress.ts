/**
 * What a session's running turn is doing, shown under the newest message in view (`TurnLine`), for
 * leaders, workers and plain sessions on any backend. It is read off the turn: which messages it took
 * in, and what the agent ran since. A message the agent has said nothing about yet has its own step: a
 * leader works on several threads in one turn, so a message sent meanwhile is up next, and what the
 * leader does for a message can happen in another thread. That ends when the agent writes in the
 * message's thread.
 */
import type { ActiveTurnRoute, BrowserIncomingMessage } from "../session-types.js";
import type { MessageProgress, MessageStep, TurnProgress } from "../../shared/message-progress.js";
import { isSessionSentSourceId } from "../../shared/injected-event-message.js";
import { messageThreadKeys } from "../../shared/message-threads.js";
import { leaderResponseOwnerThreadKey } from "../../shared/leader-thread-response-routing.js";
import { isRootAgentHistoryMessage } from "../root-agent-feed-message.js";
import { messageStepOfTool } from "./message-step.js";

/** A turn started by the user's message starts with it; notices delivered along with it come just before. */
const STARTS_TURN_WITHIN_MS = 1500;

export interface TurnProgressSession {
  isGenerating: boolean;
  generationStartedAt: number | null;
  messageCountAtTurnStart: number;
  messageHistory: readonly BrowserIncomingMessage[];
  userMessageIdsThisTurn: readonly number[];
  queuedTurnUserMessageIds: ReadonlyArray<readonly number[]>;
  activeTurnRoute?: ActiveTurnRoute | null;
  state: {
    is_compacting?: boolean;
    isOrchestrator?: boolean;
    turn_progress?: TurnProgress | null;
  };
  /** The turn (by its start) in which the model has begun its answer. */
  modelAnsweringTurn?: number | null;
}

interface Waiting {
  messageId: string;
  /** Where it was written and the quest it was handed to: words in any of them are about it. */
  threads: ReadonlySet<string>;
  /** The turn is about this message: whatever the leader does serves it, also in a quest it files. */
  startedTurn: boolean;
  step: MessageStep;
}

/** Works out what the session is doing after `message` and publishes it when it changed. */
export function updateTurnProgress(
  session: TurnProgressSession,
  message: BrowserIncomingMessage | null,
  connected: boolean,
  publish: (progress: TurnProgress | null) => void,
): void {
  if (message && !canChangeProgress(session, message)) return;
  const progress = turnProgress(session, connected);
  if (JSON.stringify(progress) === JSON.stringify(session.state.turn_progress ?? null)) return;
  session.state.turn_progress = progress;
  publish(progress);
}

function canChangeProgress(session: TurnProgressSession, message: BrowserIncomingMessage): boolean {
  if (message.type === "stream_event") {
    if (!session.isGenerating || session.modelAnsweringTurn === session.generationStartedAt) return false;
    if (message.parent_tool_use_id) return false;
    session.modelAnsweringTurn = session.generationStartedAt;
    return true;
  }
  return (
    message.type === "assistant" ||
    message.type === "status_change" ||
    message.type === "backend_connected" ||
    message.type === "backend_disconnected"
  );
}

export function turnProgress(session: TurnProgressSession, connected = true): TurnProgress | null {
  if (!session.isGenerating) return null;
  const isLeader = !!session.state.isOrchestrator;
  const taken = new Set(
    [...session.userMessageIdsThisTurn, ...session.queuedTurnUserMessageIds.flat()].filter((index) =>
      isAsk(session.messageHistory[index], isLeader),
    ),
  );

  const waiting = new Map<string, Waiting>();
  // Only a leader's messages are routed; any other session is one thread.
  let route: string | null = isLeader ? null : "main";
  let now = firstStep(session, connected);
  for (
    let index = Math.min(session.messageCountAtTurnStart, ...taken);
    index < session.messageHistory.length;
    index++
  ) {
    const message = session.messageHistory[index];
    if (!message || !isRootAgentHistoryMessage(message)) continue;
    if (message.type === "user_message") {
      if (!taken.has(index) || !message.id) continue;
      const threadKey = (isLeader && leaderResponseOwnerThreadKey(message)) || "main";
      const startedTurn = message.timestamp <= (session.generationStartedAt ?? 0) + STARTS_TURN_WITHIN_MS;
      // One line per thread, under its newest message.
      waiting.set(threadKey, {
        messageId: message.id,
        threads: new Set([threadKey, ...(messageThreadKeys(message) ?? [])]),
        startedTurn,
        step: startedTurn ? firstStep(session, connected) : "queued",
      });
      continue;
    }
    // A message sent during an earlier turn is not what that turn was about.
    if (index < session.messageCountAtTurnStart) continue;
    if (message.type !== "assistant" || message.parent_tool_use_id) continue;
    const threads: readonly string[] = (isLeader && messageThreadKeys(message)) || (route ? [route] : []);
    route = threads[0] ?? route;
    if (message.message.content.some((block) => block.type === "text" && block.text.trim())) {
      for (const [thread, item] of waiting) if (isIn(item, threads)) waiting.delete(thread);
      now = "thinking";
    }
    for (const block of message.message.content) {
      if (block.type !== "tool_use") continue;
      const step = stepOf(block);
      now = step ?? now;
      noteTool(waiting, threads, step);
    }
  }

  const items = [...waiting.values()];
  if (session.state.is_compacting) {
    return { step: "condensing", messages: items.map(({ messageId }) => ({ messageId, step: "condensing" })) };
  }
  const behind = isLeader ? session.activeTurnRoute : null;
  const messages = items.map(
    ({ messageId, threads, step }): MessageProgress => ({
      messageId,
      step,
      ...(step === "queued" && behind && !threads.has(behind.threadKey) ? { behind } : {}),
    }),
  );
  return { step: now, messages };
}

/** A message someone wrote to the session, which shows as a bubble: the user's, or in a worker its leader's. */
function isAsk(message: BrowserIncomingMessage | undefined, isLeader: boolean): boolean {
  if (message?.type !== "user_message") return false;
  if (isLeader) return !!message.leaderUserMessageId;
  return !message.agentSource || isSessionSentSourceId(message.agentSource.sessionId);
}

/** The turn is read again after each message, and a worker's turn can run thousands of commands. */
const stepMemo = new WeakMap<object, MessageStep | null>();

function stepOf(block: { name: string; input: Record<string, unknown> }): MessageStep | null {
  let step = stepMemo.get(block);
  if (step === undefined) {
    step = messageStepOfTool(block.name, block.input);
    stepMemo.set(block, step);
  }
  return step;
}

function firstStep(session: TurnProgressSession, connected: boolean): MessageStep {
  if (!connected) return "starting";
  return session.modelAnsweringTurn === session.generationStartedAt ? "thinking" : "reading";
}

function noteTool(waiting: Map<string, Waiting>, threads: readonly string[], step: MessageStep | null): void {
  const forAnother = [...waiting.values()].some((item) => isIn(item, threads));
  for (const item of waiting.values()) {
    if (isIn(item, threads)) item.step = step ?? (item.step === "queued" ? "thinking" : item.step);
    else if (!item.startedTurn || forAnother) item.step = "queued";
    else item.step = step ?? item.step;
  }
}

function isIn(item: Waiting, threads: readonly string[]): boolean {
  return threads.some((thread) => item.threads.has(thread));
}
