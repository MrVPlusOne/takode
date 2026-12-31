import { Hono, type Context } from "hono";
import { exec as execCb } from "node:child_process";
import { promisify } from "node:util";
import { access as accessAsync } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { CliLauncher } from "../cli-launcher.js";
import type { WsBridge } from "../ws-bridge.js";
import type { SessionStore } from "../session-store.js";
import type { WorktreeTracker } from "../worktree-tracker.js";
import type { TerminalManager } from "../terminal-manager.js";
import type { PerfTracer } from "../perf-tracer.js";
import type { FrontendAvailabilityChecker } from "../frontend-availability.js";
import type { PreparedFrontendRestart } from "../frontend-restart-preparation.js";
import type { TakodeRuntimeBuildIdentity } from "../build-identity.js";
import { GIT_CMD_TIMEOUT } from "../constants.js";
import { SERVER_TIMING_METRIC } from "../latency-log.js";
import { validateCompanionAuth } from "./auth.js";
import { createSessionsRoutes } from "./sessions.js";
import { createGitRoutes } from "./git.js";
import { createFilesystemRoutes } from "./filesystem.js";
import { createSettingsRoutes } from "./settings.js";
import { createChangelogRoutes } from "./changelog.js";
import { createGlossaryRoutes } from "./glossary.js";
import { createSessionGitStatusRoutes } from "./session-git-status.js";
import { createCodexGoalRoutes } from "./session-codex-goal-routes.js";
import { createCodexRuntimeDiagnosticsRoutes } from "./codex-runtime-diagnostics.js";
import { createTranscriptionRoutes } from "./transcription.js";
import { createTakodeRoutes } from "./takode.js";
import { createMarkdownReportRoutes } from "./markdown-reports.js";
import { createGuidedReviewRoutes } from "./guided-reviews.js";
import { createSharedDraftRoutes } from "./shared-drafts.js";
import { createArtifactRoutes } from "./artifacts.js";
import { createTopicRoutes } from "./topics.js";
import { createAssistantRoutes } from "./assistant.js";
import { createQuestRoutes } from "./quests.js";
import { createQuestOutcomeRoutes } from "./quest-outcome-routes.js";
import { createRecordingsRoutes } from "./recordings.js";
import { createSystemRoutes } from "./system.js";
import { createTimerRoutes } from "./timers.js";
import { createSessionDraftRoutes } from "./session-drafts.js";
import { createUploadRoutes } from "./uploads.js";
import { createSlackUpdateRoutes } from "./slack-updates.js";
import { createTodoRoutes } from "./todos.js";
import { createResourceLeaseRoutes } from "./resource-leases.js";
import { createBundleRoutes } from "./bundles.js";
import { createLandingQueueRoutes } from "./landing-queue.js";
import { createLandingTestRoutes } from "./landing-tests.js";
import { createHostExecRoutes } from "./host-exec.js";
import { createHostFilesRoutes } from "./host-files.js";
import { createWorkTrackRoutes } from "./work-tracks.js";
import { createBatchRoutes } from "./batches.js";
import { createCouncilRoutes } from "./councils.js";
import { createStreamRoutes } from "./streams.js";
import { createMemoryRoutes } from "./memory.js";
import { createCodexSidecarRoutes } from "./codex-sidecar.js";
import { createLogsRoutes } from "./logs.js";
import { createWebPushRoutes } from "./web-push.js";
import { createNotificationSoundRoutes } from "./notification-sounds.js";
import { createAntigravityRoutes } from "./antigravity.js";
import type { InitialModeState, RouteContext } from "./context.js";
import {
  deriveAskPermissionForMode,
  deriveUiModeForMode,
  isClaudePermissionMode,
  normalizeCodexPermissionProfile,
} from "../../shared/permission-modes.js";

// Keep legacy semantics after moving from server/routes.ts to server/routes/index.ts
const ROUTES_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const WEB_DIR = dirname(ROUTES_DIR);

const execPromise = promisify(execCb);

async function pathExists(path: string): Promise<boolean> {
  try {
    await accessAsync(path);
    return true;
  } catch {
    return false;
  }
}

/** Initial user message injected into leader/orchestrator sessions on startup.
 *  Kept minimal -- the heavy orchestration instructions live in the system prompt
 *  (built by cli-launcher.ts). This message just sets the startup behavior. */
