import { claudeSafeguardNotice, claudeSafeguardStoppedText } from "../../shared/claude-safeguard-fallback.js";
import { catalogClaudeModelId, claudeModelName, getClaudeModelCatalog } from "../claude-model-catalog.js";
import type { SessionState } from "../session-types.js";
import { sessionTag } from "../session-tag.js";

/**
 * Anthropic's safety classifiers check the whole conversation of every request, and newer models
 * refuse more: Claude Opus 5.6 stops pretraining research that Opus 5.5 answers. A stopped request
 * stays the open question of the conversation, so every later turn was stopped too, whatever it was
 * about, and the session was stuck until someone changed its model. (Relaunching, rewording and a
 * compaction in the middle of the topic don't help.)
 *
 * Anthropic's advice is to retry such a request on a model it permits as a fallback, and its own
 * apps do so. Claude Code does it itself only when it knows the model (2.1.356 knows Opus 5.6,
 * 2.1.311 does not). Takode handles both: it notes a switch Claude Code made, and otherwise switches
 * the session and continues the same turn with a visible notice.
 *
 * The session then returns to its own model by itself. In tests on a real 720K-token conversation,
 * Opus 5.6 stopped 8 of 15 ordinary turns right after the fallback had answered, and none of 27 once
 * two more turns had passed. A one-word probe passed even while real turns were stopped, so the next
 * real turns are the test: if one is stopped again, the turn continues on the fallback and the next
 * return waits twice as long.
 */

/** Turns on the fallback, counting the one it took over, before the session first returns to its own model. */
export const SAFEGUARD_RETURN_TURNS = 3;

/** Anthropic's permitted fallback models by refusing model, nearest first (platform.claude.com, "Fallback models"). */
const PERMITTED_FALLBACKS: Record<string, readonly string[]> = {
  "claude-fable-5-2": ["claude-fable-5-1", "claude-opus-5", "claude-opus-4-8"],
  "claude-fable-5-1": ["claude-opus-5", "claude-opus-4-8"],
  "claude-opus-5-6": ["claude-opus-5-5", "claude-opus-5", "claude-opus-4-8"],
  "claude-opus-5-5": ["claude-opus-5", "claude-opus-4-8"],
  "claude-opus-5": ["claude-opus-4-8"],
  "claude-sonnet-5-6": ["claude-sonnet-5-5", "claude-sonnet-5"],
  "claude-sonnet-5-5": ["claude-sonnet-5"],
};
/** Refusals Anthropic recommends retrying on a fallback. Others (`general_harms`, `reasoning_extraction`) stay refused. */
const RETRIED_CATEGORIES = new Set<string | null>(["frontier_llm", "bio", "cyber", "cryptanalysis", null]);

export interface ClaudeSafeguardSession {
  id: string;
  isGenerating: boolean;
  state: Pick<SessionState, "model" | "claude_safeguard_fallback">;
}

export interface ClaudeSafeguardDeps {
  /** Switch the running process to a model; `handleClaudeSafeguardModelSwitch` hears whether it did. */
  setModel: (session: any, model: string) => void;
  /** Take over a switch Claude Code made itself: the session's shown and launch model. */
  modelSwitched: (session: any, model: string) => void;
  /** Add the notice to the turn's thread; `deliver` also sends it to the model, which continues the turn. */
  notice: (session: any, content: string, options: { deliver: boolean }) => void;
}

/** The refusal Claude Code reported in the session's current turn; its result follows. */
const refusals = new WeakMap<ClaudeSafeguardSession, { model: string; category: string | null }>();
/** A stopped turn waiting for the switch to `model`: the notice that continues it, and its result in case it can't. */
const switching = new WeakMap<ClaudeSafeguardSession, { model: string; notice: string; result: any }>();

/**
 * Route one Claude SDK message through the safeguard policy. Returns true when the message was
 * consumed: the error of a turn that goes on with another model.
 */
