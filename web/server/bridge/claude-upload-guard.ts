import type { BrowserOutgoingMessage, SessionState } from "../session-types.js";
import { sessionTag } from "../session-tag.js";

/**
 * Keeps Claude's requests from taking too long to upload.
 *
 * Claude Code sends every image in the conversation again with each request, and
 * GitHub Copilot fails a request it could not read within 60 s (HTTP 408).
 * Claude Code then sends the same request again, up to 15 times, so a session on
 * a slow connection once sat silent for 18 minutes. Tokens say nothing about
 * this: 11 MB of images were only 70K of them.
 *
 * Takode therefore learns how fast each machine uploads from how long real
 * requests take to be answered, and compacts a conversation once its next
 * request would need more than half of those 60 s: the connection may slow down
 * twofold, and compacting has to upload the same conversation once more. It does
 * so before a turn, or between two steps of a long one, which then goes on. On a
 * fast connection this never happens.
 *
 * Requests that are too large rather than too slow need nothing here: over
 * Copilot's 32 MiB Claude Code gets a 413 at once, compacts and goes on by itself.
 *
 * When requests time out again and again after all, because the connection
 * suddenly got much slower, compacting would time out too. The session then goes
 * on in a fresh conversation, which recovers its context from Takode's history.
 */

/** Copilot gives up reading a request after this long. */
const READ_TIMEOUT_SECONDS = 60;
/** A request that would take longer than this to upload is compacted away. */
const MAX_UPLOAD_SECONDS = READ_TIMEOUT_SECONDS / 2;
/** With fewer images than this, compacting would hardly make requests smaller. */
const MIN_IMAGE_BYTES = 1024 * 1024;
/** Smaller requests are answered at the model's pace and say little about the connection. */
const MIN_SAMPLE_BYTES = 1024 * 1024;
/** Beyond this many uncached tokens, the model's reading rather than the upload decides when it answers. */
const MAX_SAMPLE_UNCACHED_TOKENS = 50_000;
/** Enough for one slow answer not to count, few enough to follow a changing network within minutes. */
const SAMPLES_KEPT = 5;
/** How much text a token stands for in a request's JSON. */
const TEXT_BYTES_PER_TOKEN = 3;
/** Timeouts in a row, about a minute each, after which waiting for the connection to recover is given up. */
const MAX_TIMEOUTS_IN_A_ROW = 5;

const COMPACT_COMMAND = "/compact";

/** How fast each machine uploads requests, in bytes per second. Answers take the model time too, so it is a lower bound. */
export class UploadSpeeds {
  private readonly samples = new Map<string, number[]>();

  answered(machine: string, bytes: number, seconds: number): void {
    if (bytes < MIN_SAMPLE_BYTES || !(seconds > 0)) return;
    this.samples.set(machine, [...(this.samples.get(machine) ?? []), bytes / seconds].slice(-SAMPLES_KEPT));
  }

  /** What was measured before no longer holds. */
  timedOut(machine: string, bytes: number): void {
    this.samples.set(machine, [bytes / READ_TIMEOUT_SECONDS]);
  }

  /** How long `bytes` would take to upload; 0 while nothing is known about the machine. */
  secondsFor(machine: string, bytes: number): number {
    const samples = this.samples.get(machine);
    return samples ? bytes / Math.max(...samples) : 0;
  }
}

interface GuardedConversation {
  id: string;
  backendType?: string;
  claudeSdkAdapter: { sendBrowserMessage(msg: BrowserOutgoingMessage): boolean } | null;
  state: Pick<SessionState, "claude_context_image_chars" | "host_id">;
}

export interface ClaudeUploadGuardSession extends GuardedConversation {
  cliResuming?: boolean;
  isGenerating: boolean;
  interruptedDuringTurn: boolean;
}

export interface ClaudeUploadGuardDeps {
  /** Continue a turn that was interrupted to compact it, with a visible notice. */
  continueTurn: (session: ClaudeUploadGuardSession) => void;
  /** Leave the conversation, which cannot be sent any more, for a fresh one that recovers from the session's history. */
  startFreshConversation: (session: ClaudeUploadGuardSession) => void;
}

interface Runtime {
  /** Tokens in the conversation as of its last answer. */
  contextTokens: number;
  /** The turn's first request, whose answer the turn's result times: its size, then how much of it was not cached. */
  firstRequest: { bytes: number; uncachedTokens: number | null } | null;
  /** Tool calls of the current step that have not answered yet. */
  openToolCalls: Set<string>;
  timeoutsInARow: number;
  /** A compaction Takode started: a running turn is stopped for it first, and goes on after it. */
  compaction: { stage: "interrupting" | "requested" | "running"; continueTurn: boolean } | null;
}

