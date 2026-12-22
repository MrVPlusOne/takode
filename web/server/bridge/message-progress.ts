/**
 * What a leader is doing about the user's messages it has not said anything about yet, shown under
 * each (`MessageProgressPill`). Finding things out, filing quests and starting workers can take a
 * minute, and the leader's own words come only after it. It is read off the running turn: which
 * messages the turn took in, and what the leader ran since. A message's line ends when the leader
 * writes in its thread, or with the turn.
 */
import type { ActiveTurnRoute, BrowserIncomingMessage } from "../session-types.js";
import type { MessageProgress, MessageStep } from "../../shared/message-progress.js";
import { messageThreadKeys } from "../../shared/message-threads.js";
import { leaderResponseOwnerThreadKey } from "../../shared/leader-thread-response-routing.js";
import { isRootAgentHistoryMessage } from "../root-agent-feed-message.js";
import { messageStepOfTool } from "./message-step.js";

/** A turn started by the user's message starts with it; notices delivered along with it come just before. */
const STARTS_TURN_WITHIN_MS = 1500;

export interface MessageProgressSession {
  isGenerating: boolean;
  generationStartedAt: number | null;
  messageCountAtTurnStart: number;
  messageHistory: readonly BrowserIncomingMessage[];
  userMessageIdsThisTurn: readonly number[];
  queuedTurnUserMessageIds: ReadonlyArray<readonly number[]>;
  activeTurnRoute?: ActiveTurnRoute | null;
  state: {
    is_compacting?: boolean;
    leader_message_progress?: MessageProgress[] | null;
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

/** Works out the session's progress lines after `message` and publishes them when they changed. */
export function updateMessageProgress(
  session: MessageProgressSession,
  message: BrowserIncomingMessage | null,
  connected: boolean,
  publish: (progress: MessageProgress[] | null) => void,
): void {
  if (message && !canChangeProgress(session, message)) return;
  const progress = messageProgress(session, connected);
  const next = progress.length > 0 ? progress : null;
  if (JSON.stringify(next) === JSON.stringify(session.state.leader_message_progress ?? null)) return;
  session.state.leader_message_progress = next;
  publish(next);
}

function canChangeProgress(session: MessageProgressSession, message: BrowserIncomingMessage): boolean {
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

export function messageProgress(session: MessageProgressSession, connected = true): MessageProgress[] {
  if (!session.isGenerating) return [];
  const taken = new Set(
    [...session.userMessageIdsThisTurn, ...session.queuedTurnUserMessageIds.flat()].filter((index) => {
      const message = session.messageHistory[index];
      return message?.type === "user_message" && !!message.leaderUserMessageId;
    }),
  );
  if (taken.size === 0) return [];

  const waiting = new Map<string, Waiting>();
  let route: string | null = null;
  for (let index = Math.min(...taken); index < session.messageHistory.length; index++) {
    const message = session.messageHistory[index];
    if (!message || !isRootAgentHistoryMessage(message)) continue;
    if (message.type === "user_message") {
      if (!taken.has(index) || !message.id) continue;
      const threadKey = leaderResponseOwnerThreadKey(message) ?? "main";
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
    const threads: readonly string[] = messageThreadKeys(message) ?? (route ? [route] : []);
    route = threads[0] ?? route;
    if (message.message.content.some((block) => block.type === "text" && block.text.trim())) {
      for (const [thread, item] of waiting) if (isIn(item, threads)) waiting.delete(thread);
    }
    for (const block of message.message.content) {
      if (block.type === "tool_use") noteTool(waiting, threads, messageStepOfTool(block.name, block.input));
    }
  }

  const items = [...waiting.values()];
  if (session.state.is_compacting) return items.map(({ messageId }) => ({ messageId, step: "condensing" }));
  const behind = session.activeTurnRoute ?? null;
  return items.map(({ messageId, threads, step }) => ({
    messageId,
    step,
    ...(step === "queued" && behind && !threads.has(behind.threadKey) ? { behind } : {}),
  }));
}

function firstStep(session: MessageProgressSession, connected: boolean): MessageStep {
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
