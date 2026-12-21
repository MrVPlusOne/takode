import { antigravityStalledRequestNotice, claudeRequestCutNotice } from "../../shared/claude-request-cut.js";
import type { BrowserOutgoingMessage } from "../session-types.js";
import { sessionTag } from "../session-tag.js";

/**
 * GitHub Copilot ends every streamed response about 631 s after the request,
 * whatever it is doing. Fable 5.2 at high effort sometimes thinks longer than
 * that on one request; Claude Code then sees ECONNRESET and retries the same
 * request from scratch, which gets cut the same way, again and again.
 *
 * When a request that had been streaming for 10 minutes fails without an HTTP
 * status, Takode lowers the session's effort one level, cancels Claude Code's
 * own retry (it would resend the old effort) and continues the turn with a
 * visible notice, so the next request thinks less and can finish. The
 * session's own effort comes back when the turn ends.
 *
 * Antigravity sessions get the same guard for their own way of failing: Copilot
 * sends a Gemini tool call only once it is fully written and drops an answer that
 * stays silent for about 5 minutes, so a tool call that writes a long file can
 * never arrive, and Antigravity retried it from scratch without end. Takode's
 * gateway reports the stall (`restartStalledAntigravityRequest`); the turn
 * continues at a lower effort with a notice that asks for long files in parts,
 * and a turn that stalls again after `MAX_STALL_RESTARTS` restarts is ended.
 */

/** Streamed this long before failing, a request was cut rather than lost to the network. */
export const CLAUDE_REQUEST_CUT_AFTER_MS = 600_000;

const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;
/** Effort a session runs at when it sets none: Claude Code's default for its effort-capable models. */
const DEFAULT_EFFORT = "high";
/** Stalled Antigravity requests a turn is continued after; one more ends the turn. */
export const MAX_STALL_RESTARTS = 3;

export interface ClaudeRequestCutSession {
  id: string;
  isGenerating: boolean;
  claudeSdkAdapter: { sendBrowserMessage(msg: BrowserOutgoingMessage): boolean } | null;
}

export interface ClaudeRequestCutDeps {
  /** Add the visible notice that continues the turn (an injected, system-sourced user message). */
  continueTurn: (session: ClaudeRequestCutSession, content: string) => void;
  /** The effort the session itself is set to (a live change, else its launch effort), or null for Claude's default. */
  sessionEffort: (session: ClaudeRequestCutSession) => string | null;
}

interface Runtime {
  /** When the session's current request began streaming; null once a response finished. */
  streamStartedAt: number | null;
  /** The interrupt that cancels the backend's own retry is on its way, with the notice that continues the turn. */
  awaitingAbort: { notice: string } | null;
  /** The effort level this turn runs at since a cut, so a later cut in the turn lowers it further. */
  loweredTo: string | null;
  /** Stalled Antigravity requests this turn was continued after. */
  stallRestarts: number;
}

const runtimes = new WeakMap<ClaudeRequestCutSession, Runtime>();

/**
 * Route one Claude SDK message through the request-cut policy. Returns true
 * when the message was consumed: the result of the interrupt that cancelled
 * Claude Code's retry, which must not end the turn.
 */
export function handleClaudeRequestCutMessage(
  session: ClaudeRequestCutSession,
  msg: any,
  deps: ClaudeRequestCutDeps,
): boolean {
  const runtime = getRuntime(session);
  if (msg.type === "stream_event" && !msg.parent_tool_use_id) {
    const eventType = msg.event?.type;
    if (eventType === "message_start") runtime.streamStartedAt = Date.now();
    // A finished response ends with message_delta (its stop reason). A cut one does not: Claude Code
    // 2.1.311 closes it with a synthesized message_stop and then reports the retry.
    if (eventType === "message_delta") runtime.streamStartedAt = null;
    return false;
  }

  if (msg.type === "system" && msg.subtype === "api_retry") {
    const startedAt = runtime.streamStartedAt;
    runtime.streamStartedAt = null;
    const cut =
      msg.error_status == null &&
      startedAt !== null &&
      Date.now() - startedAt >= CLAUDE_REQUEST_CUT_AFTER_MS &&
      session.isGenerating &&
      !runtime.awaitingAbort;
    if (cut) lowerEffortAndRestart(session, runtime, deps.sessionEffort(session));
    return false;
  }

  if (msg.type === "result" && runtime.awaitingAbort) {
    const { notice } = runtime.awaitingAbort;
    runtime.awaitingAbort = null;
    deps.continueTurn(session, notice);
    return true;
  }
  return false;
}

