#!/usr/bin/env bun
/**
 * Takode CLI - cross-session orchestration commands.
 * Server-authoritative orchestration commands.
 */

// Must stay the first import: it restores the caller's working directory.
import "./caller-cwd.js";
import { handleInputTrace } from "./takode-input-trace.js";
import { handleUi } from "./takode-ui.js";
import { handleUserContent } from "./takode-user-content-commands.js";
import { handleBackup } from "./takode-backup-commands.js";
import { handlePort } from "./takode-port.js";
import { handleBoard } from "./takode-board.js";
import { trackCliLatency } from "./cli-latency.js";
import {
  apiDelete,
  apiGet,
  apiPost,
  err,
  formatInlineText,
  formatTimestampCompact,
  getBase,
  hasHelpFlag,
  stripGlobalFlags,
} from "./takode-core.js";
import { handleFileResolve } from "./takode-file-resolve.js";
import { handleActivity } from "./takode-activity.js";
import { handleArtifact } from "./takode-artifact.js";
import { handleAssistant } from "./takode-assistant.js";
import { handleYourMove } from "./takode-your-move.js";
import { handleAttention } from "./takode-attention.js";
import { handleReport } from "./takode-report.js";
import { handleReview } from "./takode-review.js";
import { handleVisual } from "./takode-visual.js";
import { handleGoal } from "./takode-goal-commands.js";
import { printCommandHelp, printUsage } from "./takode-help.js";
import { handleLease } from "./takode-lease.js";
import { handleLeaseRun } from "./takode-lease-run.js";
import { handleLatency } from "./takode-latency.js";
import { handleExport, handleGrep, handleLogs, handlePeek, handleRead, handleScan } from "./takode-message-commands.js";
import {
  handleBranch,
  handleGeminiTestKey,
  handleOpenAITestKey,
  handleRefreshBranch,
  handleSlack,
  handleTimer,
} from "./takode-misc-commands.js";
import { handleTodo } from "./takode-todo-commands.js";
import {
  handleAnswer,
  handleArchive,
  handleHerd,
  handleInterrupt,
  handlePause,
  handlePending,
  handlePhases,
  handleRename,
  handleSearch,
  handleSetBase,
  handleSpawn,
  handleThread,
  handleUnpause,
  handleUnherd,
  handleWorkerStream,
} from "./takode-orchestration-commands.js";
import { handleNotify } from "./takode-notify-command.js";
import { handleQuiet, handleUser } from "./takode-user-command.js";
import { handleSend } from "./takode-send.js";
import { handlePermission } from "./takode-permission-commands.js";
import { handleReconnect } from "./takode-reconnect.js";
import { handleWorktreeCleanup } from "./takode-worktree-cleanup.js";
import { handleWorktree } from "./takode-worktree.js";
import { handleTrack } from "./takode-track.js";
import { handleBatch } from "./takode-batch.js";
import { handleCouncil } from "./takode-council.js";
import { handleHost } from "./takode-host-commands.js";
import { handleCp } from "./takode-cp.js";
import { handleExec } from "./takode-exec.js";
import { handleRun } from "./takode-run.js";
import { handleBundle } from "./takode-bundle-commands.js";
import { handleLand } from "./takode-land.js";
import {
  handleInfo,
  handleLeaderContextResume,
  handleList,
  handleTasks,
  handleTimers,
} from "./takode-session-commands.js";

type CommandAccess = {
  requireOrchestrator?: boolean;
  allowSessionlessRead?: boolean;
};

async function ensureTakodeAccess(base: string, options?: { requireOrchestrator?: boolean }): Promise<void> {
  const me = (await apiGet(base, "/takode/me")) as { isOrchestrator?: boolean };
  if (options?.requireOrchestrator && me.isOrchestrator !== true) {
    err("takode commands require an orchestrator session.");
  }
}

const command = process.argv[2];
const allArgs = process.argv.slice(3);
// `takode exec`, `takode run` and `takode lease run` pass everything after `--` to the command untouched.
const passthroughAt =
  command === "exec" || command === "run" || (command === "lease" && allArgs[0] === "run") ? allArgs.indexOf("--") : -1;
const rawArgs = passthroughAt === -1 ? allArgs : allArgs.slice(0, passthroughAt);
const passthrough = passthroughAt === -1 ? [] : allArgs.slice(passthroughAt);
const args = stripGlobalFlags(rawArgs);
const base = getBase(rawArgs);
trackCliLatency("takode", command, args);