/** Shared by all sessions: those on one machine share its connection. */
export const uploadSpeeds = new UploadSpeeds();
const runtimes = new WeakMap<GuardedConversation, Runtime>();

/**
 * Before a new turn's message goes to Claude, compact first when its request
 * would take too long to upload: `/compact` sent just ahead of the message runs
 * before it. Only for a message that starts a turn: mid-turn input joins a
 * request already under way.
 */
export function compactBeforeSlowTurn(session: GuardedConversation): void {
  if (session.backendType !== "claude-sdk") return;
  const runtime = getRuntime(session);
  runtime.timeoutsInARow = 0;
  if (!runtime.compaction && tooSlow(session)) {
    log(session, "Compacting before its next turn");
    startCompaction(session, runtime, false);
  }
  runtime.firstRequest = runtime.compaction ? null : { bytes: requestBytes(session), uncachedTokens: null };
}

/**
 * Hear a Claude message. Returns true when it was consumed: the end of a turn or
 * a compaction that must not end the turn the session is in.
 */
export function handleClaudeUploadGuardMessage(
  session: ClaudeUploadGuardSession,
  msg: any,
  deps: ClaudeUploadGuardDeps,
): boolean {
  // Replays during resume are history already counted, and a sub-agent's messages are not in this conversation.
  if (session.backendType !== "claude-sdk" || session.cliResuming || msg.parent_tool_use_id) return false;
  const runtime = getRuntime(session);

  if (msg.type === "result") return turnEnded(session, runtime, msg.data ?? msg, deps);
  if (msg.type === "system" && msg.subtype === "compact_boundary") {
    session.state.claude_context_image_chars = 0;
    runtime.contextTokens = 0;
    if (runtime.compaction?.stage === "requested") runtime.compaction.stage = "running";
  } else if (msg.type === "status_change" && msg.status === "compacting") {
    if (runtime.compaction?.stage === "requested") runtime.compaction.stage = "running";
  } else if (msg.type === "system" && msg.subtype === "api_retry") {
    if (msg.error_status === 408) requestTimedOut(session, runtime, deps);
  } else if (msg.type === "stream_event") {
    // Claude Code reports these only when its launcher asks for them; each then times one request.
    const usage = msg.event?.message?.usage;
    if (typeof msg.ttft_ms === "number" && usage) {
      if (uncachedTokens(usage) <= MAX_SAMPLE_UNCACHED_TOKENS) {
        uploadSpeeds.answered(machineOf(session), requestBytes(session), msg.ttft_ms / 1000);
      }
      runtime.firstRequest = null;
    }
  } else if (msg.type === "assistant") {
    modelAnswered(runtime, msg.message);
  } else if (msg.type === "user") {
    toolsAnswered(session, runtime, msg.message?.content);
  }
  return false;
}

function modelAnswered(runtime: Runtime, message: any): void {
  if (!message || message.model === "<synthetic>") return;
  runtime.timeoutsInARow = 0;
  const { usage } = message;
  if (usage) {
    runtime.contextTokens = uncachedTokens(usage) + (usage.cache_read_input_tokens ?? 0) + (usage.output_tokens ?? 0);
    if (runtime.firstRequest) runtime.firstRequest.uncachedTokens ??= uncachedTokens(usage);
  }
  for (const block of message.content ?? []) if (block?.type === "tool_use") runtime.openToolCalls.add(block.id);
}

/** Once a step's last tool has answered, the next request has all its images: a moment that cuts no tool off. */
function toolsAnswered(session: ClaudeUploadGuardSession, runtime: Runtime, content: unknown): void {
  if (!Array.isArray(content)) return;
  const added = imageChars(content);
  if (added > 0) session.state.claude_context_image_chars = (session.state.claude_context_image_chars ?? 0) + added;
  for (const block of content) if (block?.type === "tool_result") runtime.openToolCalls.delete(block.tool_use_id);
  if (runtime.openToolCalls.size > 0 || runtime.compaction || !session.isGenerating || !tooSlow(session)) return;
  log(session, "Interrupting its turn to compact it");
  runtime.compaction = { stage: "interrupting", continueTurn: true };
  session.claudeSdkAdapter?.sendBrowserMessage({ type: "interrupt", interruptSource: "system" });
}

