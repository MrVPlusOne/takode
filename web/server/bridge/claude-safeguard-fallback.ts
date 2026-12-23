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
 * apps do so. Claude Code does it itself only when it has a model for the refusal (2.1.356 knows Opus
 * 5.6; 2.1.311 treats it as Opus 5, which has one for `cyber` alone). Takode handles both: it notes a
 * switch Claude Code made, and otherwise switches the session and continues the same turn with a
 * visible notice. A fallback that turns out to be retired hands the turn to the next permitted one.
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
  /** Show a switch Claude Code made itself: the session's shown and launch model. */
  modelSwitched: (session: any, model: string) => void;
  /** Add the notice to the turn's thread; `deliver` also sends it to the model, which continues the turn. */
  notice: (session: any, content: string, options: { deliver: boolean }) => void;
}

interface Refusal {
  model: string;
  category: string | null;
}

/** A refused turn going on with another model, from the switch until that model answers. */
interface Attempt extends Refusal {
  fallback: string;
  /** The models this turn was given to so far, `fallback` included. */
  tried: string[];
  /** While Takode's switch is under way: the turn's result, which ends the turn when no model takes it. */
  result?: any;
  /** The notice is out. A switch Claude Code made itself is announced only once the model answers. */
  announced?: true;
}

/** The refusal Claude Code reported in the session's current turn; its result follows. */
const refusals = new WeakMap<ClaudeSafeguardSession, Refusal>();
const attempts = new WeakMap<ClaudeSafeguardSession, Attempt>();

/**
 * HTTP answers that mean the fallback itself can't take the request: it is retired or not offered to
 * the account (Copilot answers 400, Anthropic 404), or it has no room for the conversation.
 */
const FALLBACK_UNUSABLE = new Set([400, 403, 404]);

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
    settleAttempt(session, deps);
    // Claude Code picks from its own list, which can name a retired model: 2.1.311 gives Opus 5.6's
    // `cyber` refusals to Opus 4.8. Nothing is announced before the model answers.
    const fallback = catalogClaudeModelId(msg.fallback_model);
    const category = msg.api_refusal_category ?? null;
    attempts.set(session, { model: msg.original_model, category, fallback, tried: [fallback] });
    return true;
  }

  if (msg.type === "system" && msg.subtype === "model_refusal_no_fallback") {
    // The fallback refused too, so it is a model that answers.
    settleAttempt(session, deps);
    refusals.set(session, { model: msg.original_model, category: msg.api_refusal_category ?? null });
    return true;
  }

  // The result that follows an error says the same, so the turn shows it once or not at all.
  const refusal = refusals.get(session);
  if (msg.type === "assistant" && refusal && msg.message?.stop_reason === "refusal") return true;
  const attempt = attempts.get(session);
  if (msg.type === "assistant" && attempt && msg.message?.model === "<synthetic>") return true;
  if ((msg.type === "assistant" || msg.type === "stream_event") && !msg.parent_tool_use_id) {
    settleAttempt(session, deps);
    return false;
  }

  if (msg.type !== "result") return false;
  const data = msg.data ?? msg;
  refusals.delete(session);
  if (refusal && data.stop_reason === "refusal") return !giveToNextModel(session, { ...refusal, tried: [] }, msg, deps);
  if (attempt && data.is_error && FALLBACK_UNUSABLE.has(data.api_error_status)) {
    console.warn(
      `[claude-safeguard] ${attempt.fallback} can't take over session ${sessionTag(session.id)}: ${data.result}`,
    );
    return !giveToNextModel(session, attempt, msg, deps);
  }
  settleAttempt(session, deps);
  if (!data.is_error) countTurn(session, deps);
  return false;
}

/**
 * Continue a refused turn once Claude Code runs the fallback. Returns non-null when Claude Code can't
 * switch to it, which this then handled: the next model gets the turn, or `result` ends it.
 */
export function handleClaudeSafeguardModelSwitch(
  session: ClaudeSafeguardSession,
  outcome: { model: string; accepted: boolean },
  deps: ClaudeSafeguardDeps,
): { result: unknown | null } | null {
  const attempt = attempts.get(session);
  if (!attempt?.result || outcome.model !== attempt.fallback) return null;
  if (!outcome.accepted) return { result: giveToNextModel(session, attempt, attempt.result, deps) };
  attempts.set(session, { ...attempt, result: undefined, announced: true });
  deps.notice(session, recordFallback(session, attempt, false), { deliver: true });
  return null;
}

/** The turn ended (interrupted, or its process went away): a stopped turn no longer continues. */
export function dropStoppedClaudeTurn(session: ClaudeSafeguardSession): void {
  refusals.delete(session);
  attempts.delete(session);
}

/**
 * The nearest model Takode may continue a refused request on, in the spelling the catalog lists, or
 * null when there is none. A retired model has no mark in the catalog; it is simply not listed.
 */
export function safeguardFallbackModel(
  model: string,
  category: string | null,
  tried: readonly string[] = [],
): string | null {
  if (!RETRIED_CATEGORIES.has(category)) return null;
  const permitted = (PERMITTED_FALLBACKS[canonicalModelId(model)] ?? []).map(catalogClaudeModelId);
  const catalog = getClaudeModelCatalog();
  const served = permitted.filter((id) => !catalog || catalog.some((entry) => entry.value === id));
  return served.find((id) => !tried.includes(id)) ?? null;
}

/**
 * Switch a refused turn to the next permitted model it wasn't given to yet. Returns null when that is
 * under way, else the turn's result, reworded to say what the user can do, to end the turn with.
 */
function giveToNextModel(
  session: ClaudeSafeguardSession,
  { model, category, tried }: Refusal & { tried: string[] },
  result: any,
  deps: Pick<ClaudeSafeguardDeps, "setModel">,
): unknown | null {
  const data = result.data ?? result;
  data.result = claudeSafeguardStoppedText(nameOf(model), category);
  // Also after a fallback's error: the turn counts as refused, so no reminder is sent into the session.
  data.stop_reason = "refusal";
  const fallback = safeguardFallbackModel(model, category, tried);
  if (!fallback || !session.isGenerating) {
    attempts.delete(session);
    // Not left on a model that can't answer anything.
    if (tried.length > 0) deps.setModel(session, model);
    return result;
  }
  console.warn(
    `[claude-safeguard] ${model} refused a request of session ${sessionTag(session.id)} ` +
      `(${category ?? "no category"}); continuing the turn on ${fallback}`,
  );
  attempts.set(session, { model, category, fallback, tried: [...tried, fallback], result });
  deps.setModel(session, fallback);
  return null;
}

/** The fallback runs the turn: take over a switch Claude Code made itself, with its notice. */
function settleAttempt(session: ClaudeSafeguardSession, deps: ClaudeSafeguardDeps): void {
  const attempt = attempts.get(session);
  if (!attempt || attempt.result) return;
  attempts.delete(session);
  if (attempt.announced) return;
  deps.modelSwitched(session, attempt.fallback);
  deps.notice(session, recordFallback(session, attempt, true), { deliver: false });
}

/** Keep the session's own model and when to return to it; returns the notice of the switch. */
function recordFallback(
  session: ClaudeSafeguardSession,
  { model: from, fallback: to, category }: Attempt,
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
