/**
 * Which session is the assistant, and what happens when it ends a turn. The bridge reports every
 * session's turn ends here; only the assistant's reach the assistant service, which the server sets
 * up at startup.
 */
interface AssistantHooks {
  isAssistant: (sessionId: string) => boolean;
  /** The user's lasting instructions for the assistant, as saved now: every launch puts them in its brief. */
  userInstructions?: () => AssistantUserInstructions;
  /** `unfinished`: the turn was interrupted or failed rather than finished normally. */
  turnEnded: (sessionId: string, outcome: { unfinished: boolean }) => void;
}

/** The user's lasting instructions for the assistant: for all its work, and per leader for that leader's items. */
export interface AssistantUserInstructions {
  general?: string;
  leaders: Array<{ leaderNum: number; text: string }>;
}

/** What a turn end says about whether the turn finished, as `turn_end` event data carries it. */
export interface TurnEndOutcome {
  reason?: string;
  is_error?: boolean;
  duration_ms?: number;
  interrupted?: boolean;
  /** Who interrupted it: the user, a leader, or Takode ("system"). */
  interrupt_source?: string;
  /** "restart_prep": Restart Server (or a host update) interrupted the turn and continues it afterwards. */
  interrupt_origin?: string;
}

/** Turn-end reasons of a turn that stopped before it finished (a disconnect, a stuck turn, a failed start). */
const UNFINISHED_REASON = /disconnect|stuck|timeout|failure|error|interrupt|suppressed/;

let hooks: AssistantHooks = { isAssistant: () => false, turnEnded: () => {} };

/**
 * Turn ends not reported yet. A failed Claude turn ends with an ordinary result and its error
 * follows as a session error in the same handling, so each end waits a tick for it.
 */
const ending = new Map<string, { unfinished: boolean }>();

export function setAssistantHooks(next: AssistantHooks): void {
  hooks = next;
}

export function isAssistantSession(sessionId: string): boolean {
  return hooks.isAssistant(sessionId);
}

/** The user's instructions the assistant starts with; none before the assistant service is set up. */
export function assistantUserInstructions(): AssistantUserInstructions {
  return hooks.userInstructions?.() ?? { leaders: [] };
}

/**
 * Called for every session's turn end; only the assistant's reaches the assistant service. A turn a
 * restart interrupted is not a turn end yet: the restart continues it, so it is neither finished
 * nor failed.
 */
export function noteTurnEnded(sessionId: string, data: TurnEndOutcome = {}): void {
  if (!hooks.isAssistant(sessionId)) return;
  if (data.interrupt_origin === "restart_prep") return;
  const unfinished = !!data.interrupted || !!data.is_error || UNFINISHED_REASON.test(data.reason ?? "");
  const outcome = { unfinished };
  ending.set(sessionId, outcome);
  setTimeout(() => {
    if (ending.get(sessionId) === outcome) ending.delete(sessionId);
    hooks.turnEnded(sessionId, outcome);
  }, 0);
}

/** A session reported an error; right after the assistant's turn end, it means that turn failed. */
export function noteSessionError(sessionId: string): void {
  const outcome = ending.get(sessionId);
  if (outcome) outcome.unfinished = true;
}