function turnEnded(
  session: ClaudeUploadGuardSession,
  runtime: Runtime,
  result: any,
  deps: ClaudeUploadGuardDeps,
): boolean {
  runtime.openToolCalls.clear();
  const { compaction } = runtime;
  if (compaction?.stage === "interrupting") {
    runtime.compaction = null;
    // The turn ended by itself, or the user stopped it: it ends as usual, and the next one compacts first.
    if (session.interruptedDuringTurn || !String(result.terminal_reason).startsWith("aborted")) return false;
    startCompaction(session, runtime, true);
    return true;
  }
  // A result while `/compact` still waits is another prompt's; with nothing waiting, Claude Code had nothing to compact.
  if (compaction && (compaction.stage === "running" || (compaction.continueTurn && !result.prompts_waiting))) {
    runtime.compaction = null;
    if (result.is_error) {
      console.warn(`[claude-upload-guard] Compacting session ${sessionTag(session.id)} failed: ${result.result}`);
    }
    if (compaction.continueTurn) {
      if (session.interruptedDuringTurn) return false;
      deps.continueTurn(session);
    }
    // Before a turn, Claude Code runs the turn's message next, even when the compaction failed or was stopped.
    return true;
  }
  if (!result.prompts_waiting) runtime.compaction = null;

  const { firstRequest } = runtime;
  runtime.firstRequest = null;
  const seconds = (result.ttft_ms - result.time_to_request_ms) / 1000;
  if (firstRequest?.uncachedTokens != null && firstRequest.uncachedTokens <= MAX_SAMPLE_UNCACHED_TOKENS) {
    uploadSpeeds.answered(machineOf(session), firstRequest.bytes, seconds);
  }
  return false;
}

function requestTimedOut(session: ClaudeUploadGuardSession, runtime: Runtime, deps: ClaudeUploadGuardDeps): void {
  // A small request that times out means a dead connection, which only waiting helps.
  if (imageBytes(session) < MIN_IMAGE_BYTES) return;
  uploadSpeeds.timedOut(machineOf(session), requestBytes(session));
  runtime.firstRequest = null;
  runtime.timeoutsInARow++;
  if (runtime.timeoutsInARow < MAX_TIMEOUTS_IN_A_ROW) return;
  log(session, `Starting a fresh conversation after ${runtime.timeoutsInARow} requests in a row timed out`);
  runtimes.delete(session);
  session.state.claude_context_image_chars = 0;
  deps.startFreshConversation(session);
}

function startCompaction(session: GuardedConversation, runtime: Runtime, continueTurn: boolean): void {
  runtime.compaction = { stage: "requested", continueTurn };
  session.claudeSdkAdapter?.sendBrowserMessage({ type: "user_message", content: COMPACT_COMMAND });
}

function tooSlow(session: GuardedConversation): boolean {
  return (
    imageBytes(session) >= MIN_IMAGE_BYTES &&
    uploadSpeeds.secondsFor(machineOf(session), requestBytes(session)) > MAX_UPLOAD_SECONDS
  );
}

/** Size of the conversation's next request: its images as they are sent (base64), and its text as its tokens suggest. */
function requestBytes(session: GuardedConversation): number {
  return imageBytes(session) + getRuntime(session).contextTokens * TEXT_BYTES_PER_TOKEN;
}

function imageBytes(session: GuardedConversation): number {
  return session.state.claude_context_image_chars ?? 0;
}

function machineOf(session: GuardedConversation): string {
  return session.state.host_id ?? "local";
}

function uncachedTokens(usage: any): number {
  return (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
}

function getRuntime(session: GuardedConversation): Runtime {
  let runtime = runtimes.get(session);
  if (!runtime) {
    runtime = { contextTokens: 0, firstRequest: null, openToolCalls: new Set(), timeoutsInARow: 0, compaction: null };
    runtimes.set(session, runtime);
  }
  return runtime;
}

function log(session: GuardedConversation, what: string): void {
  const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);
  console.log(
    `[claude-upload-guard] ${what}: session ${sessionTag(session.id)}, next request about ${mb(requestBytes(session))} MB ` +
      `(${mb(imageBytes(session))} MB of images), ${Math.round(uploadSpeeds.secondsFor(machineOf(session), requestBytes(session)))} s ` +
      `to upload from ${machineOf(session)}`,
  );
}

function imageChars(content: unknown): number {
  if (!Array.isArray(content)) return 0;
  let chars = 0;
  for (const block of content) {
    if (block?.type === "image" && typeof block.source?.data === "string") chars += block.source.data.length;
    if (block?.type === "tool_result") chars += imageChars(block.content);
  }
  return chars;
}