export function handleClaudeSafeguardMessage(
  session: ClaudeSafeguardSession,
  msg: any,
  deps: ClaudeSafeguardDeps,
): boolean {
  if (msg.type === "system" && msg.subtype === "model_refusal_fallback") {
    // A sub-agent's request that fell back leaves the session's own model alone.
    if (msg.scope === "local") return true;
    const from = msg.original_model;
    const to = catalogClaudeModelId(msg.fallback_model);
    deps.modelSwitched(session, to);
    deps.notice(session, recordFallback(session, from, to, msg.api_refusal_category ?? null, true), { deliver: false });
    return true;
  }

  if (msg.type === "system" && msg.subtype === "model_refusal_no_fallback") {
    refusals.set(session, { model: msg.original_model, category: msg.api_refusal_category ?? null });
    return true;
  }

  const refusal = refusals.get(session);
  // The result that follows says the same, so the turn shows it once or not at all.
  if (msg.type === "assistant" && refusal && msg.message?.stop_reason === "refusal") return true;

  if (msg.type !== "result") return false;
  const data = msg.data ?? msg;
  refusals.delete(session);
  if (!refusal || data.stop_reason !== "refusal") {
    if (!data.is_error) countTurn(session, deps);
    return false;
  }
  data.result = claudeSafeguardStoppedText(nameOf(refusal.model), refusal.category);
  const fallback = safeguardFallbackModel(refusal.model, refusal.category);
  if (!fallback || !session.isGenerating) return false;
  console.warn(
    `[claude-safeguard] ${refusal.model} refused a request of session ${sessionTag(session.id)} ` +
      `(${refusal.category ?? "no category"}); continuing the turn on ${fallback}`,
  );
  const notice = recordFallback(session, refusal.model, fallback, refusal.category, false);
  switching.set(session, { model: fallback, notice, result: msg });
  deps.setModel(session, fallback);
  return true;
}

/**
 * Continue a stopped turn once Claude Code runs the fallback. Returns the turn's result when Claude
 * Code can't switch, which then ends the turn.
 */
export function handleClaudeSafeguardModelSwitch(
  session: ClaudeSafeguardSession,
  outcome: { model: string; accepted: boolean },
  deps: Pick<ClaudeSafeguardDeps, "notice">,
): unknown | null {
  const stopped = switching.get(session);
  if (!stopped || outcome.model !== stopped.model) return null;
  switching.delete(session);
  if (!outcome.accepted) return stopped.result;
  deps.notice(session, stopped.notice, { deliver: true });
  return null;
}

/** The turn ended (interrupted, or its process went away): a stopped turn no longer continues. */
export function dropStoppedClaudeTurn(session: ClaudeSafeguardSession): void {
  refusals.delete(session);
  switching.delete(session);
}

/** The model Takode may continue a refused request on, in the spelling the catalog lists, or null when there is none. */
export function safeguardFallbackModel(model: string, category: string | null): string | null {
  if (!RETRIED_CATEGORIES.has(category)) return null;
  const permitted = (PERMITTED_FALLBACKS[canonicalModelId(model)] ?? []).map(catalogClaudeModelId);
  const catalog = getClaudeModelCatalog();
  return permitted.find((id) => !catalog || catalog.some((entry) => entry.value === id)) ?? null;
}

/** Keep the session's own model and when to return to it; returns the notice of the switch. */
function recordFallback(
  session: ClaudeSafeguardSession,
  from: string,
  to: string,
  category: string | null,
  continued: boolean,
): string {
  const before = session.state.claude_safeguard_fallback;
  const chosenModel = before?.chosenModel ?? catalogClaudeModelId(from);
  // Refused again after returning: the topic is still open, so give it twice as long.
  const wait = before ? (before.returned ? before.wait * 2 : before.wait) : SAFEGUARD_RETURN_TURNS;
  session.state.claude_safeguard_fallback = { chosenModel, wait, turnsLeft: wait };
  return claudeSafeguardNotice(
    { from: nameOf(from), to: nameOf(to), chosen: nameOf(chosenModel), turns: wait, category },
    { continued },
  );
}

/** A turn completed: return to the session's own model when its wait is over, and forget the fallback once that held. */
function countTurn(session: ClaudeSafeguardSession, deps: Pick<ClaudeSafeguardDeps, "setModel">): void {
  const fallback = session.state.claude_safeguard_fallback;
  if (!fallback) return;
  const turnsLeft = fallback.turnsLeft - 1;
  if (turnsLeft > 0) {
    session.state.claude_safeguard_fallback = { ...fallback, turnsLeft };
  } else if (fallback.returned) {
    session.state.claude_safeguard_fallback = null;
  } else {
    session.state.claude_safeguard_fallback = { ...fallback, turnsLeft: fallback.wait, returned: true };
    console.log(`[claude-safeguard] Returning session ${sessionTag(session.id)} to ${fallback.chosenModel}`);
    deps.setModel(session, fallback.chosenModel);
  }
}

function canonicalModelId(model: string): string {
  return model
    .toLowerCase()
    .replace(/\[.*\]$/, "")
    .replace(/\./g, "-");
}

function nameOf(model: string): string {
  return claudeModelName(model) ?? model;
}
