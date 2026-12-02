import { resolve } from "node:path";
import { parseBackendSelection } from "../server/backend-type.js";
import type { HerdSessionsResponse } from "../shared/herd-types.ts";
import { TAKODE_PEEK_CONTENT_LIMIT, formatQuotedContent } from "../shared/takode-constants.ts";
import { normalizeThreadTarget } from "../shared/thread-routing.ts";
import { formatNotificationMarkdownLink } from "../shared/notification-link.ts";
import { CLAUDE_REASONING_EFFORTS, CODEX_REASONING_EFFORTS } from "../shared/session-defaults.ts";
import {
  apiDelete,
  apiGet,
  apiPatch,
  apiPost,
  assertKnownFlags,
  buildSessionInfoJson,
  err,
  fetchSessionInfo,
  formatInlineText,
  formatRelativeTime,
  formatTime,
  getCredentials,
  getCallerSessionId,
  getCliDefaultModelForBackend,
  parseFlags,
  readOptionalRichTextOption,
  readOptionTextFile,
  readStdinText,
  resolveBooleanToggleFlag,
  resolveSessionInfoJsonOptions,
  resolveStringFlag,
  takodeAuthHeaders,
  truncate,
  type TakodeSessionInfo,
} from "./takode-core.js";
import { printSessionLine } from "./takode-session-commands.js";
import { handleThreadHandoff, THREAD_HANDOFF_HELP } from "./takode-thread-handoff.js";
import { awaitDelivery, printDelivery, type MessageDelivery } from "./takode-send.js";
import { resolveLeaderSpawnSessionSpace, validateLeaderSpawnFlags } from "./takode-spawn-leader.js";
import { assertTrackSpawnFlags, resolveTrackForSpawn, spawnTrackNote } from "./takode-track.js";

const THREAD_HELP = `Usage: takode thread new "<name>" [--from <index>] [--topic "<topic>"] [--json]
       takode thread attach <quest-id|t-N> --message <index> [more-indices...] [--json]
       takode thread attach <quest-id> --message 174 175 --json
       takode thread attach <quest-id> --range 174-182
       takode thread attach <quest-id> --turn 3

${THREAD_HANDOFF_HELP}
`;

const ANSWER_HELP = `Usage: takode answer <session> [--message <msg-id> | --target <id> | --thread <main|q-N> | --quest <q-N>] <response> [--json]
       takode answer <session> [target options] --stdin [--json]

Read a multiline response with --stdin and a quoted heredoc, or --stdin < response.md.
Do not combine stdin and positional response text.

Answer a pending needs-input question or approve/reject an ExitPlanMode prompt from a herded session.
`;

const NOTIFY_HELP = `Usage: takode notify <category> <summary> [--thread <q-N|t-N> | --quest <q-N>] [--suggest <answer>]... [--json]
       takode notify needs-input <summary> [--context <markdown> | --context-file <path|->] [--answers <u1,u2>] [--no-checkpoint] [--thread <q-N|t-N> | --quest <q-N>] --question <prompt> [--suggest <answer>]... [--question <prompt> ...] [--json]
       takode notify list [--muted] [--json]
       takode notify mute <notification-id> [--json]
       takode notify unmute <notification-id> [--json]
       takode notify resolve <notification-id> [--json]

Categories:
  needs-input  User decision or information required
  review       Ready for user review
  waiting      Transient non-user wait marker; not listed or resolved

A needs-input prompt has two parts. The context (--context or --context-file,
Markdown, optional) explains the situation, findings, options, tradeoffs and
recommendation; it appears in the chat as a normal message right before the
question card. The question card shows only the summary, the --question prompts
and their suggested replies. This call is the whole decision surface: do not
explain the question again in a separate message. Simple questions need no
context. Use --context-file - with a quoted heredoc for multiline or
shell-sensitive text.

Leaders only: when the context responds to earlier user messages, name them with
--answers u12[,u13] so the context counts as your explicit answer to them. Use
it only when the context is the substantive response to that request, not when
requested delivered work is still owed.

Leaders only: a question in a quest's thread, while your board has that quest in
Work, puts the quest into User Checkpoint until all such questions are resolved;
Takode links the question to the board row and returns the quest to Work after
the last one is resolved. Add --no-checkpoint when the work does not wait on the
question: it then shows as an open question without pausing Work. To stop an
already-posted question blocking, run takode board set q-N --clear-wait-for-input
(or --wait-for-input with the questions that should still block); it stays open.
A planned User Checkpoint left that way, or with board set --status WORKING,
while its questions are open is not used up: Takode resumes the Work after it
and puts the planned checkpoint back after that Work.

Whenever you ask the user a question, include concise suggested replies with
--suggest so the UI can render convenient response buttons. When the question
names discrete options, give one reply per named option, including options you
do not recommend, so the buttons match the options described. For a binary
question, provide both choices; for an open question, suggest one or two likely
answers. Each reply must be 32 characters or less, so use a short label that
matches how the context names the option. These are shortcuts, not preselected
answers or authorization; custom replies must remain available, so open-ended
alternatives such as a custom value need no button. With multiple --question
flags, provide replies after each question.
`;

const WORKER_STREAM_HELP = `Usage: takode worker-stream [--text <report> | --text-file <path|->] [--json]

With text, record an optional report for your current Work and notify its leader without awaiting a reply.
Without text, stream the current worker/reviewer turn activity as an internal herd checkpoint.
`;

const PHASES_HELP = `Usage: takode phases [--json]

List available Quest Journey phases from phase metadata, including exact leader/assignee brief paths.
`;

async function ensureTakodeAccess(base: string, options?: { requireOrchestrator?: boolean }): Promise<void> {
  const me = (await apiGet(base, "/takode/me")) as { isOrchestrator?: boolean };
  if (options?.requireOrchestrator && me.isOrchestrator !== true) {
    err("takode commands require an orchestrator session.");
  }
}

interface QuestJourneyPhaseCatalogEntry {
  id: string;
  label: string;
  boardState: string;
  assigneeRole: string;
  contract: string;
  nextLeaderAction: string;
  aliases: string[];
  sourceType: string;
  sourcePath: string;
  phaseJsonPath: string;
  leaderBriefPath: string;
  assigneeBriefPath: string;
  phaseJsonDisplayPath: string;
  leaderBriefDisplayPath: string;
  assigneeBriefDisplayPath: string;
}

export async function handlePause(base: string, args: string[]): Promise<void> {
  const sessionRef = args.filter((arg) => !arg.startsWith("--"))[0];
  const jsonMode = args.includes("--json");
  if (!sessionRef) err("Usage: takode pause <session> [--json]");

  const result = (await apiPost(base, `/sessions/${encodeURIComponent(sessionRef)}/pause`, {
    pausedBy: getCallerSessionId(),
  })) as { ok: boolean; sessionId?: string; queued?: number; error?: string };

  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (!result.ok) err(result.error || "Failed to pause session.");
  console.log(
    `[${formatTime(Date.now())}] ✓ Paused other input sources for session ${formatInlineText(sessionRef)} (${result.queued ?? 0} held inputs)`,
  );
}

export async function handleUnpause(base: string, args: string[]): Promise<void> {
  const sessionRef = args.filter((arg) => !arg.startsWith("--"))[0];
  const jsonMode = args.includes("--json");
  if (!sessionRef) err("Usage: takode unpause <session> [--json]");

  const result = (await apiPost(base, `/sessions/${encodeURIComponent(sessionRef)}/unpause`, {})) as {
    ok: boolean;
    sessionId?: string;
    resumed?: number;
    error?: string;
  };

  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (!result.ok) err(result.error || "Failed to unpause session.");
  console.log(
    `[${formatTime(Date.now())}] ✓ Resumed other input sources for session ${formatInlineText(sessionRef)} (${result.resumed ?? 0} held inputs released)`,
  );
}

export async function handleThread(base: string, args: string[]): Promise<void> {
  const sub = args[0];
  if (sub === "handoff") {
    await handleThreadHandoff(base, args.slice(1));
    return;
  }
  if (sub === "new") {
    await handleThreadNew(base, args.slice(1));
    return;
  }
  if (sub !== "attach") err(THREAD_HELP.trim());

  const raw = args[1]?.trim().toLowerCase();
  if (!raw) err(THREAD_HELP.trim());
  const target = normalizeThreadTarget(raw);
  if (!target || target.threadKey === "main") {
    err(`Invalid thread "${raw}": give a quest ID (q-42) or a thread (t-17)`);
  }
  const questId = target.threadKey;

  const optionArgs = args.slice(2);
  const flags = parseFlags(optionArgs);
  assertKnownFlags(flags, new Set(["json", "message", "range", "turn"]), THREAD_HELP.trim());
  const messages = collectThreadAttachMessageIndices(optionArgs);
  const range = flags.range;
  const turn = flags.turn;
  if (messages.length === 0 && range === undefined && turn === undefined) {
    err(`${THREAD_HELP.trim()}\n\nProvide --message <index>, --range <start-end>, or --turn <turn>.`);
  }
  if (range !== undefined && range === true) err("--range requires a start-end value.");
  if (turn !== undefined && turn === true) err("--turn requires a visible turn number from takode scan/peek.");

  const body: Record<string, unknown> = { questId };
  if (messages.length === 1) {
    body.message = messages[0];
  } else if (messages.length > 1) {
    body.messages = messages;
  }
  if (range !== undefined) {
    if (!/^\d+-\d+$/.test(range)) err("--range must use start-end message indices, e.g. 174-182.");
    body.range = range;
  }
  if (turn !== undefined) {
    const parsed = Number(turn);
    if (!Number.isInteger(parsed) || parsed < 0) err("--turn must be a non-negative integer turn number.");
    body.turn = parsed;
  }

  const selfId = getCallerSessionId();
  const result = (await apiPost(base, `/sessions/${encodeURIComponent(selfId)}/thread/attach`, body)) as {
    attached?: number[];
    outOfRange?: number[];
  };
  if (flags.json === true) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  const attached = result.attached?.join(", ") || "none";
  const skipped = result.outOfRange?.length ? ` (${result.outOfRange.length} out of range)` : "";
  console.log(`[${formatTime(Date.now())}] \u2713 Attached ${attached} to ${questId}${skipped}`);
}

