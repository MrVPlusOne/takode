import { appendFile, mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { archiveLibrarySession, createLibrarySession } from "./library-session-creator.js";
import type { Batch, BatchItem } from "../shared/batches.js";
import { councilMemberName } from "../shared/council.js";
import { BatchManager, BATCH_SWEEP_INTERVAL_MS } from "./batch-manager.js";
import { configureBatches } from "./batch-registry.js";
import { getPauseState } from "./session-pause.js";
import { BatchStore } from "./batch-store.js";
import type { CliLauncher } from "./cli-launcher.js";
import { SERVER_GIT_CMD } from "./constants.js";
import { machineFor } from "./remote-host/session-machine.js";
import type { ResourceLeaseManager } from "./resource-lease-manager.js";
import { subagentsActiveAt } from "./bridge/turn-stall-alerts.js";
import { hasUndeliveredInput, lastReply, lastWrittenToAt, trimmedHistory } from "./batch-item-history.js";
import { councilMemberPermissions, itemPermissions } from "./batch-item-instructions.js";
import type { WsBridge } from "./ws-bridge.js";
import { sessionHasResumeSource } from "./ws-bridge-deps.js";

/**
 * Start the batch manager with the server's sessions, launcher and lease pools,
 * and check its batches every {@link BATCH_SWEEP_INTERVAL_MS}.
 */
export async function startBatchService(input: {
  wsBridge: WsBridge;
  launcher: CliLauncher;
  leases: ResourceLeaseManager;
  serverId: string;
}): Promise<BatchManager> {
  const { wsBridge, launcher } = input;
  const questStore = await import("./quest-store.js");
  const manager: BatchManager = new BatchManager({
    store: new BatchStore(input.serverId),
    questOwner: async (questId) => {
      const quest = await questStore.getQuest(questId);
      return quest?.status === "in_progress" ? quest.sessionId : null;
    },
    leaderOf: (sessionId) => launcher.getSession(sessionId)?.herdedBy,
    sessionLive: (sessionId) => {
      const info = launcher.getSession(sessionId);
      return !!info && !info.archived;
    },
    sessionNum: (sessionId) => launcher.getSessionNum(sessionId) ?? null,
    startItemSession: (batch, item) => startItemSession(wsBridge, launcher, batch, item),
    send: (sessionId, text, source, questId) => {
      // A leader (the item's prompt notices, or an owner that is itself a leader) hears in the quest's thread.
      const route =
        questId && launcher.getSession(sessionId)?.isOrchestrator ? { threadKey: questId, questId } : undefined;
      wsBridge.injectUserMessage(sessionId, text, source, undefined, route);
      // A stopped item (see stopSession) starts again for its next message, Codex ones included.
      const info = launcher.getSession(sessionId);
      if (info?.batchItem && info.state === "exited") wsBridge.onCLIRelaunchNeeded?.(sessionId);
    },
    ownerBranch: (ownerSessionId) => {
      const branch = wsBridge.getSession(ownerSessionId)?.state.git_branch;
      return branch && branch !== "HEAD" ? branch : null;
    },
    itemSessions: () =>
      launcher
        .listSessions()
        .flatMap((info) =>
          info.batchItem && !info.archived
            ? [{ sessionId: info.sessionId, batchId: info.batchItem.batchId, itemKey: info.batchItem.itemKey }]
            : [],
        ),
    sessionView: (sessionId) => {
      const info = launcher.getSession(sessionId);
      if (!info) return null;
      const session = wsBridge.getSession(sessionId);
      return {
        archived: info.archived === true,
        // A paused session takes no input, so it counts as busy: its reports wait and arrive as one.
        generating: session?.isGenerating === true || !!getPauseState(session),
        pendingPermissions: session?.pendingPermissions.size ?? 0,
        ...(session ? promptSummary(session.pendingPermissions.values()) : {}),
        processRunning: info.state !== "exited",
        queuedForSlot: input.leases.getWaitingResourceKeys(sessionId).length > 0,
        queuedInput: !!session && hasUndeliveredInput(session),
        lastProgressAt: session?.lastTurnProgressAt ?? 0,
        lastActivityAt: Math.max(
          session?.lastTurnProgressAt ?? 0,
          info.lastActivityAt ?? 0,
          session ? subagentsActiveAt(session) : 0,
        ),
        // Read only for council members, whose history has to be searched for it.
        ...(session && info.batchItem?.council
          ? {
              writtenToAt: lastWrittenToAt(session.messageHistory, (id) => !!launcher.getSession(id)),
              subagentsActiveAt: subagentsActiveAt(session),
            }
          : {}),
      };
    },
    lastReply: (sessionId) => lastReply(wsBridge.getSession(sessionId)?.messageHistory ?? []),
    hasResumeSource: (sessionId) => sessionHasResumeSource(wsBridge, sessionId),
    readCheckout: async (_item, sessionId) => {
      const info = launcher.getSession(sessionId);
      if (!info?.cwd) return null;
      const machine = machineFor(info.hostId);
      // A checkout that is gone holds nothing; an unreachable machine throws instead.
      if (!(await machine.stat(info.cwd))) return { uncommitted: 0 };
      const head = await machine.exec(`${SERVER_GIT_CMD} rev-parse HEAD`, { cwd: info.cwd, timeout: 15_000 });
      const status = await machine.exec(`${SERVER_GIT_CMD} status --porcelain`, { cwd: info.cwd, timeout: 15_000 });
      return {
        commit: head.stdout.trim(),
        uncommitted: status.stdout.split("\n").filter((line) => line.trim()).length,
      };
    },
    preserveTranscript: (sessionId, name) => preserveTranscript(launcher, sessionId, name),
    dropTranscripts,
    retireSession: async (sessionId, summary, source, discardUncommitted) => {
      const session = wsBridge.getSession(sessionId);
      if (session?.isGenerating) await wsBridge.interruptSession(sessionId, "system").catch(() => undefined);
      if (session) {
        session.messageHistory = trimmedHistory(session.messageHistory, summary, source);
        session.toolResults.clear();
        // Events kept to replay to reconnecting browsers; an archived item has no one to replay them to.
        session.eventBuffer = [];
        wsBridge.persistSessionSync(sessionId);
      }
      await archiveLibrarySession(sessionId, { keepDirtyWorktree: !discardUncommitted });
    },
    // "system": a stop by the user or a leader means something else to a council (see `stoppedByHand`).
    interrupt: (sessionId) => wsBridge.interruptSession(sessionId, "system"),
    cancelTimers: async (sessionId) => wsBridge.timerManager?.cancelAllTimers(sessionId),
    stopSession: async (sessionId) => {
      const info = launcher.getSession(sessionId);
      if (!info || info.archived || info.state === "exited") return;
      // Stopped like an idle session: nothing of it is lost, and its next message starts it again.
      info.killedByIdleManager = true;
      await launcher.kill(sessionId);
    },
    leases: input.leases,
  });
  await manager.start();
  configureBatches(manager);
  const timer = setInterval(() => void manager.sweep(), BATCH_SWEEP_INTERVAL_MS);
  timer.unref?.();
  return manager;
}

/** What an item's open prompt asks, in a line, for the messages that ask someone to answer it. */
function promptSummary(
  requests: Iterable<{ tool_name: string; description?: string; input: Record<string, unknown> }>,
) {
  const first = [...requests][0];
  if (!first) return {};
  const detail = first.description || JSON.stringify(first.input);
  const oneLine = `${first.tool_name}: ${detail}`.replace(/\s+/g, " ");
  return {
    promptTool: first.tool_name,
    promptSummary: oneLine.length > 200 ? `${oneLine.slice(0, 200)}...` : oneLine,
  };
}

/** Create an item's session the way `takode spawn` creates a worker, but herded by nobody. */
async function startItemSession(wsBridge: WsBridge, launcher: CliLauncher, batch: Batch, item: BatchItem) {
  const owner = launcher.getSession(batch.ownerSessionId);
  if (!owner) throw new Error("its owner session is gone");
  const backend = item.backend ?? batch.defaults.backend;
  const effort = item.effort ?? batch.defaults.effort;
  const model = item.model ?? batch.defaults.model;
  const worktree = batch.defaults.worktree;
  // The branch the owner was on when the batch was created; each item starts from its tip then.
  const ownerBranch = batch.defaults.baseBranch;
  if (worktree && !ownerBranch) throw new Error("the batch names no branch to start a worktree from");
  const body: Record<string, unknown> = {
    backend,
    ...(model ? { model } : {}),
    ...(effort ? { [backend === "codex" ? "codexReasoningEffort" : "claudeReasoningEffort"]: effort } : {}),
    cwd: worktree ? owner.cwd : batch.defaults.cwd,
    ...(worktree ? { useWorktree: true, branch: ownerBranch } : {}),
    ...(owner.hostId ? { hostId: owner.hostId } : {}),
    ...(batch.council ? councilMemberPermissions : itemPermissions)(
      launcher.getSession(owner.herdedBy ?? batch.leaderSessionId ?? "")?.permissionMode,
      backend,
    ),
    // Council members research on the web; Claude and Antigravity can by themselves.
    ...(batch.council && backend === "codex" ? { codexInternetAccess: true } : {}),
    noAutoName: true,
    fixedName: batch.council
      ? `Council: ${batch.name} · ${councilMemberName(batch.council, item.key)}`
      : `${batch.name} · ${item.key}`,
    ...(owner.memorySessionSpaceSlug ? { memorySessionSpaceSlug: owner.memorySessionSpaceSlug } : {}),
  };
  const { sessionId } = await createLibrarySession(body, {
    batchItem: {
      batchId: batch.id,
      batchName: batch.name,
      itemKey: item.key,
      ownerSessionId: batch.ownerSessionId,
      questId: batch.questId,
      worktree,
      ...(batch.council ? { council: true, memberName: councilMemberName(batch.council, item.key) } : {}),
    },
  });
  const info = launcher.getSession(sessionId);
  let baseCommit: string | undefined;
  if (worktree && info?.cwd) {
    const head = await machineFor(info.hostId)
      .exec(`${SERVER_GIT_CMD} rev-parse HEAD`, { cwd: info.cwd, timeout: 15_000 })
      .catch(() => null);
    baseCommit = head?.stdout.trim() || undefined;
  }
  return {
    sessionId,
    sessionNum: launcher.getSessionNum(sessionId) ?? null,
    ...(info?.hostId ? { hostId: info.hostId } : {}),
    ...(worktree && info?.actualBranch ? { branch: info.actualBranch } : {}),
    ...(baseCommit ? { baseCommit } : {}),
  };
}

/** Where the coordinator keeps batches' transcript copies, one folder per batch. */
const TRANSCRIPTS_DIR = join(homedir(), ".companion", "batches", "transcripts");

/**
 * Copy the session's full conversation, read from the machine it ran on, to the coordinator
 * (`~/.companion/batches/transcripts/<batch>/<name>.jsonl`): Claude Code deletes its own
 * transcripts after a month, and Takode data belongs on the coordinator. The copies go when
 * their batch is dropped (see `BatchManager`).
 */
async function preserveTranscript(launcher: CliLauncher, sessionId: string, name: string): Promise<string | undefined> {
  const source = await findTranscript(launcher, sessionId);
  if (!source || !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(name)) return undefined;
  const machine = machineFor(launcher.getSession(sessionId)?.hostId);
  const size = (await machine.stat(source))?.size ?? 0;
  const dest = join(TRANSCRIPTS_DIR, `${name}.jsonl`);
  await mkdir(dirname(dest), { recursive: true });
  await writeFile(dest, "");
  // In 1 MiB pieces, so a long transcript on a remote host never travels as one huge message.
  const chunks = Math.min(Math.ceil(size / TRANSCRIPT_CHUNK_BYTES), MAX_TRANSCRIPT_CHUNKS);
  for (let index = 0; index < chunks; index += 1) {
    const { stdout } = await machine.exec(
      `dd if='${source.replace(/'/g, "")}' bs=${TRANSCRIPT_CHUNK_BYTES} skip=${index} count=1 status=none | base64 -w0`,
      { cwd: "/", timeout: 30_000, maxBuffer: TRANSCRIPT_CHUNK_BYTES * 2 },
    );
    await appendFile(dest, Buffer.from(stdout.trim(), "base64"));
  }
  if (size > chunks * TRANSCRIPT_CHUNK_BYTES) {
    await appendFile(
      dest,
      `\n[Takode: transcript cut at ${chunks} MiB of ${Math.ceil(size / TRANSCRIPT_CHUNK_BYTES)} MiB]\n`,
    );
  }
  return dest;
}

/** Transcript copies travel in pieces of this size, and stop after this many pieces. */
const TRANSCRIPT_CHUNK_BYTES = 1024 * 1024;
const MAX_TRANSCRIPT_CHUNKS = 256;

/** Delete a dropped batch's transcript copies. */
async function dropTranscripts(batchId: string): Promise<void> {
  if (!/^[A-Za-z0-9._-]+$/.test(batchId)) return;
  await rm(join(TRANSCRIPTS_DIR, batchId), { recursive: true, force: true });
}

/** Where the session's backend keeps its full conversation, on the machine it ran on. */
async function findTranscript(launcher: CliLauncher, sessionId: string): Promise<string | undefined> {
  const info = launcher.getSession(sessionId);
  if (!info?.cliSessionId || !/^[A-Za-z0-9._-]+$/.test(info.cliSessionId)) return undefined;
  const id = info.cliSessionId;
  let command: string;
  if (info.backendType === "codex") {
    const home = info.codexHome
      ? `'${info.codexHome.replace(/'/g, "")}'`
      : `"$HOME/.companion/codex-home/${sessionId}"`;
    command = `ls -1d ${home}/sessions/*/*/*/*${id}*.jsonl 2>/dev/null | head -1`;
  } else if (info.backendType === "claude-sdk" || !info.backendType) {
    command = `ls -1d "$HOME"/.claude/projects/*/${id}.jsonl 2>/dev/null | head -1`;
  } else if (info.backendType === "antigravity") {
    // agy keeps each conversation under its id, the full log (with tool output) beside a shorter one.
    command = `ls -1d "$HOME"/.gemini/antigravity-cli/brain/${id}/.system_generated/logs/transcript_full.jsonl 2>/dev/null | head -1`;
  } else {
    return undefined;
  }
  const { stdout } = await machineFor(info.hostId).exec(command, { cwd: "/", timeout: 15_000 });
  return stdout.trim() || undefined;
}