export function buildOrchestratorSystemPrompt(backend: "claude" | "codex" | "claude-sdk" | "antigravity"): string {
  const isCodexLeader = backend === "codex";

  return (
    `[System] You are a leader session. Your job is to coordinate worker sessions through the phase-based **Quest Journey** lifecycle. Follow the Quest Journey for all task dispatch.\n\n` +
    (isCodexLeader
      ? `**Role**: Keep your own work to triage, coordination, and short spot checks. Delegate non-trivial implementation, investigation, and verification to worker sessions. ` +
        `Use the orchestration instructions already loaded in this session as your source of truth. Do not assume Claude-specific tools or files exist.\n\n`
      : `**Role**: Keep your own work lightweight and stay responsive to herd events. Delegate larger work to worker sessions. ` +
        `Use the orchestration instructions already loaded in this session as your source of truth, even if repo-local docs still mention deprecated leader reply tags like \`@to(user)\` or \`@to(self)\`.\n\n`) +
    `**Quest Journey**: Use \`takode board show\` to track each quest's current v2 state (QUEUED/PROPOSED -> WORKING, optional USER_CHECKPOINTING pause, -> MEMORY, then LANDING on a branch with a landing queue, -> removed). ` +
    `Use \`takode board advance <quest-id>\` only for non-Work boundaries such as queued dispatch or checkpoint resumption. Work -> Memory must use the guarded \`takode board work-to-memory <quest-id> --work-note <feedback-index> --commits \"sha1,sha2\"\` form for tracked changes, \`--landing-entry <entry-id>\` for a change submitted to a landing queue, or \`--no-code\` for genuine zero-git-tracked-change Work. A direct approved optional checkpoint before Memory adds \`--skip-optional-checkpoint <reason>\`; required or taken checkpoints must resume into later Work first. Use \`takode phases\` for the read-only phase catalog and exact phase brief paths.\n\n` +
    `**Key disciplines**:\n` +
    `- Visible leader messages must declare both destination and role: use \`[thread:main:C]\` / \`[thread:q-N:C]\` for commentary and \`[thread:q-N:A:u1,u2]\` (or a thread's \`t-N\`, never Main) for a self-contained answer to explicit earlier user-message IDs (\`[thread:q-N:A]\` with no IDs for a new result the user should read that nothing asked for). Shell commands remain commentary and start with \`# thread:main\` or \`# thread:q-N\`.\n` +
    `- User questions create scoped waits: keep only the affected thread, quest, or board row paused, and never answer that decision yourself. Keep independent herd events, quests, and coordination moving. Broaden the wait only for explicit safety, global orchestration, worker-slot, shared-resource, or cross-quest blockers; if the user parks one prompt and asks for unrelated work, continue when it does not depend on that answer.\n` +
    `- Be faithful to user's words. Don't embellish or add details the user didn't say. Ask follow-up questions instead of assuming.\n` +
    `- When workers or reviewers ask clarifying questions, answer from existing context when you can. Use \`takode answer <session> ...\` for pending question/plan prompts and \`needs-input\` herd events, or send a targeted follow-up message.\n` +
    `- If a worker/reviewer question exposes ambiguity you cannot resolve, ask the user with \`takode notify needs-input\`, with the decision context in \`--context-file\`, optionally with short \`--suggest <answer>\` choices for obvious answers, and do not keep advancing that quest until it is resolved.\n` +
    `- If new human feedback lands for a quest that is already on the board, immediately treat it as the new source of truth: reset the board row to the earliest valid phase for the fresh rework cycle and do not let stale completions from the older scope advance the quest.\n` +
    `- Always spawn workers with worktrees (never --no-worktree) unless the user explicitly asks.\n` +
    `- Archiving a worktree worker deletes its worktree and any uncommitted changes. Do not archive until anything worth keeping has been ported, committed, or otherwise synced.\n` +
    `- Don't echo board state as prose. \`takode board\` commands display the board with a special UI, and the user already sees the live board state in the Takode Chat UI -- don't repeat current board rows in markdown tables or summaries unless the user explicitly asks for a text summary.\n` +
    `- When a herd event leaves a board change to you (a queued quest can start, a planned checkpoint is settled), make it before composing responses. Workers enter Memory themselves, and Takode moves automatic checkpoints and Landing.\n\n` +
    `**On startup**: The core of the required leader skills (\`takode-orchestration\`, \`leader-dispatch\`, \`leader-decision-communication\`, \`confirm\`, and \`quest\`) is included ${isCodexLeader ? "in your session instructions" : "immediately after this kickoff message"}. Use that preloaded context as your source of truth and do not reread it unless checking freshness or debugging; each skill ends with the sections it left out, mostly command reference, so read a skill in full only when you need one of those. Then acknowledge you're ready and wait for the user's instructions. Do NOT automatically herd sessions or run commands until the user tells you what to do.`
  );
}