try {
  const commandAccess = new Map<string, CommandAccess>([
    ["list", { allowSessionlessRead: true }],
    ["search", { allowSessionlessRead: true }],
    ["activity", { allowSessionlessRead: true }],
    ["artifact", { allowSessionlessRead: true }],
    ["assistant", { allowSessionlessRead: true }],
    ["your-move", { allowSessionlessRead: true }],
    ["attention", { allowSessionlessRead: true }],
    ["user", {}],
    ["info", { allowSessionlessRead: true }],
    ["leader-context-resume", {}],
    ["file-resolve", {}],
    ["report", {}],
    // --check needs no session; publishing is authenticated by the server itself.
    ["review", { allowSessionlessRead: true }],
    ["visual", { allowSessionlessRead: true }],
    ["tasks", { allowSessionlessRead: true }],
    ["timers", {}],
    ["scan", { allowSessionlessRead: true }],
    ["peek", { allowSessionlessRead: true }],
    ["read", { allowSessionlessRead: true }],
    ["grep", { allowSessionlessRead: true }],
    ["logs", {}],
    ["input-trace", {}],
    ["ui", { allowSessionlessRead: true }],
    ["export", { allowSessionlessRead: true }],
    ["send", { requireOrchestrator: true }],
    ["reconnect", { requireOrchestrator: true }],
    ["pause", { requireOrchestrator: true }],
    ["unpause", { requireOrchestrator: true }],
    ["goal", { requireOrchestrator: true }],
    ["thread", { requireOrchestrator: true }],
    ["rename", { requireOrchestrator: true }],
    ["herd", { requireOrchestrator: true }],
    ["unherd", { requireOrchestrator: true }],
    ["interrupt", { requireOrchestrator: true }],
    ["archive", { requireOrchestrator: true }],
    ["pending", { requireOrchestrator: true }],
    ["answer", { requireOrchestrator: true }],
    ["set-base", {}],
    ["refresh-branch", {}],
    ["branch", {}],
    ["notify", {}],
    ["worker-stream", {}],
    ["phases", {}],
    ["board", {}],
    ["port", {}],
    ["timer", {}],
    ["todo", {}],
    ["lease", {}],
    ["permission", { requireOrchestrator: true }],
    ["worktree-cleanup", { requireOrchestrator: true }],
    ["worktree", {}],
    ["track", {}],
    ["batch", {}],
    ["council", {}],
    ["openai-test-key", {}],
    ["gemini-test-key", {}],
    ["exec", {}],
    ["cp", {}],
    ["run", {}],
  ]);
  if (!command || command === "-h" || command === "--help") {
    printUsage();
    process.exit(0);
  }

  if (command === "help") {
    const helpTarget = args[0];
    if (!helpTarget) {
      printUsage();
      process.exit(0);
    }
    if (!printCommandHelp(helpTarget, args.slice(1))) {
      console.error(`Unknown command: ${helpTarget}`);
      printUsage();
      process.exit(1);
    }
    process.exit(0);
  }

  const wantsHelp = hasHelpFlag(args);
  if (wantsHelp) {
    if (!printCommandHelp(command, args)) {
      console.error(`Unknown command: ${command}`);
      printUsage();
      process.exit(1);
    }
    process.exit(0);
  }
  const access = command ? commandAccess.get(command) : undefined;
  if (access && !access.allowSessionlessRead) {
    await ensureTakodeAccess(base, access);
  }

  switch (command) {
    case "input-trace":
      await handleInputTrace(base, args);
      break;
    case "ui":
      await handleUi(base, args);
      break;
    case "list":
      await handleList(base, args);
      break;
    case "search":
      await handleSearch(base, args);
      break;
    case "activity":
      await handleActivity(base, args);
      break;
    case "artifact":
      await handleArtifact(base, args);
      break;
    case "your-move":
      await handleYourMove(base, args);
      break;
    case "attention":
      await handleAttention(base, args);
      break;
    case "user":
      await handleUser(base, args);
      break;
    case "quiet":
      await handleQuiet(base, args);
      break;
    case "assistant":
      await handleAssistant(base, args);
      break;
    case "info":
      await handleInfo(base, args);
      break;
    case "leader-context-resume":
      await handleLeaderContextResume(base, args);
      break;
    case "file-resolve":
      await handleFileResolve(base, args);
      break;
    case "report":
      await handleReport(base, args);
      break;
    case "review":
      await handleReview(base, args);
      break;
    case "visual":
      await handleVisual(base, args);
      break;
    case "spawn":
      await handleSpawn(base, args);
      break;
    case "interrupt":
      await handleInterrupt(base, args);
      break;
    case "archive":
      await handleArchive(base, args);
      break;
    case "tasks":
      await handleTasks(base, args);
      break;
    case "timers":
      await handleTimers(base, args);
      break;
    case "scan":
      await handleScan(base, args);
      break;
    case "peek":
      await handlePeek(base, args);
      break;
    case "read":
      await handleRead(base, args);
      break;
    case "grep":
      await handleGrep(base, args);
      break;
    case "logs":
      await handleLogs(base, args);
      break;
    case "export":
      await handleExport(base, args);
      break;
    case "latency":
      await handleLatency(args);
      break;
    case "send":
      await handleSend(base, args);
      break;
    case "reconnect":
      await handleReconnect(base, args);
      break;
    case "pause":
      await handlePause(base, args);
      break;
    case "unpause":
      await handleUnpause(base, args);
      break;
    case "goal":
      await handleGoal(base, args);
      break;
    case "thread":
      await handleThread(base, args);
      break;
    case "rename":
      await handleRename(base, args);
      break;
    case "herd":
      await handleHerd(base, args);
      break;
    case "unherd":
      await handleUnherd(base, args);
      break;
    case "pending":
      await handlePending(base, args);
      break;
    case "answer":
      await handleAnswer(base, args);
      break;
    case "set-base":
      await handleSetBase(base, args);
      break;
    case "refresh-branch":
      await handleRefreshBranch(base, args);
      break;
    case "branch":
      await handleBranch(base, args);
      break;
    case "notify":
      await handleNotify(base, args);
      break;
    case "worker-stream":
      await handleWorkerStream(base, args);
      break;
    case "phases":
      await handlePhases(base, args);
      break;
    case "port":
      await handlePort(base, args);
      break;
    case "board":
      await handleBoard(base, args);
      break;
    case "timer":
      await handleTimer(base, args);
      break;
    case "slack":
      await handleSlack(base, args);
      break;
    case "todo":
      await handleTodo(base, args);
      break;
    case "lease":
      if (args[0] === "run") {
        await handleLeaseRun(base, [...args.slice(1), ...passthrough]);
        break;
      }
      await handleLease(args, {
        apiGet: (path) => apiGet(base, path),
        apiPost: (path, body) => apiPost(base, path, body),
        apiDelete: (path) => apiDelete(base, path),
        err,
        formatInlineText,
        formatTimestampCompact,
      });
      break;
    case "permission":
      await handlePermission(base, args);
      break;
    case "worktree-cleanup":
      await handleWorktreeCleanup(base, args);
      break;
    case "worktree":
      await handleWorktree(base, args);
      break;
    case "track":
      await handleTrack(base, args);
      break;
    case "council":
      await handleCouncil(base, args);
      break;
    case "batch":
      await handleBatch(base, args);
      break;
    case "host":
      await handleHost(base, args);
      break;
    case "exec":
      await handleExec(base, [...args, ...passthrough]);
      break;
    case "cp":
      await handleCp(base, args);
      break;
    case "run":
      await handleRun(base, [...args, ...passthrough]);
      break;
    case "bundle":
      await handleBundle(base, args);
      break;
    case "user-content":
      await handleUserContent(base, args);
      break;
    case "backup":
      await handleBackup(base, args);
      break;
    case "land":
      await handleLand(base, args);
      break;
    case "openai-test-key":
      await handleOpenAITestKey(base, args);
      break;
    case "gemini-test-key":
      await handleGeminiTestKey(base, args);
      break;
    default:
      console.error(`Unknown command: ${command}`);
      printUsage();
      process.exit(1);
  }
  // Commands that report a failure without throwing set process.exitCode.
  process.exit();
} catch (e) {
  const message = e instanceof Error ? e.message : String(e);
  if (message.includes("ECONNREFUSED") || message.includes("fetch failed")) {
    console.error(JSON.stringify({ error: "Cannot connect to Companion server. Is it running?" }));
  } else {
    console.error(JSON.stringify({ error: message }));
  }
  process.exit(1);
}