function collectThreadAttachMessageIndices(args: string[]): number[] {
  const values: string[] = [];
  for (let index = 0; index < args.length; index++) {
    if (args[index] !== "--message") continue;
    index++;
    let sawValue = false;
    while (index < args.length && !args[index].startsWith("--")) {
      sawValue = true;
      values.push(
        ...args[index]
          .split(",")
          .map((value) => value.trim())
          .filter(Boolean),
      );
      index++;
    }
    index--;
    if (!sawValue) err("--message requires at least one numeric history index.");
  }
  const parsed = values.map((value) => Number(value));
  if (parsed.some((value) => !Number.isInteger(value) || value < 0)) {
    err("--message values must be non-negative integer history indices.");
  }
  return [...new Set(parsed)];
}

// ─── Spawn handler ───────────────────────────────────────────────────────────

export const SPAWN_FLAG_USAGE = `Usage: takode spawn [options]

  Create and auto-herd new worker sessions, or with --leader a peer leader.

Options:
  --backend <type>             AI backend: "claude", "codex" or "antigravity" (default: inherit from leader)
  --cwd <path>                 Working directory (default: current directory)
  --host <name>                Run on that machine (default: yours); another machine needs --cwd there
  --count <n>                  Number of sessions to spawn (default: 1)
  --message <text>             Short inline initial message
  --message-file <path>|-      Read the initial message from a file or stdin
  --model <id>                 Override the session model
  --permission-mode <mode>     Codex-only: default, auto-review, full-access, or custom
  --ask / --no-ask             Override inherited ask mode
  --internet / --no-internet   Codex-only: enable or disable internet access
  --reasoning-effort <level>   Override reasoning effort (Codex: low/medium/high/xhigh/max/ultra; Claude: low/medium/high/max)
  --service-tier <tier>        Codex-only: service tier id; use "standard" for Standard
  --speed <tier>               Alias for --service-tier
  --max-context <tokens>       Override max context length
  --no-worktree                Disable worktree creation
  --track <name>               Start from and land into a track (takode track list)
  --fixed-name <name>          Set a fixed session name (disables auto-naming)
  --reviewer <session>         Create a reviewer session tied to a parent worker (by session number)
  --replace-worktree-worker <session>
                              Archive an owned worktree worker and reuse its reset worktree
  --leader                     Create a leader instead: not herded, no worktree, in your
                               session space and memory space unless overridden below
  --session-space <name|id>    With --leader, put the new leader in another session space
  --memory-space <slug>        With --leader, use another memory space (its session space follows)
  --json                       Output compact JSON
  --details                    With --json, output full session info payloads
  --include <fields>           With --json, include opt-in bulky session fields:
                               injectedSystemPrompt, taskHistory, tools, mcpServers, keywords

Examples:
  takode spawn --backend claude-sdk --count 2
  takode spawn --backend codex --permission-mode auto-review --model gpt-5.4 --reasoning-effort high --internet
  takode spawn --count 3 --no-worktree
  takode spawn --replace-worktree-worker 42 --message-file /tmp/dispatch.txt
  takode spawn --leader --host devbox --cwd /home/me --message-file /tmp/handoff.txt
  takode spawn --message-file /tmp/dispatch.txt
  printf '%s\n' 'Review q-10' 'Treat \`$(nope)\` as literal text.' | takode spawn --reviewer 42 --message-file -`;

const SPAWN_ALLOWED_FLAGS = new Set([
  "backend",
  "cwd",
  "host",
  "count",
  "message",
  "message-file",
  "model",
  "permission-mode",
  "ask",
  "no-ask",
  "internet",
  "no-internet",
  "reasoning",
  "reasoning-effort",
  "service-tier",
  "speed",
  "max-context",
  "no-worktree",
  "fixed-name",
  "reviewer",
  "replace-worktree-worker",
  "track",
  "leader",
  "session-space",
  "memory-space",
  "json",
  "details",
  "include",
  "help",
  "h",
]);

const VALID_CODEX_REASONING_EFFORTS = new Set<string>(CODEX_REASONING_EFFORTS);
const VALID_CLAUDE_REASONING_EFFORTS = new Set<string>(CLAUDE_REASONING_EFFORTS);
const CODEX_PERMISSION_MODE_ALIASES = new Map<string, string>([
  ["default", "codex-default"],
  ["codex-default", "codex-default"],
  ["auto-review", "codex-auto-review"],
  ["autoreview", "codex-auto-review"],
  ["codex-auto-review", "codex-auto-review"],
  ["full-access", "codex-full-access"],
  ["fullaccess", "codex-full-access"],
  ["codex-full-access", "codex-full-access"],
  ["custom", "codex-custom"],
  ["codex-custom", "codex-custom"],
]);

function normalizeCodexSpawnPermissionMode(raw: unknown): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") err("--permission-mode requires a value: default, auto-review, full-access, or custom.");
  const normalized = raw.trim().toLowerCase().replace(/_/g, "-");
  const mode = CODEX_PERMISSION_MODE_ALIASES.get(normalized);
  if (!mode) {
    err(`Invalid --permission-mode: ${raw}. Expected default, auto-review, full-access, or custom.`);
  }
  return mode;
}

function isCodexProfilePermissionMode(mode: string | null | undefined): boolean {
  return (
    mode === "codex-default" || mode === "codex-auto-review" || mode === "codex-full-access" || mode === "codex-custom"
  );
}

function resolveReasoningEffort(flags: Record<string, string | boolean>): string | undefined {
  const primary = flags["reasoning-effort"];
  const alias = flags.reasoning;
  if (primary !== undefined && alias !== undefined) {
    err("Cannot combine --reasoning-effort and --reasoning.");
  }
  const raw = primary ?? alias;
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") err("--reasoning-effort requires a value.");
  const normalized = raw.trim().toLowerCase();
  if (!VALID_CODEX_REASONING_EFFORTS.has(normalized) && !VALID_CLAUDE_REASONING_EFFORTS.has(normalized)) {
    err(`Invalid --reasoning-effort: ${raw}.`);
  }
  return normalized;
}

function resolveServiceTier(flags: Record<string, string | boolean>): string | null | undefined {
  const primary = flags["service-tier"];
  const alias = flags.speed;
  if (primary !== undefined && alias !== undefined) err("Cannot combine --service-tier and --speed.");
  const raw = primary ?? alias;
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") err("--service-tier requires a value.");
  const normalized = raw.trim();
  if (!normalized) err("--service-tier requires a non-empty value.");
  return normalized.toLowerCase() === "standard" ? null : normalized;
}

function resolveMaxContext(flags: Record<string, string | boolean>): number | undefined {
  const raw = flags["max-context"];
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") err("--max-context requires a positive integer token count.");
  const parsed = Number(raw.trim());
  if (!Number.isSafeInteger(parsed) || parsed < 1) err("--max-context requires a positive integer token count.");
  return parsed;
}

function buildSpawnDetailParts(session: TakodeSessionInfo): string[] {
  const parts: string[] = [];
  if (session.model) parts.push(`model=${session.model}`);
  if (session.permissionMode) parts.push(`permissions=${session.permissionMode}`);
  if (typeof session.askPermission === "boolean") {
    parts.push(`ask=${session.askPermission ? "on" : "off"}`);
  }
  parts.push(`worktree=${session.isWorktree ? "yes" : "no"}`);
  if (session.backendType === "codex") {
    const requestedReasoning = session.codexReasoningEffort?.trim() || "default";
    if (session.codexEffectiveReasoningEffortReported === true) {
      const effectiveReasoning = session.codexEffectiveReasoningEffort?.trim() || "default";
      parts.push(`reasoning=${effectiveReasoning}`);
      if (effectiveReasoning !== requestedReasoning) parts.push(`requestedReasoning=${requestedReasoning}`);
    } else if (session.codexReasoningEffort) {
      parts.push(`requestedReasoning=${requestedReasoning}`);
    }
    if (session.codexServiceTier) parts.push(`serviceTier=${session.codexServiceTier}`);
    if (session.codexMaxContextLength) parts.push(`maxContext=${session.codexMaxContextLength}`);
    if (typeof session.codexInternetAccess === "boolean") {
      parts.push(`internet=${session.codexInternetAccess ? "on" : "off"}`);
    }
  } else {
    if (session.claudeReasoningEffort) parts.push(`reasoning=${session.claudeReasoningEffort}`);
    if (session.claudeMaxContextLength) parts.push(`maxContext=${session.claudeMaxContextLength}`);
  }
  return parts;
}

function printSpawnedSession(session: TakodeSessionInfo): void {
  const num = session.sessionNum != null ? `#${session.sessionNum}` : session.sessionId.slice(0, 8);
  const name = formatInlineText(session.name || "(unnamed)");
  const backend = ["codex", "antigravity"].includes(session.backendType ?? "") ? ` [${session.backendType}]` : "";
  const wt = session.isWorktree ? " wt" : "";
  const branch = formatInlineText(session.actualBranch || session.branch || "");
  const branchLabel = branch ? `  ${branch}` : "";
  const cwdLabel = session.cwd ? formatInlineText(session.cwd.replace(/\/$/, "").split("/").pop() || session.cwd) : "";
  console.log(`[${formatTime(Date.now())}] \u2713 Spawned ${num} "${name}"${backend}${wt}`);
  console.log(`        ${cwdLabel}${branchLabel}  ${formatInlineText(session.sessionId)}`);
  const detailParts = buildSpawnDetailParts(session);
  if (detailParts.length > 0) {
    console.log(`        ${detailParts.map((part) => formatInlineText(part)).join("  ")}`);
  }
}

type ReplacementResponse = {
  ok: boolean;
  oldSessionId: string;
  oldSessionNum?: number | null;
  oldSessionName?: string | null;
  oldSessionLabel?: string;
  newSessionId: string;
  recycledPath: string;
  repoRoot: string;
  baseBranch: string;
  baseSha: string;
  reset: { ok: boolean; output?: string | null };
};