/** Non-blocking exec — runs a shell command without stalling the event loop. */
async function execAsync(command: string, cwd: string, opts?: { maxBuffer?: number }): Promise<string> {
  const { stdout } = await execPromise(command, {
    cwd,
    timeout: GIT_CMD_TIMEOUT,
    ...(opts?.maxBuffer && { maxBuffer: opts.maxBuffer }),
  });
  return stdout.trim();
}

/** Non-blocking version of execCaptureStdout — always returns stdout even on non-zero exit. */
async function execCaptureStdoutAsync(command: string, cwd: string, opts?: { maxBuffer?: number }): Promise<string> {
  try {
    const { stdout } = await execPromise(command, {
      cwd,
      timeout: GIT_CMD_TIMEOUT,
      ...(opts?.maxBuffer && { maxBuffer: opts.maxBuffer }),
    });
    return stdout.trim();
  } catch (err: unknown) {
    const maybe = err as { stdout?: string };
    if (typeof maybe.stdout === "string") return maybe.stdout.trim();
    throw err;
  }
}

function resolveInitialModeState(
  backend: "claude" | "codex" | "claude-sdk" | "antigravity",
  requestedPermissionMode: unknown,
  askPermissionRequested: boolean,
): InitialModeState {
  if (backend !== "codex") {
    const requested = typeof requestedPermissionMode === "string" ? requestedPermissionMode.trim() : "";
    if (isClaudePermissionMode(requested)) {
      return {
        permissionMode: requested,
        askPermission: deriveAskPermissionForMode("claude", requested),
        uiMode: deriveUiModeForMode("claude", requested),
      };
    }
    // Antigravity's Plan mode is its own planning style, not Takode's plan-first flow, so asking means Default there.
    const askingMode = backend === "antigravity" ? "default" : "plan";
    const permissionMode = askPermissionRequested ? askingMode : "bypassPermissions";
    return {
      permissionMode,
      askPermission: deriveAskPermissionForMode("claude", permissionMode),
      uiMode: deriveUiModeForMode("claude", permissionMode),
    };
  }

  const requested = typeof requestedPermissionMode === "string" ? requestedPermissionMode.trim() : "";
  const permissionMode = requested
    ? normalizeCodexPermissionProfile(requested)
    : askPermissionRequested
      ? "codex-default"
      : "codex-full-access";
  return {
    permissionMode,
    askPermission: deriveAskPermissionForMode("codex", permissionMode),
    uiMode: "agent",
  };
}