/**
 * An Antigravity session's model request stalled at `usedEffort` (null: Antigravity's own, high):
 * continue its turn at a lower effort with a notice, or end the turn once it has stalled too often.
 * Antigravity would otherwise retry the same request, which stalls the same way.
 */
export function restartStalledAntigravityRequest(session: ClaudeRequestCutSession, usedEffort: string | null): void {
  const runtime = getRuntime(session);
  const adapter = session.claudeSdkAdapter;
  if (!adapter || !session.isGenerating || runtime.awaitingAbort) return;
  if (runtime.stallRestarts >= MAX_STALL_RESTARTS) {
    console.warn(
      `[claude-request-cut] Model request for session ${sessionTag(session.id)} stalled again after ` +
        `${runtime.stallRestarts} restarts in this turn; ending the turn`,
    );
    adapter.sendBrowserMessage({ type: "interrupt", interruptSource: "system" });
    return;
  }
  runtime.stallRestarts++;
  const from = runtime.loweredTo ?? usedEffort ?? DEFAULT_EFFORT;
  const to = lowerEffort(from);
  console.warn(
    `[claude-request-cut] Model request for session ${sessionTag(session.id)} stalled; ` +
      `${to ? `lowering effort ${from} -> ${to}` : `effort stays ${from}`} and continuing the turn`,
  );
  if (to) runtime.loweredTo = to;
  runtime.awaitingAbort = { notice: antigravityStalledRequestNotice(from, to) };
  adapter.sendBrowserMessage({ type: "interrupt", interruptSource: "system" });
}

/** The effort a request cut lowered the session's current turn to, or null when none did. */
export function loweredEffortThisTurn(session: ClaudeRequestCutSession): string | null {
  return runtimes.get(session)?.loweredTo ?? null;
}

/** At the end of a turn, give the session its own effort back if a cut lowered it. */
export function restoreClaudeEffortAfterTurn(session: ClaudeRequestCutSession, sessionEffort: string | null): void {
  const runtime = runtimes.get(session);
  if (!runtime) return;
  runtime.stallRestarts = 0;
  runtime.awaitingAbort = null;
  if (!runtime.loweredTo) return;
  runtime.loweredTo = null;
  const own = sessionEffort ?? "";
  console.log(
    `[claude-request-cut] Restoring effort ${own || "(default)"} for session ${sessionTag(session.id)} after the turn`,
  );
  session.claudeSdkAdapter?.sendBrowserMessage({ type: "set_claude_reasoning_effort", effort: own });
}

function lowerEffortAndRestart(session: ClaudeRequestCutSession, runtime: Runtime, sessionEffort: string | null): void {
  const adapter = session.claudeSdkAdapter;
  const from = runtime.loweredTo ?? sessionEffort ?? DEFAULT_EFFORT;
  const to = lowerEffort(from);
  if (!adapter || !to) {
    console.warn(
      `[claude-request-cut] Request for session ${sessionTag(session.id)} was cut after 10 minutes; ` +
        `effort ${from} cannot go lower, so Claude Code retries it as it is`,
    );
    return;
  }
  console.warn(
    `[claude-request-cut] Request for session ${sessionTag(session.id)} was cut after 10 minutes; ` +
      `lowering effort ${from} -> ${to} for the rest of the turn and continuing`,
  );
  runtime.loweredTo = to;
  runtime.awaitingAbort = { notice: claudeRequestCutNotice(from, to) };
  // The effort change is applied before the interrupt, so the continuation's request uses it.
  adapter.sendBrowserMessage({ type: "set_claude_reasoning_effort", effort: to });
  adapter.sendBrowserMessage({ type: "interrupt", interruptSource: "system" });
}

function lowerEffort(effort: string): string | null {
  const index = EFFORT_LEVELS.indexOf(effort as (typeof EFFORT_LEVELS)[number]);
  return index > 0 ? EFFORT_LEVELS[index - 1] : null;
}

function getRuntime(session: ClaudeRequestCutSession): Runtime {
  let runtime = runtimes.get(session);
  if (!runtime) {
    runtime = { streamStartedAt: null, awaitingAbort: null, loweredTo: null, stallRestarts: 0 };
    runtimes.set(session, runtime);
  }
  return runtime;
}