type ReplacementBoardRow = {
  questId: string;
  worker?: string;
  workerNum?: number | null;
};

type ReplacementBoardWorkerUpdate = {
  updatedQuestIds: string[];
  error?: string;
};

function boardRowMatchesReplacedWorker(row: ReplacementBoardRow, replacement: ReplacementResponse): boolean {
  if (row.worker && row.worker === replacement.oldSessionId) return true;
  return (
    typeof row.workerNum === "number" &&
    typeof replacement.oldSessionNum === "number" &&
    row.workerNum === replacement.oldSessionNum
  );
}

function replacementWorkerRefForCommand(session: TakodeSessionInfo): string {
  return typeof session.sessionNum === "number" ? String(session.sessionNum) : session.sessionId;
}

async function updateReplacementBoardWorker(
  base: string,
  leaderSessionId: string,
  replacement: ReplacementResponse,
  newSession: TakodeSessionInfo,
): Promise<ReplacementBoardWorkerUpdate> {
  try {
    const current = (await apiGet(base, `/sessions/${encodeURIComponent(leaderSessionId)}/board?resolve=true`)) as {
      board?: ReplacementBoardRow[];
    };
    const matchingRows = (current.board ?? []).filter((row) => boardRowMatchesReplacedWorker(row, replacement));
    const updatedQuestIds: string[] = [];
    for (const row of matchingRows) {
      await apiPost(base, `/sessions/${encodeURIComponent(leaderSessionId)}/board`, {
        questId: row.questId,
        worker: newSession.sessionId,
        ...(typeof newSession.sessionNum === "number" ? { workerNum: newSession.sessionNum } : {}),
      });
      updatedQuestIds.push(row.questId);
    }
    return { updatedQuestIds };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { updatedQuestIds: [], error: message };
  }
}

function printReplacementBoardWorkerUpdate(update: ReplacementBoardWorkerUpdate, newSession: TakodeSessionInfo): void {
  if (update.error) {
    console.log(`        board=check failed: ${formatInlineText(update.error)}; verify with takode board show`);
    return;
  }
  const newLabel = newSession.sessionNum !== undefined ? `#${newSession.sessionNum}` : newSession.sessionId.slice(0, 8);
  if (update.updatedQuestIds.length > 0) {
    console.log(`        board=updated ${formatInlineText(update.updatedQuestIds.join(", "))} worker to ${newLabel}`);
    return;
  }
  const workerRef = replacementWorkerRefForCommand(newSession);
  console.log(
    `        board=unchanged; if this replacement is for an active quest, run ${formatInlineText(
      `takode board set <quest-id> --worker ${workerRef}`,
    )}`,
  );
}

function printReplacementSummary(replacement: ReplacementResponse, newSession: TakodeSessionInfo): void {
  const oldLabel =
    replacement.oldSessionLabel ||
    (replacement.oldSessionNum !== undefined && replacement.oldSessionNum !== null
      ? `#${replacement.oldSessionNum}`
      : replacement.oldSessionId.slice(0, 8));
  const newLabel =
    newSession.sessionNum !== undefined ? `#${newSession.sessionNum}` : replacement.newSessionId.slice(0, 8);
  console.log(
    `[${formatTime(Date.now())}] ✓ Replaced ${formatInlineText(oldLabel)} with ${formatInlineText(newLabel)}`,
  );
  console.log(`        recycled=${formatInlineText(replacement.recycledPath)}`);
  console.log(
    `        base=${formatInlineText(replacement.baseBranch)}  sha=${formatInlineText(replacement.baseSha.slice(0, 12))}`,
  );
  console.log(`        reset=${replacement.reset.ok ? "ok" : "failed"}`);
}