export function createRoutes(
  launcher: CliLauncher,
  wsBridge: WsBridge,
  sessionStore: SessionStore,
  worktreeTracker: WorktreeTracker,
  terminalManager: TerminalManager,
  prPoller?: import("../pr-poller.js").PRPoller,
  recorder?: import("../recorder.js").RecorderManager,
  cronScheduler?: import("../cron-scheduler.js").CronScheduler,
  timerManager?: import("../timer-manager.js").TimerManager,
  imageStore?: import("../image-store.js").ImageStore,
  pushoverNotifier?: import("../pushover.js").PushoverNotifier,
  options?: {
    requestRestart?: () => void;
    prepareRestart?: () => Promise<PreparedFrontendRestart>;
    /** Rejects with an actionable reason when the backend on disk could not start. */
    checkBackendStartup?: () => Promise<void>;
    /** The Git checkout the server runs from: its status in Settings, and its update before a restart. */
    serverCheckout?: import("../server-checkout.js").ServerCheckout;
    /**
     * Whether Restart Server brings `serverCheckout` up to date first (production
     * servers, unless turned off in Settings); development servers restart onto
     * their working tree as it is.
     */
    updateCheckoutOnRestart?: boolean;
    /**
     * The hosts whose node the restarted server will update right away (they
     * run another build than the one the restart loads), so their processes
     * end; Restart Server interrupts and continues their busy sessions first.
     */
    nodesUpdatedAfterRestart?: () => Promise<ReadonlySet<string>>;
    restartSupported?: boolean;
    buildIdentity?: TakodeRuntimeBuildIdentity;
    codexSidecarRegistry?: import("../codex-sidecar-auth.js").CodexSidecarRegistry;
    checkFrontendAvailability?: FrontendAvailabilityChecker;
    messageDeliveries?: import("../message-delivery-tracker.js").MessageDeliveryTracker;
    hostExec?: import("../remote-host/host-exec.js").HostExec;
    webPush?: import("../web-push.js").WebPushChannel;
    userAttention?: import("../user-attention-services.js").UserAttentionServices;
  },
  perfTracer?: PerfTracer,
  resourceLeaseManager?: import("../resource-lease-manager.js").ResourceLeaseManager,
  modelProvenanceMigrationAcknowledgementStore?: import("../model-provenance-migration-acknowledgement-store.js").ModelProvenanceMigrationAcknowledgementStore,
) {
  const api = new Hono();

  const resolveId = (raw: string): string | null => launcher.resolveSessionId(raw);

  const authenticateTakodeCaller = (c: Context, opts?: { requireOrchestrator?: boolean }) => {
    const result = validateCompanionAuth(c, launcher, resolveId, {
      required: true,
      requireOrchestrator: opts?.requireOrchestrator,
      headerLabel: "Takode",
    });
    if (result === null) {
      return { response: c.json({ error: "Missing Takode auth headers" }, 403) };
    }
    return result;
  };

  const authenticateCompanionCallerOptional = (c: Context) =>
    validateCompanionAuth(c, launcher, resolveId, {
      required: false,
      headerLabel: "Companion",
    });

  api.use("/*", async (c, next) => {
    const start = performance.now();
    await next();
    const ms = performance.now() - start;
    // Lets CLI latency tracking separate server work from transport overhead.
    c.header("Server-Timing", `${SERVER_TIMING_METRIC};dur=${ms.toFixed(1)}`);
    if (perfTracer && ms > perfTracer.httpSlowThresholdMs) {
      perfTracer.recordSlowRequest(c.req.method, c.req.path, ms);
    }
  });

  const ctx: RouteContext = {
    launcher,
    wsBridge,
    sessionStore,
    worktreeTracker,
    terminalManager,
    prPoller,
    recorder,
    cronScheduler,
    timerManager,
    resourceLeaseManager,
    modelProvenanceMigrationAcknowledgementStore,
    imageStore,
    pushoverNotifier,
    options,
    perfTracer,
    checkFrontendAvailability: options?.checkFrontendAvailability,
    resolveId,
    authenticateTakodeCaller,
    authenticateCompanionCallerOptional,
    execAsync,
    execCaptureStdoutAsync,
    pathExists,
    ROUTES_DIR,
    WEB_DIR,
    buildOrchestratorSystemPrompt,
    resolveInitialModeState,
  };

  api.route("/", createSystemRoutes(ctx));
  api.route("/", createLogsRoutes(ctx));
  api.route("/", createSessionsRoutes(ctx));
  api.route("/", createSessionGitStatusRoutes(ctx));
  api.route("/", createCodexGoalRoutes(ctx));
  api.route("/", createCodexRuntimeDiagnosticsRoutes(ctx));
  api.route("/", createTakodeRoutes(ctx));
  api.route("/", createRecordingsRoutes(ctx));
  api.route("/", createFilesystemRoutes(ctx));
  api.route("/", createMarkdownReportRoutes(ctx));
  api.route("/", createGuidedReviewRoutes(ctx));
  api.route("/", createSharedDraftRoutes(ctx));
  api.route("/", createArtifactRoutes(ctx));
  api.route("/", createTopicRoutes(ctx));
  api.route("/", createAssistantRoutes(ctx));
  api.route("/", createSettingsRoutes(ctx));
  api.route("/", createChangelogRoutes(ctx));
  api.route("/", createGlossaryRoutes());
  api.route("/", createTranscriptionRoutes(ctx));
  api.route("/", createGitRoutes(ctx));
  api.route("/", createQuestRoutes(ctx));
  api.route("/", createQuestOutcomeRoutes(ctx));
  api.route("/", createTimerRoutes(ctx));
  api.route("/", createSessionDraftRoutes(ctx));
  api.route("/", createUploadRoutes(ctx));
  api.route("/", createSlackUpdateRoutes(ctx));
  api.route("/", createTodoRoutes(ctx));
  api.route("/", createResourceLeaseRoutes(ctx));
  api.route("/", createBundleRoutes(ctx));
  api.route("/", createLandingQueueRoutes(ctx));
  api.route("/", createLandingTestRoutes(ctx));
  api.route("/", createHostExecRoutes(ctx));
  api.route("/", createHostFilesRoutes(ctx));
  api.route("/", createWorkTrackRoutes(ctx));
  api.route("/", createBatchRoutes(ctx));
  api.route("/", createCouncilRoutes(ctx));
  api.route("/", createStreamRoutes(ctx));
  api.route("/", createMemoryRoutes(ctx));
  api.route("/", createCodexSidecarRoutes(ctx));
  api.route("/", createWebPushRoutes(options?.webPush));
  api.route("/", createNotificationSoundRoutes());
  api.route("/", createAntigravityRoutes(ctx));

  return api;
}