export async function handleSpawn(base: string, args: string[]): Promise<void> {
  const flags = parseFlags(args);
  assertKnownFlags(flags, SPAWN_ALLOWED_FLAGS, SPAWN_FLAG_USAGE);

  if (flags.help === true || flags.h === true) {
    console.log(`\n${SPAWN_FLAG_USAGE}\n`);
    return;
  }

  await ensureTakodeAccess(base, { requireOrchestrator: true });
  validateLeaderSpawnFlags(flags);
  const asLeader = flags.leader === true;

  const jsonMode = flags.json === true;
  const jsonOptions = resolveSessionInfoJsonOptions(flags, { jsonMode });
  const leaderSessionId = getCallerSessionId();

  // Fetch leader session first -- we need backendType for default resolution
  // and permissionMode for bypass inheritance.
  const leader = (await apiGet(base, `/sessions/${encodeURIComponent(leaderSessionId)}`)) as {
    sessionId: string;
    sessionNum?: number | null;
    name?: string | null;
    permissionMode?: string;
    backendType?: string;
    cwd?: string;
    isWorktree?: boolean;
    repoRoot?: string | null;
    branch?: string | null;
    actualBranch?: string | null;
    gitBranch?: string | null;
    memorySessionSpaceSlug?: string;
    hostId?: string | null;
  };
  const leaderSessionLabel = leader.name
    ? `#${leader.sessionNum ?? "?"} ${leader.name}`
    : leader.sessionNum != null
      ? `#${leader.sessionNum}`
      : undefined;

  // Inherit backend from leader when --backend is not explicitly provided.
  const backendRaw = typeof flags.backend === "string" ? flags.backend : leader.backendType || "claude";
  if (!parseBackendSelection(backendRaw))
    err(`Invalid backend: ${backendRaw}. Expected "claude", "codex" or "antigravity".`);

  if (flags.track !== undefined) assertTrackSpawnFlags(flags);
  // A track sets the checkout to start from (on its machine) and the port target.
  const trackSpawn = typeof flags.track === "string" ? await resolveTrackForSpawn(base, flags.track.trim()) : undefined;
  const explicitCwd = trackSpawn?.track.checkoutPath ?? (typeof flags.cwd === "string" ? flags.cwd : undefined);
  let cwd = explicitCwd ?? process.cwd();
  const hostName = typeof flags.host === "string" ? flags.host.trim() : undefined;
  if (flags.host !== undefined && !hostName) err("--host requires a host name.");
  const useWorktree = flags["no-worktree"] === true || asLeader ? false : true;
  const fixedName = typeof flags["fixed-name"] === "string" ? flags["fixed-name"].trim() : "";
  if (flags["fixed-name"] !== undefined && !fixedName) {
    err("--fixed-name requires a non-empty name value.");
  }
  const message =
    (await readOptionalRichTextOption(flags, {
      inlineFlag: "message",
      fileFlag: "message-file",
      label: "Initial message",
    })) ?? "";
  const model = resolveStringFlag(flags, "model", "model");
  const askOverride = resolveBooleanToggleFlag(flags, "ask", "no-ask");
  const codexPermissionModeOverride = normalizeCodexSpawnPermissionMode(flags["permission-mode"]);
  const internetOverride = resolveBooleanToggleFlag(flags, "internet", "no-internet");
  const reasoningEffort = resolveReasoningEffort(flags);
  const serviceTierOverride = resolveServiceTier(flags);
  const maxContextOverride = resolveMaxContext(flags);
  // Workers run on the leader's machine unless `--host` names another; a
  // leader without a host is on the coordinator's machine.
  const leaderHostId = leader.hostId || undefined;
  const hostId = trackSpawn ? trackSpawn.track.hostId : hostName ? await resolveHostId(base, hostName) : leaderHostId;
  const workerOnOtherMachine = hostId !== leaderHostId;
  // This CLI runs on the leader's machine, so it cannot infer a path on another one.
  if (workerOnOtherMachine && !explicitCwd) {
    err("--host needs --cwd <path>: the repo checkout to work in on that host.");
  }
  const leaderWorktreeTargetBranch =
    leader.isWorktree === true ? namedBranch(leader.actualBranch || leader.gitBranch || leader.branch) : undefined;
  const explicitCwdMatchesLeaderWorktree =
    explicitCwd !== undefined && leader.cwd && !workerOnOtherMachine
      ? resolve(explicitCwd) === resolve(leader.cwd)
      : false;
  const shouldUseLeaderWorktreeTarget =
    !trackSpawn &&
    leaderWorktreeTargetBranch !== undefined &&
    useWorktree &&
    (explicitCwd === undefined || explicitCwdMatchesLeaderWorktree);
  // A worker on another machine still lands its commits in the leader's checkout.
  // On the leader's own machine, the `--cwd` checkout's branch applies, as for local spawns.
  const remotePortTargetBranch =
    workerOnOtherMachine && useWorktree && !trackSpawn
      ? (leaderWorktreeTargetBranch ?? namedBranch(leader.gitBranch || leader.branch))
      : undefined;

  // --reviewer <session-number>: create a reviewer session tied to a parent worker
  const reviewerRaw = flags.reviewer;
  let reviewerOfNum: number | undefined;
  let reviewerParentSession:
    | { memorySessionSpaceSlug?: string; cwd?: string; sessionNum?: number; archived?: boolean; hostId?: string }
    | undefined;
  let sessionHostId = hostId;
  if (reviewerRaw !== undefined) {
    const parsed = Number(String(reviewerRaw).replace(/^#/, ""));
    if (!Number.isInteger(parsed) || parsed < 0) {
      err("--reviewer requires a valid session number (e.g. --reviewer 42).");
    }
    reviewerOfNum = parsed;
  }
  const replaceWorktreeWorkerRaw = flags["replace-worktree-worker"];
  const replaceWorktreeWorkerRef = typeof replaceWorktreeWorkerRaw === "string" ? replaceWorktreeWorkerRaw.trim() : "";
  if (replaceWorktreeWorkerRaw === true || (replaceWorktreeWorkerRaw !== undefined && !replaceWorktreeWorkerRef)) {
    err("--replace-worktree-worker requires a session reference.");
  }

  const countRaw = flags.count;
  const count = countRaw === undefined ? 1 : Number(countRaw);
  if (!Number.isInteger(count) || count < 1) {
    err("Invalid --count. Expected a positive integer.");
  }
  if (replaceWorktreeWorkerRef && count > 1) {
    err("--replace-worktree-worker cannot be combined with --count > 1.");
  }
  if (replaceWorktreeWorkerRef && reviewerOfNum !== undefined) {
    err("--replace-worktree-worker cannot be combined with --reviewer.");
  }
  if (replaceWorktreeWorkerRef && !useWorktree) {
    err("--replace-worktree-worker cannot be combined with --no-worktree.");
  }
  if (backendRaw !== "codex" && internetOverride !== undefined) {
    err("--internet and --no-internet are only supported for Codex sessions.");
  }
  if (backendRaw === "codex" && reasoningEffort !== undefined && !VALID_CODEX_REASONING_EFFORTS.has(reasoningEffort)) {
    err(`Invalid --reasoning-effort for Codex: ${reasoningEffort}.`);
  }
  if (backendRaw !== "codex" && reasoningEffort !== undefined && !VALID_CLAUDE_REASONING_EFFORTS.has(reasoningEffort)) {
    err(`Invalid --reasoning-effort for Claude: ${reasoningEffort}.`);
  }
  if (backendRaw !== "codex" && serviceTierOverride !== undefined) {
    err("--service-tier and --speed are only supported for Codex sessions.");
  }
  if (backendRaw !== "codex" && maxContextOverride !== undefined && maxContextOverride !== 1_000_000) {
    err("--max-context for Claude currently supports only 1000000.");
  }
  if (backendRaw !== "codex" && codexPermissionModeOverride !== undefined) {
    err("--permission-mode is only supported for Codex sessions.");
  }
  if (codexPermissionModeOverride !== undefined && askOverride !== undefined) {
    err("Cannot combine --permission-mode with --ask or --no-ask for Codex sessions.");
  }

  // Reviewer-specific validations
  if (reviewerOfNum !== undefined) {
    if (count > 1) {
      err("--reviewer cannot be combined with --count > 1. Only one reviewer per parent.");
    }

    // Check that no existing active reviewer already targets this parent
    try {
      const allSessions = (await apiGet(base, "/takode/sessions")) as Array<{
        sessionId: string;
        archived?: boolean;
        reviewerOf?: number;
        name?: string;
        sessionNum?: number;
        cwd?: string;
        memorySessionSpaceSlug?: string;
        hostId?: string;
      }>;
      const existingReviewer = allSessions.find((s) => !s.archived && s.reviewerOf === reviewerOfNum);
      if (existingReviewer) {
        const existingLabel =
          existingReviewer.sessionNum !== undefined
            ? `#${existingReviewer.sessionNum}`
            : existingReviewer.sessionId.slice(0, 8);
        err(
          `Session #${reviewerOfNum} already has an active reviewer (${existingLabel}). ` +
            `Archive it first with \`takode archive ${existingLabel}\`.`,
        );
      }

      // Inherit the parent worker's cwd, and the machine it is on, so the
      // reviewer lands in the same sidebar project group. repoRoot is inferred
      // by the server from cwd.
      reviewerParentSession = allSessions.find((s) => s.sessionNum === reviewerOfNum && !s.archived);
      if (reviewerParentSession?.cwd?.trim() && typeof flags.cwd !== "string") {
        cwd = reviewerParentSession.cwd;
        if (!hostName) sessionHostId = reviewerParentSession.hostId || undefined;
      }
    } catch (e) {
      // Only re-throw our own errors (from err()); skip API fetch failures
      if (e instanceof Error && e.message.startsWith("Session #")) throw e;
    }
  }

  const inheritBypass = leader.permissionMode === "bypassPermissions";
  const inheritedCodexPermissionMode =
    backendRaw === "codex" && isCodexProfilePermissionMode(leader.permissionMode) ? leader.permissionMode : undefined;

  const leaderSessionSpace = asLeader
    ? await resolveLeaderSpawnSessionSpace(base, flags, leader.memorySessionSpaceSlug)
    : {};
  const buildCreatePayload = (): Record<string, unknown> => {
    const createPayload: Record<string, unknown> = {
      backend: backendRaw,
      cwd: shouldUseLeaderWorktreeTarget && reviewerOfNum === undefined && leader.cwd ? leader.cwd : cwd,
      useWorktree: reviewerOfNum !== undefined ? false : useWorktree,
      createdBy: leaderSessionId,
    };
    if (asLeader) {
      createPayload.role = "orchestrator";
      Object.assign(createPayload, leaderSessionSpace);
    } else {
      const memorySessionSpaceSlug = reviewerParentSession?.memorySessionSpaceSlug ?? leader.memorySessionSpaceSlug;
      if (memorySessionSpaceSlug) createPayload.memorySessionSpaceSlug = memorySessionSpaceSlug;
    }

    // Reviewer sessions: auto-set name and suppress auto-naming
    if (reviewerOfNum !== undefined) {
      createPayload.reviewerOf = reviewerOfNum;
      createPayload.noAutoName = true;
      createPayload.fixedName = fixedName || `Reviewer of #${reviewerOfNum}`;
    } else if (fixedName) {
      createPayload.noAutoName = true;
      createPayload.fixedName = fixedName;
    }
    if (model) {
      createPayload.model = model;
    }

    const portTargetBranch = shouldUseLeaderWorktreeTarget ? leaderWorktreeTargetBranch : remotePortTargetBranch;
    if (sessionHostId) createPayload.hostId = sessionHostId;
    if (trackSpawn) {
      createPayload.branch = trackSpawn.track.branch;
      createPayload.worktreePortTarget = trackSpawn.portTarget;
    } else if (portTargetBranch && reviewerOfNum === undefined) {
      createPayload.branch = portTargetBranch;
      createPayload.worktreePortTarget = {
        repoRoot: leader.repoRoot || leader.cwd || undefined,
        branch: portTargetBranch,
        ...(leader.hostId ? { hostId: leader.hostId } : {}),
        ...(leader.cwd ? { worktreePath: leader.cwd } : {}),
        sourceSessionId: leader.sessionId,
        sourceSessionNum: leader.sessionNum ?? null,
        sourceLabel: leaderSessionLabel,
      };
    }

    const codexPermissionMode =
      backendRaw === "codex" ? (codexPermissionModeOverride ?? inheritedCodexPermissionMode) : undefined;
    if (codexPermissionMode) {
      createPayload.permissionMode = codexPermissionMode;
    }

    const askPermission = askOverride ?? (inheritBypass ? false : undefined);
    if (askPermission !== undefined) {
      createPayload.askPermission = askPermission;
      if (backendRaw === "codex" && askPermission === false && !codexPermissionMode) {
        createPayload.permissionMode = "codex-full-access";
      }
    }

    if (backendRaw === "codex") {
      if (reasoningEffort) createPayload.codexReasoningEffort = reasoningEffort;
      if (serviceTierOverride !== undefined) createPayload.codexServiceTier = serviceTierOverride;
      if (maxContextOverride !== undefined) createPayload.codexMaxContextLength = maxContextOverride;
      if (internetOverride !== undefined) {
        createPayload.codexInternetAccess = internetOverride;
      }
    } else {
      if (reasoningEffort) createPayload.claudeReasoningEffort = reasoningEffort;
      if (maxContextOverride !== undefined) createPayload.claudeMaxContextLength = maxContextOverride;
    }

    return createPayload;
  };

  if (replaceWorktreeWorkerRef) {
    const createPayload = buildCreatePayload();
    const replacement = (await apiPost(
      base,
      `/sessions/${encodeURIComponent(replaceWorktreeWorkerRef)}/replace-worktree-worker`,
      { create: createPayload },
    )) as ReplacementResponse;

    if (message) {
      await apiPost(base, `/sessions/${encodeURIComponent(replacement.newSessionId)}/message`, {
        content: message,
        agentSource: {
          sessionId: leaderSessionId,
          ...(leaderSessionLabel ? { sessionLabel: leaderSessionLabel } : {}),
        },
      });
    }

    const newSession = await fetchSessionInfo(base, replacement.newSessionId);
    const boardWorkerUpdate = await updateReplacementBoardWorker(base, leaderSessionId, replacement, newSession);
    if (jsonMode) {
      console.log(
        JSON.stringify(
          {
            count: 1,
            backend: backendRaw,
            cwd,
            useWorktree,
            leaderSessionId,
            replacement,
            boardWorkerUpdate,
            message: message || null,
            sessions: [buildSessionInfoJson(newSession, jsonOptions)],
          },
          null,
          2,
        ),
      );
      return;
    }

    printReplacementSummary(replacement, newSession);
    printReplacementBoardWorkerUpdate(boardWorkerUpdate, newSession);
    printSpawnedSession(newSession);
    const replacementNote = await spawnTrackNote(base, trackSpawn, newSession.repoRoot ?? undefined);
    if (replacementNote) console.log(replacementNote);
    return;
  }

  const spawned: TakodeSessionInfo[] = [];
  for (let i = 0; i < count; i++) {
    const createPayload = buildCreatePayload();

    const created = (await apiPost(base, "/sessions/create", createPayload)) as { sessionId: string };

    if (message) {
      await apiPost(base, `/sessions/${encodeURIComponent(created.sessionId)}/message`, {
        content: message,
        agentSource: {
          sessionId: leaderSessionId,
          ...(leaderSessionLabel ? { sessionLabel: leaderSessionLabel } : {}),
        },
      });
    }

    spawned.push(await fetchSessionInfo(base, created.sessionId));
  }

  // Check worker-slot usage and warn if over the limit.
  let herdWarning: { workerSlotsUsed: number; excessWorkers: number; limit: number } | null = null;
  try {
    const allSessions = (await apiGet(base, "/takode/sessions")) as Array<{
      sessionId: string;
      archived?: boolean;
      herdedBy?: string;
      reviewerOf?: number;
      scribeFor?: string;
      workerSlotLimit?: number;
    }>;
    const activeHerdWorkers = allSessions.filter(
      (s) => !s.archived && s.herdedBy === leaderSessionId && s.reviewerOf === undefined && !s.scribeFor,
    );
    const limit = allSessions.find((s) => s.sessionId === leaderSessionId)?.workerSlotLimit;
    if (limit !== undefined && activeHerdWorkers.length > limit) {
      herdWarning = {
        workerSlotsUsed: activeHerdWorkers.length,
        excessWorkers: activeHerdWorkers.length - limit,
        limit,
      };
    }
  } catch {
    // Non-critical — skip warning if we can't fetch sessions
  }

  if (jsonMode) {
    console.log(
      JSON.stringify(
        {
          count: spawned.length,
          backend: backendRaw,
          cwd,
          useWorktree,
          leaderSessionId,
          leaderPermissionMode: leader.permissionMode || null,
          codexPermissionMode:
            backendRaw === "codex" ? (codexPermissionModeOverride ?? inheritedCodexPermissionMode ?? null) : null,
          inheritedAskPermission: askOverride === undefined && inheritBypass ? false : null,
          defaultModel: backendRaw === "codex" && !model ? getCliDefaultModelForBackend("codex") : null,
          message: message || null,
          sessions: spawned.map((session) => buildSessionInfoJson(session, jsonOptions)),
          ...(herdWarning ? { herdWarning } : {}),
        },
        null,
        2,
      ),
    );
    return;
  }

  for (const session of spawned) {
    printSpawnedSession(session);
  }
  const trackNote = asLeader ? null : await spawnTrackNote(base, trackSpawn, spawned[0]?.repoRoot ?? undefined);
  if (trackNote) console.log(trackNote);
  if (herdWarning) {
    console.log(
      `\n\u26a0 Worker slots used: ${herdWarning.workerSlotsUsed}/${herdWarning.limit}. Please archive ${herdWarning.excessWorkers} worker session${herdWarning.excessWorkers === 1 ? "" : "s"} least likely to be reused. Reviewers and Scribes do not use worker slots, and archiving them will not free worker-slot capacity; a Scribe is never reused for quest work. Archived sessions' history remains readable via takode peek/read.`,
    );
  }
}

// ─── Rename handler ─────────────────────────────────────────────────────────

export async function handleRename(base: string, args: string[]): Promise<void> {
  const positional = args.filter((a) => !a.startsWith("--"));
  const sessionRef = positional[0];
  const name = positional.slice(1).join(" ");
  const jsonMode = args.includes("--json");
  if (!sessionRef || !name.trim()) err("Usage: takode rename <session> <name>");

  const result = (await apiPatch(base, `/sessions/${encodeURIComponent(sessionRef)}/name`, {
    name: name.trim(),
  })) as { ok: boolean; name?: string; error?: string };

  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log(
    `[${formatTime(Date.now())}] ✓ Renamed session ${formatInlineText(sessionRef)} → "${formatInlineText(result.name || name.trim())}"`,
  );
}

// ─── Interrupt handler ──────────────────────────────────────────────────────

export async function handleInterrupt(base: string, args: string[]): Promise<void> {
  const sessionRef = args.filter((a) => !a.startsWith("--"))[0];
  const jsonMode = args.includes("--json");
  if (!sessionRef) err("Usage: takode interrupt <session>");

  const mySessionId = getCallerSessionId();

  const result = (await apiPost(base, `/sessions/${encodeURIComponent(sessionRef)}/interrupt`, {
    callerSessionId: mySessionId,
  })) as { ok: boolean; sessionId?: string; error?: string };

  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log(`[${formatTime(Date.now())}] \u2713 Interrupted session ${formatInlineText(sessionRef)}`);
}

// ─── Archive handler ─────────────────────────────────────────────────────────

export async function handleArchive(base: string, args: string[]): Promise<void> {
  const sessionRef = args.filter((a) => !a.startsWith("--"))[0];
  const jsonMode = args.includes("--json");
  if (!sessionRef) err("Usage: takode archive <session>");

  const result = (await apiPost(base, `/sessions/${encodeURIComponent(sessionRef)}/archive`, {})) as {
    ok: boolean;
    error?: string;
  };

  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (result.ok) {
    console.log(`[${formatTime(Date.now())}] \u2713 Archived session ${formatInlineText(sessionRef)}`);
  } else {
    console.log(
      `[${formatTime(Date.now())}] \u2717 Failed to archive session ${formatInlineText(sessionRef)}: ${result.error || "unknown error"}`,
    );
  }
}

// ─── Herd/Unherd handlers ───────────────────────────────────────────────────

export async function handleHerd(base: string, args: string[]): Promise<void> {
  const jsonMode = args.includes("--json");
  const forceMode = args.includes("--force");
  // Parse comma/space-separated session refs (filtering out flags)
  const refs = args
    .filter((a) => !a.startsWith("--"))
    .join(",")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (refs.length === 0) err("Usage: takode herd [--force] <session1,session2,...>");

  const mySessionId = getCallerSessionId();

  const result = (await apiPost(base, `/sessions/${encodeURIComponent(mySessionId)}/herd`, {
    workerIds: refs,
    ...(forceMode ? { force: true } : {}),
  })) as HerdSessionsResponse;

  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2));
    if (result.conflicts?.length > 0 && !forceMode) {
      const suggestionRefs = result.conflicts.map((c) => c.id).join(",");
      err(
        `Herd request conflicted with existing ownership. Rerun with \`takode herd --force ${suggestionRefs}\` if takeover is intended.`,
      );
    }
    return;
  }

  if (result.herded.length > 0) {
    console.log(`[${formatTime(Date.now())}] \u2713 Herded ${result.herded.length} session(s)`);
    await Promise.all(
      result.herded.map(async (sid) => {
        try {
          const info = await fetchSessionInfo(base, sid);
          printSessionLine(info);
        } catch (err) {
          console.error(`  Failed to fetch info for ${formatInlineText(sid)}: ${err}`);
        }
      }),
    );
  }
  if (result.reassigned.length > 0) {
    for (const reassigned of result.reassigned) {
      console.log(
        `[${formatTime(Date.now())}] \u21ba Reassigned ${formatInlineText(reassigned.id)} from ${formatInlineText(reassigned.fromLeader)}`,
      );
    }
  }
  if (result.notFound.length > 0) {
    console.log(
      `[${formatTime(Date.now())}] \u2717 Not found: ${result.notFound.map((ref) => formatInlineText(ref)).join(", ")}`,
    );
  }
  if (result.conflicts?.length > 0) {
    for (const c of result.conflicts) {
      console.log(
        `[${formatTime(Date.now())}] \u2717 Conflict: ${formatInlineText(c.id)} already herded by ${formatInlineText(c.herder)}`,
      );
    }
    if (!forceMode) {
      const suggestionRefs = result.conflicts.map((c) => c.id).join(",");
      err(
        `Herd request conflicted with existing ownership. Rerun with \`takode herd --force ${suggestionRefs}\` if takeover is intended.`,
      );
    }
  }
  if (result.leaders.length > 0) {
    for (const lid of result.leaders) {
      console.log(`[${formatTime(Date.now())}] \u2717 Cannot herd leader session: ${formatInlineText(lid)}`);
    }
  }
}

export async function handleUnherd(base: string, args: string[]): Promise<void> {
  const sessionRef = args.filter((a) => !a.startsWith("--"))[0];
  const jsonMode = args.includes("--json");
  if (!sessionRef) err("Usage: takode unherd <session>");

  const mySessionId = getCallerSessionId();

  const result = (await apiDelete(
    base,
    `/sessions/${encodeURIComponent(mySessionId)}/herd/${encodeURIComponent(sessionRef)}`,
  )) as { ok: boolean; removed: boolean };

  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (result.removed) {
    console.log(`[${formatTime(Date.now())}] \u2713 Unherded session ${formatInlineText(sessionRef)}`);
  } else {
    console.log(`[${formatTime(Date.now())}] Session ${formatInlineText(sessionRef)} was not herded by you`);
  }
}

// ─── Pending/Answer handlers ────────────────────────────────────────────────

export async function handlePending(base: string, args: string[]): Promise<void> {
  const sessionRef = args.filter((a) => !a.startsWith("--"))[0];
  const jsonMode = args.includes("--json");
  if (!sessionRef) err("Usage: takode pending <session>");
  const safeSessionRef = formatInlineText(sessionRef);

  const result = (await apiGet(base, `/sessions/${encodeURIComponent(sessionRef)}/pending`)) as {
    pending: Array<{
      kind?: "permission" | "notification";
      request_id?: string;
      tool_name: string;
      timestamp: number;
      notification_id?: string;
      summary?: string;
      body?: string;
      context?: string;
      suggestedAnswers?: string[];
      msg_index?: number;
      threadKey?: string;
      questId?: string;
      questions?: Array<{
        prompt?: string;
        suggestedAnswers?: string[];
        header?: string;
        question?: string;
        options?: Array<{ label: string; description?: string }>;
      }>;
      plan?: string;
      allowedPrompts?: Array<{ tool: string; prompt: string }>;
    }>;
  };

  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (result.pending.length === 0) {
    console.log("No pending questions, needs-input prompts, or plans to answer.");
    return;
  }

  const buildAnswerTargetHint = (pendingItem: (typeof result.pending)[number]): string => {
    if (typeof pendingItem.msg_index === "number") return ` --message ${pendingItem.msg_index}`;
    if (typeof pendingItem.request_id === "string" && pendingItem.request_id)
      return ` --target ${pendingItem.request_id}`;
    if (typeof pendingItem.notification_id === "string" && pendingItem.notification_id) {
      return ` --target ${pendingItem.notification_id}`;
    }
    return "";
  };

  for (const p of result.pending) {
    const msgRef = typeof p.msg_index === "number" ? ` [msg ${p.msg_index}]` : "";
    const targetHint = buildAnswerTargetHint(p);

    if (p.kind === "notification" || p.tool_name === "takode.notify") {
      const summary = p.summary?.trim() || "Needs input";
      console.log(`\n[needs-input]${msgRef} ${formatInlineText(summary)}`);
      const context = p.context?.trim() || p.body;
      if (context) console.log(`\n${context}\n`);
      if (msgRef) {
        console.log(`\nFull message: takode read ${safeSessionRef} ${p.msg_index}`);
      }
      if (p.suggestedAnswers?.length) {
        console.log(`Suggestions: ${p.suggestedAnswers.map((answer) => formatInlineText(answer)).join(", ")}`);
      }
      for (const [index, question] of (p.questions ?? []).entries()) {
        if (!question.prompt) continue;
        console.log(`${index + 1}. ${formatInlineText(question.prompt)}`);
        if (question.suggestedAnswers?.length) {
          console.log(
            `   Suggestions: ${question.suggestedAnswers.map((answer) => formatInlineText(answer)).join(", ")}`,
          );
        }
      }
      console.log(`Answer: takode answer ${safeSessionRef}${targetHint} <response>`);
    } else if (p.tool_name === "AskUserQuestion" && p.questions) {
      for (const q of p.questions) {
        console.log(`\n[AskUserQuestion]${msgRef} ${formatInlineText(q.question ?? "")}`);
        if (q.options) {
          for (let i = 0; i < q.options.length; i++) {
            const opt = q.options[i];
            console.log(
              `  ${i + 1}. ${formatInlineText(opt.label)}${opt.description ? ` -- ${formatInlineText(opt.description)}` : ""}`,
            );
          }
        }
        if (msgRef) {
          console.log(`\nFull message: takode read ${safeSessionRef} ${p.msg_index}`);
        }
        console.log(`Answer: takode answer ${safeSessionRef}${targetHint} <option-number-or-text>`);
      }
    } else if (p.tool_name === "ExitPlanMode") {
      const planPreview = typeof p.plan === "string" ? p.plan.slice(0, TAKODE_PEEK_CONTENT_LIMIT) : "(no plan text)";
      console.log(`\n[ExitPlanMode]${msgRef} Plan approval requested`);
      console.log(formatInlineText(planPreview));
      if (typeof p.plan === "string" && p.plan.length > 500) {
        console.log("  ...(truncated)");
      }
      if (msgRef) {
        console.log(`\nFull plan: takode read ${safeSessionRef} ${p.msg_index}`);
      }
      console.log(`Approve: takode answer ${safeSessionRef}${targetHint} approve`);
      console.log(`Reject:  takode answer ${safeSessionRef}${targetHint} reject 'feedback here'`);
    }
  }
}

export async function handleAnswer(base: string, args: string[]): Promise<void> {
  const sessionRef = args[0];
  const flags = parseFlags(args.slice(1));
  assertKnownFlags(flags, new Set(["json", "message", "target", "thread", "quest", "stdin"]), ANSWER_HELP.trim());
  const jsonMode = flags.json === true;
  const targetId = typeof flags.target === "string" ? flags.target.trim() : "";
  const threadKey = typeof flags.thread === "string" ? flags.thread.trim() : "";
  const questId = typeof flags.quest === "string" ? flags.quest.trim() : "";
  if (flags.thread === true) err("--thread requires main or q-N.");
  if (flags.quest === true) err("--quest requires q-N.");
  if (threadKey && questId) err("Use either --thread or --quest, not both.");
  const msgIndexRaw = typeof flags.message === "string" ? flags.message.trim() : "";
  const msgIndex = msgIndexRaw ? Number.parseInt(msgIndexRaw, 10) : undefined;
  if (msgIndexRaw && !Number.isInteger(msgIndex)) {
    err(ANSWER_HELP.trim());
  }
  if (!sessionRef || sessionRef.startsWith("--")) {
    err(ANSWER_HELP.trim());
  }
  const responseParts: string[] = [];
  const useStdin = args.includes("--stdin");
  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json" || arg === "--stdin") continue;
    if (arg === "--message" || arg === "--target" || arg === "--thread" || arg === "--quest") {
      i++;
      continue;
    }
    if (arg.startsWith("--")) continue;
    responseParts.push(arg);
  }
  if (useStdin && responseParts.length > 0) err("Cannot combine --stdin with a positional response.");
  const response = useStdin ? await readStdinText() : responseParts.join(" ");

  if (!response) err(ANSWER_HELP.trim());

  const mySessionId = getCallerSessionId();

  const result = (await apiPost(base, `/sessions/${encodeURIComponent(sessionRef)}/answer`, {
    response,
    callerSessionId: mySessionId,
    ...(targetId ? { targetId } : {}),
    ...(msgIndex !== undefined ? { msgIndex } : {}),
    ...(threadKey ? { threadKey } : {}),
    ...(questId ? { questId } : {}),
    trackDelivery: true,
  })) as {
    ok: boolean;
    kind?: "permission" | "notification";
    tool_name: string;
    answer?: string;
    action?: string;
    feedback?: string;
    error?: string;
    delivery?: string;
    messageDelivery?: MessageDelivery;
  };
  if (result.messageDelivery) result.messageDelivery = await awaitDelivery(base, result.messageDelivery);

  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (result.kind === "notification" || result.tool_name === "takode.notify") {
    console.log(`[${formatTime(Date.now())}] \u2713 Answered needs-input prompt: "${formatInlineText(result.answer)}"`);
    if (result.messageDelivery) printDelivery("The answer", result.delivery, result.messageDelivery);
  } else if (result.tool_name === "AskUserQuestion") {
    console.log(`[${formatTime(Date.now())}] \u2713 Answered: "${formatInlineText(result.answer)}"`);
  } else if (result.tool_name === "ExitPlanMode") {
    if (result.action === "approved") {
      console.log(`[${formatTime(Date.now())}] \u2713 Plan approved`);
    } else {
      console.log(`[${formatTime(Date.now())}] \u2717 Plan rejected: ${formatInlineText(result.feedback)}`);
    }
  }
}

// ─── Search handler ──────────────────────────────────────────────────────────

export async function handleSearch(base: string, args: string[]): Promise<void> {
  const query = args
    .filter((a) => !a.startsWith("--"))
    .join(" ")
    .trim();
  if (!query) err("Usage: takode search <query> [--all] [--json]");

  const flags = parseFlags(args);
  const showAll = flags.all === true;
  const jsonMode = flags.json === true;

  const sessions = (await apiGet(base, "/takode/sessions", { auth: "optional" })) as Array<{
    sessionId: string;
    sessionNum?: number;
    name?: string;
    state: string;
    archived?: boolean;
    cwd: string;
    createdAt: number;
    lastActivityAt?: number;
    backendType?: string;
    cliConnected?: boolean;
    lastMessagePreview?: string;
    gitBranch?: string;
    isWorktree?: boolean;
    isOrchestrator?: boolean;
    isAssistant?: boolean;
    repoRoot?: string;
    taskHistory?: Array<{ title: string }>;
    keywords?: string[];
  }>;

  const params = new URLSearchParams({ q: query });
  if (!showAll) {
    params.set("includeArchived", "false");
  }
  const searchResp = (await apiGet(base, `/sessions/search?${params.toString()}`, { auth: "optional" })) as {
    query: string;
    tookMs: number;
    totalMatches: number;
    results: Array<{
      sessionId: string;
      score: number;
      matchedField: "name" | "task" | "keyword" | "branch" | "path" | "repo" | "user_message";
      matchContext: string | null;
      matchedAt: number;
      messageMatch?: {
        id?: string;
        timestamp: number;
        snippet: string;
      };
    }>;
  };

  const sessionsById = new Map(sessions.map((s) => [s.sessionId, s]));
  const fieldLabel = (field: "name" | "task" | "keyword" | "branch" | "path" | "repo" | "user_message"): string => {
    if (field === "user_message") return "message";
    return field;
  };
  const snippetFromContext = (context: string | null): string => {
    if (!context) return "";
    const m = context.match(/^[a-z_]+:\s*(.*)$/i);
    return (m?.[1] ?? context).trim();
  };

  type SearchResultRow = {
    session: (typeof sessions)[number] | undefined;
    match: (typeof searchResp.results)[number];
    matchReason: string;
    snippet: string;
    messageId: string | null;
    matchedFieldLabel: string;
  };

  const mappedResults: SearchResultRow[] = searchResp.results.map((match) => {
    const session = sessionsById.get(match.sessionId);
    const fallbackName = session?.name || "(unnamed)";
    const snippet =
      match.messageMatch?.snippet?.trim() ||
      snippetFromContext(match.matchContext) ||
      (match.matchedField === "name" ? fallbackName : "");
    const matchReason = match.matchContext || `${fieldLabel(match.matchedField)} match`;
    const messageId = match.matchedField === "user_message" ? match.messageMatch?.id || null : null;
    return {
      session,
      match,
      matchReason,
      snippet,
      messageId,
      matchedFieldLabel: fieldLabel(match.matchedField),
    };
  });

  const results = mappedResults.filter((row): row is SearchResultRow & { session: (typeof sessions)[number] } => {
    if (!row.session) return false; // Drop stale search rows that no longer map to a visible session.
    if (showAll) return true;
    return !row.session.archived && row.session.state !== "exited";
  });

  if (jsonMode) {
    console.log(
      JSON.stringify(
        results.map((r) => ({
          ...r.session,
          matchedField: r.match.matchedField,
          matchReason: r.matchReason,
          matchContext: r.match.matchContext,
          snippet: r.snippet,
          messageId: r.messageId,
          matchedAt: r.match.matchedAt,
        })),
        null,
        2,
      ),
    );
    return;
  }

  if (results.length === 0) {
    console.log(`No sessions matching "${formatInlineText(query)}".`);
    return;
  }

  console.log(`${results.length} session(s) matching "${formatInlineText(query)}":`);
  console.log("");

  for (const row of results) {
    const s = row.session;
    const num = s.sessionNum !== undefined ? `#${s.sessionNum}` : "  ";
    const name = formatInlineText(s.name || "(unnamed)");
    const status = s.cliConnected ? (s.state === "running" ? "●" : "○") : s.archived ? "⊘" : "✗";
    const activity = s.lastActivityAt ? formatRelativeTime(s.lastActivityAt) : "";
    const sessionRef = s.sessionNum != null ? String(s.sessionNum) : s.sessionId;

    console.log(`  ${num.padEnd(5)} ${status} ${name}`);
    console.log(
      `        field: ${formatInlineText(row.matchedFieldLabel)}  reason: ${formatInlineText(row.matchReason)}`,
    );
    if (row.snippet) {
      console.log(`        snippet: ${truncate(row.snippet, TAKODE_PEEK_CONTENT_LIMIT)}`);
    }
    if (row.messageId) {
      const messageId = formatInlineText(row.messageId);
      console.log(`        message id: ${messageId} (takode peek ${sessionRef} --from ${messageId})`);
    }
    if (activity) {
      console.log(`        activity: ${activity}`);
    }
    console.log("");
  }
}

// ─── Branch management commands ──────────────────────────────────────────────

export async function handleSetBase(base: string, args: string[]): Promise<void> {
  const sessionRef = args[0];
  if (!sessionRef) err("Usage: takode set-base <session> <branch> [--json]");
  const branch = args[1];
  if (branch === undefined) err("Usage: takode set-base <session> <branch> [--json]");

  const flags = parseFlags(args.slice(2));
  const jsonMode = flags.json === true;

  const result = (await apiPatch(base, `/sessions/${encodeURIComponent(sessionRef)}/diff-base`, { branch })) as {
    ok: boolean;
    diff_base_branch: string;
  };

  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log(`Diff base set to: ${result.diff_base_branch || "(default)"}`);
}

function parseNotifyCreateArgs(args: string[]): {
  jsonMode: boolean;
  summary: string | undefined;
  context?: { inline: string } | { file: string };
  answers?: string[];
  suggestedAnswers: string[];
  questions: Array<{ prompt: string; suggestedAnswers: string[] }>;
  threadKey?: string;
  questId?: string;
  noCheckpoint: boolean;
} {
  let jsonMode = false;
  let noCheckpoint = false;
  let threadKey: string | undefined;
  let questId: string | undefined;
  let context: { inline: string } | { file: string } | undefined;
  let answers: string[] | undefined;
  const suggestedAnswers: string[] = [];
  const questions: Array<{ prompt: string; suggestedAnswers: string[] }> = [];
  let currentQuestion: { prompt: string; suggestedAnswers: string[] } | null = null;
  const summaryParts: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--json") {
      jsonMode = true;
      continue;
    }
    if (arg === "--no-checkpoint") {
      noCheckpoint = true;
      continue;
    }
    if (arg === "--thread") {
      const value = args[i + 1];
      if (value === undefined || value.startsWith("--")) err("--thread requires main or q-N.");
      threadKey = value;
      i += 1;
      continue;
    }
    if (arg === "--quest") {
      const value = args[i + 1];
      if (value === undefined || value.startsWith("--")) err("--quest requires q-N.");
      questId = value;
      i += 1;
      continue;
    }
    // --body and --body-file are undocumented aliases kept for sessions launched with older instructions.
    if (arg === "--context" || arg === "--context-file" || arg === "--body" || arg === "--body-file") {
      const value = args[i + 1];
      const inline = arg === "--context" || arg === "--body";
      if (context) err("Use either --context or --context-file, once.");
      if (value === undefined || value.startsWith("--")) {
        err(
          inline
            ? `${arg} requires a value; use --context-file <path|-> for text beginning with '--'`
            : `${arg} requires a path or '-' for stdin`,
        );
      }
      context = inline ? { inline: value } : { file: value };
      i += 1;
      continue;
    }
    if (arg === "--answers") {
      const value = args[i + 1];
      if (answers) err("Use --answers once, with a comma-separated list.");
      if (value === undefined || value.startsWith("--")) err("--answers requires message IDs such as u12 or u12,u13.");
      answers = value
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean);
      i += 1;
      continue;
    }
    if (arg === "--suggest") {
      const value = args[i + 1];
      if (value === undefined || value.startsWith("--")) {
        err("Usage: takode notify needs-input <summary> --suggest <answer> [--suggest <answer>]...");
      }
      if (currentQuestion) currentQuestion.suggestedAnswers.push(value);
      else suggestedAnswers.push(value);
      i += 1;
      continue;
    }
    if (arg === "--question") {
      const value = args[i + 1];
      if (value === undefined || value.startsWith("--")) {
        err("Usage: takode notify needs-input <summary> --question <prompt> [--suggest <answer>]...");
      }
      currentQuestion = { prompt: value, suggestedAnswers: [] };
      questions.push(currentQuestion);
      i += 1;
      continue;
    }
    if (arg.startsWith("--")) {
      err(`Unknown notify option: ${arg}`);
    }
    summaryParts.push(arg);
  }
  if (questions.length > 0 && suggestedAnswers.length > 0) {
    err("Use --suggest after each --question when --question is used.");
  }
  if (threadKey && questId) err("Use either --thread or --quest, not both.");

  return {
    jsonMode,
    summary: summaryParts.length > 0 ? summaryParts.join(" ") : undefined,
    ...(context ? { context } : {}),
    ...(answers ? { answers } : {}),
    suggestedAnswers,
    questions,
    ...(threadKey ? { threadKey } : {}),
    ...(questId ? { questId } : {}),
    noCheckpoint,
  };
}

export async function handleNotify(base: string, args: string[]): Promise<void> {
  const subcommand = args[0];
  const selfId = getCallerSessionId();

  if (subcommand === "list") {
    const flags = parseFlags(args.slice(1));
    const jsonMode = flags.json === true;
    const mutedMode = flags.muted === true;
    const notifications = (await apiGet(base, `/sessions/${encodeURIComponent(selfId)}/notifications`)) as Array<{
      id: string;
      category: string;
      summary?: string;
      suggestedAnswers?: string[];
      questions?: Array<{ prompt: string; suggestedAnswers?: string[] }>;
      timestamp: number;
      messageId: string | null;
      done: boolean;
      muted?: boolean;
    }>;
    const needsInput = notifications.filter((entry) => entry.category === "needs-input");
    const result = {
      notifications: needsInput
        .filter((entry) => !entry.done && (mutedMode ? entry.muted === true : entry.muted !== true))
        .map((entry) => ({
          notificationId: Number.parseInt(entry.id.replace(/^n-/, ""), 10),
          rawNotificationId: entry.id,
          summary: entry.summary,
          ...(entry.suggestedAnswers?.length ? { suggestedAnswers: entry.suggestedAnswers } : {}),
          ...(entry.questions?.length ? { questions: entry.questions } : {}),
          timestamp: entry.timestamp,
          messageId: entry.messageId,
          muted: entry.muted === true,
        }))
        .filter((entry) => Number.isInteger(entry.notificationId))
        .sort((a, b) => a.notificationId - b.notificationId),
      resolvedCount: needsInput.filter((entry) => entry.done).length,
      mutedCount: needsInput.filter((entry) => !entry.done && entry.muted === true).length,
    } as {
      notifications: Array<{
        notificationId: number;
        rawNotificationId: string;
        summary?: string;
        suggestedAnswers?: string[];
        questions?: Array<{ prompt: string; suggestedAnswers?: string[] }>;
        timestamp: number;
        messageId: string | null;
        muted?: boolean;
      }>;
      resolvedCount: number;
      mutedCount: number;
    };
    if (jsonMode) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    if (result.notifications.length === 0) {
      const listLabel = mutedMode ? "muted unresolved" : "active unresolved";
      console.log(
        `No ${listLabel} same-session needs-input notifications. Muted: ${result.mutedCount}. Resolved: ${result.resolvedCount}.`,
      );
      return;
    }
    const listLabel = mutedMode ? "Muted unresolved" : "Active unresolved";
    console.log(
      `${listLabel} same-session needs-input notifications: ${result.notifications.length}. Muted: ${result.mutedCount}. Resolved: ${result.resolvedCount}.`,
    );
    for (const notification of result.notifications) {
      const summary = notification.summary?.trim() || "(no summary)";
      const link = callerNotificationLink(notification.rawNotificationId, summary);
      console.log(`  ${notification.notificationId}. ${link ?? formatInlineText(summary)}`);
      if (notification.suggestedAnswers?.length) {
        console.log(
          `     suggestions: ${notification.suggestedAnswers.map((answer) => formatInlineText(answer)).join(", ")}`,
        );
      }
      if (notification.questions?.length) {
        notification.questions.forEach((question, index) => {
          console.log(`     ${index + 1}. ${formatInlineText(question.prompt)}`);
          if (question.suggestedAnswers?.length) {
            console.log(
              `        suggestions: ${question.suggestedAnswers.map((answer) => formatInlineText(answer)).join(", ")}`,
            );
          }
        });
      }
    }
    return;
  }

  if (subcommand === "mute" || subcommand === "unmute") {
    const notificationArg = args.slice(1).find((arg) => !arg.startsWith("--"));
    if (!notificationArg) err(`Usage: takode notify ${subcommand} <notification-id> [--json]`);
    const notificationId = Number.parseInt(notificationArg, 10);
    if (!Number.isInteger(notificationId) || notificationId <= 0) {
      err(`Usage: takode notify ${subcommand} <notification-id> [--json]`);
    }
    const flags = parseFlags(args.slice(1));
    const jsonMode = flags.json === true;
    const result = (await apiPost(
      base,
      `/sessions/${encodeURIComponent(selfId)}/notifications/needs-input/${notificationId}/${subcommand}`,
      {},
    )) as {
      ok: boolean;
      notificationId: number;
      rawNotificationId: string;
      muted: boolean;
      changed: boolean;
    };
    if (jsonMode) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    const action = subcommand === "mute" ? "Muted" : "Unmuted";
    const already = subcommand === "mute" ? "already muted" : "already unmuted";
    console.log(
      result.changed
        ? `${action} needs-input notification ${result.notificationId}.`
        : `Needs-input notification ${result.notificationId} was ${already}.`,
    );
    return;
  }

  if (subcommand === "resolve") {
    const notificationArg = args.slice(1).find((arg) => !arg.startsWith("--"));
    if (!notificationArg) err("Usage: takode notify resolve <notification-id> [--json]");
    const notificationId = Number.parseInt(notificationArg, 10);
    if (!Number.isInteger(notificationId) || notificationId <= 0) {
      err("Usage: takode notify resolve <notification-id> [--json]");
    }
    const flags = parseFlags(args.slice(1));
    const jsonMode = flags.json === true;
    const result = (await apiPost(
      base,
      `/sessions/${encodeURIComponent(selfId)}/notifications/needs-input/${notificationId}/resolve`,
      {},
    )) as {
      ok: boolean;
      notificationId: number;
      rawNotificationId: string;
      changed: boolean;
    };
    if (jsonMode) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    if (result.changed) {
      console.log(`Resolved needs-input notification ${result.notificationId}.`);
    } else {
      console.log(`Needs-input notification ${result.notificationId} was already resolved.`);
    }
    return;
  }

  const category = subcommand;
  if (!category || (category !== "needs-input" && category !== "review" && category !== "waiting")) {
    err(`${NOTIFY_HELP.trim()}\n`);
  }
  const parsed = parseNotifyCreateArgs(args.slice(1));
  const summary = parsed.summary;
  if (!summary) {
    err("Usage: takode notify <category> <summary>\nSummary is required -- describe the status or action.");
  }
  const payload: Record<string, unknown> = { category };
  if (summary) payload.summary = summary;
  if (parsed.context) {
    if (category !== "needs-input") err("--context is only supported for needs-input notifications.");
    const contextText =
      "inline" in parsed.context
        ? parsed.context.inline
        : await readOptionTextFile(parsed.context.file, "--context-file");
    if (!contextText.trim()) err("Notification context is empty.");
    payload.context = contextText;
  }
  if (parsed.answers) {
    if (!parsed.context) err("--answers requires --context: the context is the answer.");
    payload.answers = parsed.answers;
  }
  if (parsed.noCheckpoint) {
    if (category !== "needs-input") err("--no-checkpoint is only supported for needs-input notifications.");
    payload.noCheckpoint = true;
  }
  if (parsed.threadKey) payload.threadKey = parsed.threadKey;
  if (parsed.questId) payload.questId = parsed.questId;
  if (parsed.suggestedAnswers.length > 0) payload.suggestedAnswers = parsed.suggestedAnswers;
  if (parsed.questions.length > 0) {
    payload.questions = parsed.questions.map((question) => ({
      prompt: question.prompt,
      ...(question.suggestedAnswers.length ? { suggestedAnswers: question.suggestedAnswers } : {}),
    }));
  }
  const result = (await apiPost(base, `/sessions/${encodeURIComponent(selfId)}/notify`, payload)) as {
    ok: boolean;
    category: string;
    transient?: boolean;
    anchoredMessageId: string | null;
    notificationId: number | null;
    rawNotificationId: string | null;
    reused?: boolean;
    suggestedAnswers?: string[];
    questions?: Array<{ prompt: string; suggestedAnswers?: string[] }>;
  };
  if (parsed.jsonMode) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (result.transient || category === "waiting") {
    console.log("Waiting status noted (transient)");
    return;
  }
  const notificationLabel =
    typeof result.notificationId === "number"
      ? String(result.notificationId)
      : formatInlineText(result.rawNotificationId ?? "(none)");
  const link = result.rawNotificationId ? callerNotificationLink(result.rawNotificationId, summary) : null;
  const linkSuffix = link ? `. Link: ${link}` : "";
  if (result.reused) {
    console.log(`Notification already active (${category}, id ${notificationLabel})${linkSuffix}`);
    return;
  }
  console.log(`Notification sent (${category}, id ${notificationLabel})${linkSuffix}`);
}

/** Markdown link agents can paste to refer to one of their own notifications; null without a session number. */
function callerNotificationLink(rawNotificationId: string, summary: string): string | null {
  const sessionNum = Number.parseInt(process.env.COMPANION_SESSION_NUMBER ?? "", 10);
  return Number.isInteger(sessionNum) ? formatNotificationMarkdownLink(sessionNum, rawNotificationId, summary) : null;
}

export async function handleWorkerStream(base: string, args: string[]): Promise<void> {
  const flags = parseFlags(args);
  assertKnownFlags(flags, new Set(["json", "text", "text-file"]), WORKER_STREAM_HELP.trim());
  const text = await readOptionalRichTextOption(flags, {
    inlineFlag: "text",
    fileFlag: "text-file",
    label: "Report text",
  });
  for (let index = 0; index < args.length; index += 1) {
    if (!args[index]!.startsWith("--")) err(WORKER_STREAM_HELP.trim());
    if (args[index] === "--text" || args[index] === "--text-file") index += 1;
  }

  const selfId = getCallerSessionId();
  const result = (await apiPost(
    base,
    `/sessions/${encodeURIComponent(selfId)}/worker-stream`,
    text === undefined ? {} : { text },
  )) as {
    ok: boolean;
    streamed: boolean;
    reason: string;
    msgRange?: { from: number; to: number };
    recorded?: boolean;
    queued?: boolean;
    questId?: string;
    feedbackIndex?: number;
  };
  if (flags.json === true) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (result.recorded) {
    const source = `[${result.questId} feedback #${result.feedbackIndex}](quest:${result.questId}:feedback:${result.feedbackIndex})`;
    console.log(`Worker report recorded${result.queued ? " and queued" : "; notification not queued"}: ${source}.`);
    return;
  }

  if (result.streamed) {
    const range = result.msgRange ? ` [${result.msgRange.from}]-[${result.msgRange.to}]` : "";
    console.log(`Worker stream checkpoint queued${range}.`);
    return;
  }

  const reason =
    result.reason === "not_generating"
      ? "session is not currently generating"
      : result.reason === "dispatcher_unavailable"
        ? "herd event dispatcher is unavailable"
        : "no new activity to stream";
  console.log(`No worker stream checkpoint sent: ${reason}.`);
}

export async function handlePhases(base: string, args: string[]): Promise<void> {
  const flags = parseFlags(args);
  const positional = args.filter((arg) => !arg.startsWith("--"));
  if (positional.length > 0) err(PHASES_HELP.trim());

  const result = (await apiGet(base, "/takode/quest-journey-phases")) as {
    phases: QuestJourneyPhaseCatalogEntry[];
  };

  if (flags.json === true) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log(`Quest Journey phases (${result.phases.length}):`);
  for (const phase of result.phases) {
    const aliases = phase.aliases.length > 0 ? ` aliases: ${phase.aliases.join(", ")}` : "";
    console.log(`\n${phase.id} -- ${phase.label} [${phase.sourceType}]`);
    console.log(`  role: ${phase.assigneeRole}  board: ${phase.boardState}${aliases}`);
    console.log(`  contract: ${formatInlineText(phase.contract)}`);
    console.log(`  assignee brief: ${phase.assigneeBriefDisplayPath}`);
    console.log(`  leader brief: ${phase.leaderBriefDisplayPath}`);
    console.log(`  phase metadata: ${phase.phaseJsonDisplayPath}`);
  }
}

/** A checkout's branch name, or undefined when it has none (a detached checkout reports `HEAD`). */
function namedBranch(branch: string | null | undefined): string | undefined {
  const name = branch?.trim();
  return name && name !== "HEAD" ? name : undefined;
}

/** The host id for a machine name; undefined for the coordinator's own machine, whose sessions have no host. */
async function resolveHostId(base: string, name: string): Promise<string | undefined> {
  const { hosts, local } = (await apiGet(base, "/hosts")) as {
    hosts: Array<{ id: string; name: string }>;
    local?: { name: string };
  };
  if (local?.name === name) return undefined;
  const host = hosts.find((candidate) => candidate.name === name);
  if (!host) {
    const names = [local?.name, ...hosts.map((candidate) => candidate.name)].filter(Boolean);
    err(`Unknown host: ${name}. Machines: ${names.join(", ") || "none"}.`);
  }
  return host.id;
}

/** `thread new` flags that take a value, which is not the thread's name. */
const THREAD_NEW_VALUE_FLAGS = new Set(["--topic", "--from"]);

/**
 * A leader opens a thread of its own, for something it proposes or asks that belongs to no quest or
 * thread yet, and writes there (`[thread:t-N:…]`). Filed under a topic when given. `--from` carries
 * the message that prompted it (another leader's, say) into the thread, so the thread starts with it.
 */
async function handleThreadNew(base: string, args: string[]): Promise<void> {
  const usage = 'Usage: takode thread new "<name>" [--from <index>] [--topic "<topic>"] [--json]';
  const flags = parseFlags(args);
  assertKnownFlags(flags, new Set(["json", "topic", "from"]), THREAD_HELP.trim());
  const name = args
    .filter((arg, index) => !arg.startsWith("--") && !THREAD_NEW_VALUE_FLAGS.has(args[index - 1]!))[0]
    ?.trim();
  if (!name) err(usage);
  if (flags.topic === true) err("--topic requires a topic name.");
  const from = flags.from === undefined ? undefined : Number(flags.from);
  if (from !== undefined && !(Number.isInteger(from) && from >= 0)) {
    err("--from takes the message's index in your history, as takode scan/peek/grep show it.");
  }
  const selfId = getCallerSessionId();
  const result = (await apiPost(base, "/topics/threads", {
    leader: selfId,
    name,
    ...(typeof flags.topic === "string" ? { topic: flags.topic } : {}),
  })) as { thread: { key: string; address?: string; name: string; topic?: { name: string } } };
  const key = result.thread.address ?? result.thread.key;
  const carried =
    from === undefined
      ? undefined
      : await apiPost(base, `/sessions/${encodeURIComponent(selfId)}/thread/attach`, { questId: key, message: from });
  if (flags.json === true) {
    console.log(JSON.stringify(carried ? { ...result.thread, carried } : result.thread, null, 2));
    return;
  }
  const { topic } = result.thread;
  console.log(`Started the thread "${result.thread.name}" (${key})${topic ? ` under "${topic.name}"` : ""}.`);
  if (from !== undefined) console.log(`It starts with message ${from}.`);
  console.log(
    `Write in it with [thread:${key}:A] or [thread:${key}:C]; ask with takode notify needs-input --thread ${key}.`,
  );
}
