import type { Hono } from "hono";
import { setLibrarySessionArchiver } from "../library-session-creator.js";
import { recreateWorktreeIfMissing } from "../migration.js";
import { containerManager } from "../container-manager.js";
import { getActorSessionId, getArchiveSource } from "./sessions-helpers.js";
import { broadcastSessionArchived } from "./session-lifecycle-broadcast.js";
import type { RouteContext } from "./context.js";
import { machineFor } from "../remote-host/session-machine.js";
import { loadFullHistory } from "../session-history-reader.js";

type WorktreeCleanupStatus = "pending" | "done" | "failed";
type QueuedWorktreeCleanupResult = { status: WorktreeCleanupStatus; path?: string } | undefined;
type WorktreeInitialState = {
  cwd: string;
  worktree: {
    repoRoot: string;
    defaultBranch?: string;
    diffBaseBranch: string;
  };
};

interface SessionsArchiveRoutesDeps {
  isAuxiliaryCleanupPending?: (sessionId: string) => boolean;
  authenticateCompanionCallerOptional: RouteContext["authenticateCompanionCallerOptional"];
  applyInitialSessionState: (sessionId: string, options: WorktreeInitialState) => void;
  launcher: RouteContext["launcher"];
  pathExists: RouteContext["pathExists"];
  pendingWorktreeCleanups: Map<string, Promise<void>>;
  prPoller?: RouteContext["prPoller"];
  queueArchivedWorktreeCleanup: (sessionId: string, options?: { force?: boolean }) => QueuedWorktreeCleanupResult;
  resolveId: RouteContext["resolveId"];
  sessionStore: RouteContext["sessionStore"];
  timerManager?: RouteContext["timerManager"];
  worktreeTracker: RouteContext["worktreeTracker"];
  wsBridge: RouteContext["wsBridge"];
}

export function registerSessionsArchiveRoutes(api: Hono, deps: SessionsArchiveRoutesDeps) {
  const {
    authenticateCompanionCallerOptional,
    applyInitialSessionState,
    launcher,
    pathExists,
    pendingWorktreeCleanups,
    prPoller,
    queueArchivedWorktreeCleanup,
    resolveId,
    sessionStore,
    timerManager,
    worktreeTracker,
    wsBridge,
  } = deps;

  // Shared helper: archive a single session (kill, cleanup, persist).
  // Used by both /archive and /archive-group endpoints.
  async function archiveSingleSession(id: string, actorSessionId?: string) {
    // Emit herd event before killing -- the leader needs to know a worker was archived.
    const archivedSessionInfo = launcher.getSession(id);
    const archivedRelation = {
      reviewerOf: archivedSessionInfo?.reviewerOf,
      herdedBy: archivedSessionInfo?.herdedBy,
    };
    const archivedNum = archivedSessionInfo?.sessionNum ?? launcher.getSessionNum(id);
    const attachedReviewerRelations = new Map(
      archivedNum === undefined
        ? []
        : launcher
            .listSessions()
            .filter((session) => session.reviewerOf === archivedNum && !session.archived)
            .map(
              (session) => [session.sessionId, { reviewerOf: session.reviewerOf, herdedBy: session.herdedBy }] as const,
            ),
    );
    if (archivedSessionInfo?.herdedBy) {
      wsBridge.emitTakodeEvent(
        id,
        "session_archived",
        { archive_source: getArchiveSource(actorSessionId) },
        actorSessionId,
      );
    }

    const wasArchived = archivedSessionInfo?.archived === true;
    if (!wasArchived) {
      launcher.setArchived(id, true);
    }
    try {
      await launcher.kill(id);
    } catch (error) {
      if (!wasArchived) {
        launcher.setArchived(id, false);
      }
      throw error;
    }
    if (!wasArchived) {
      broadcastSessionArchived(wsBridge, id, launcher.getSession(id)?.archivedAt, archivedRelation);
    }

    // Clean up container if any
    containerManager.removeContainer(id);

    // Stop PR polling for this session
    prPoller?.unwatch(id);

    // Retire checkout environments independently of their Git branches.
    // Auxiliary cleanup applies its explicit retention and safety rules first.
    const worktreeResult = queueArchivedWorktreeCleanup(id);
    await sessionStore.setArchived(id, true);

    // Cancel all session-scoped timers when archiving.
    if (timerManager) {
      void timerManager.cancelAllTimers(id);
    }

    // Auto-archive reviewer sessions tied to this parent.
    // Reviewer sessions are historical quality records; when the parent is
    // archived, keep the reviewer trajectory inspectable without leaving a live
    // reviewer process or a standalone active-sidebar row.
    // listSessions() returns a new array (Array.from), and kill() only mutates
    // session.state without removing from the sessions map, so iteration is safe.
    if (archivedNum !== undefined) {
      const allSessions = launcher.listSessions();
      for (const s of allSessions) {
        if (s.reviewerOf === archivedNum && !s.archived) {
          const reviewerRelation = attachedReviewerRelations.get(s.sessionId) ?? {
            reviewerOf: s.reviewerOf,
            herdedBy: s.herdedBy,
          };
          console.log(`[routes] Auto-archiving reviewer session ${s.sessionId} (reviewerOf=#${archivedNum})`);
          launcher.setArchived(s.sessionId, true);
          try {
            await launcher.kill(s.sessionId);
          } catch (error) {
            launcher.setArchived(s.sessionId, false);
            throw error;
          }
          broadcastSessionArchived(
            wsBridge,
            s.sessionId,
            launcher.getSession(s.sessionId)?.archivedAt,
            reviewerRelation,
          );
          containerManager.removeContainer(s.sessionId);
          queueArchivedWorktreeCleanup(s.sessionId);
          await sessionStore.setArchived(s.sessionId, true);
          // Emit after kill so the leader doesn't query a still-alive session
          if (reviewerRelation.herdedBy) {
            wsBridge.emitTakodeEvent(s.sessionId, "session_archived", { archive_source: "cascade" });
          }
        }
      }
    }

    // A leader's Scribe keeps only that leader's topic pages, so it goes with its leader. It is
    // archived after the leader so its last turn ending can't start a replacement for it. A Scribe
    // that fails to archive here is retried at the next server start.
    if (archivedSessionInfo?.isOrchestrator) {
      for (const s of launcher.listSessions()) {
        if (s.scribeFor !== id || s.archived) continue;
        await archiveSingleSession(s.sessionId).catch((error) =>
          console.error(`[routes] Failed to archive Scribe ${s.sessionId} of leader ${id}:`, error),
        );
      }
    }
    return worktreeResult;
  }

  setLibrarySessionArchiver((sessionId) => archiveSingleSession(sessionId));

  api.post("/sessions/:id/archive", async (c) => {
    const id = resolveId(c.req.param("id"));
    if (!id) return c.json({ error: "Session not found" }, 404);
    await c.req.json().catch(() => ({}));

    const actorId = getActorSessionId(authenticateCompanionCallerOptional(c));
    const worktreeResult = await archiveSingleSession(id, actorId);
    return c.json({
      ok: true,
      sessionId: id,
      archivedAt: launcher.getSession(id)?.archivedAt,
      worktree: worktreeResult,
    });
  });

  api.post("/sessions/:id/archive-group", async (c) => {
    const id = resolveId(c.req.param("id"));
    if (!id) return c.json({ error: "Session not found" }, 404);

    const leader = launcher.getSession(id);
    if (!leader) return c.json({ error: "Session not found" }, 404);
    if (!leader.isOrchestrator) {
      return c.json({ error: "Session is not an orchestrator" }, 400);
    }

    const actorId = getActorSessionId(authenticateCompanionCallerOptional(c));

    // Find all non-archived herded workers; the leader's Scribe is archived with the leader itself.
    const workers = launcher.getHerdedSessions(id).filter((s) => !s.archived && s.scribeFor !== id);
    const results: Array<{ sessionId: string; ok: boolean; error?: string }> = [];

    // Archive workers first, then the leader (avoids herd events to a dead leader)
    for (const w of workers) {
      try {
        await archiveSingleSession(w.sessionId, actorId);
        results.push({ sessionId: w.sessionId, ok: true });
      } catch (e) {
        results.push({
          sessionId: w.sessionId,
          ok: false,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }

    // Archive the leader itself
    try {
      await archiveSingleSession(id);
      results.push({ sessionId: id, ok: true });
    } catch (e) {
      results.push({
        sessionId: id,
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      });
    }

    const anyFailed = results.some((r) => !r.ok);
    return c.json({
      ok: !anyFailed,
      archived: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      results,
    });
  });

  api.post("/sessions/:id/unarchive", async (c) => {
    const id = resolveId(c.req.param("id"));
    if (!id) return c.json({ error: "Session not found" }, 404);
    const info = launcher.getSession(id);
    if (!info) return c.json({ error: "Session not found" }, 404);
    if (deps.isAuxiliaryCleanupPending?.(id)) {
      return c.json({ error: "Auxiliary worktree cleanup is still running" }, 409);
    }
    if (info.worktreeCleanupStatus === "pending") {
      if (pendingWorktreeCleanups.has(id)) {
        return c.json({ error: "Worktree cleanup is still running. Try unarchiving again in a few seconds." }, 409);
      }
      launcher.setWorktreeCleanupState(id, {
        status: "failed",
        error: info.worktreeCleanupError || "Cleanup was interrupted before completion.",
        startedAt: info.worktreeCleanupStartedAt,
        finishedAt: Date.now(),
      });
    }

    // The session gets a backend again: its history must be in memory, or its new turns could not be saved.
    await loadFullHistory(wsBridge, id);
    launcher.setArchived(id, false);
    launcher.issueNewSessionAuthToken(id);
    await sessionStore.setArchived(id, false);
    wsBridge.invalidateLeaderThreadTabsForSessionQuestState?.(id);

    // For worktree sessions: recreate the worktree if it was deleted during archiving
    let worktreeRecreated = false;
    if (info.isWorktree && info.repoRoot && info.branch) {
      const checkoutExists = info.hostId
        ? (await machineFor(info.hostId).stat(info.cwd)) !== null
        : await pathExists(info.cwd);
      if (!checkoutExists) {
        try {
          const result = await recreateWorktreeIfMissing(id, info, { launcher, worktreeTracker, wsBridge });
          if (result.error) {
            return c.json({ ok: false, error: `Failed to recreate worktree: ${result.error}` }, 500);
          }
          worktreeRecreated = result.recreated;
        } catch (e) {
          console.error(`[routes] Failed to recreate worktree for session ${id}:`, e);
          return c.json(
            {
              ok: false,
              error: `Failed to recreate worktree: ${e instanceof Error ? e.message : String(e)}`,
            },
            500,
          );
        }
      } else {
        // Worktree still exists — re-register tracker and bridge state
        worktreeTracker.addMapping({
          sessionId: id,
          repoRoot: info.repoRoot,
          branch: info.branch,
          actualBranch: info.actualBranch || info.branch,
          disposableBranch: info.disposableBranch,
          worktreePath: info.cwd,
          createdAt: Date.now(),
          ...(info.hostId ? { hostId: info.hostId } : {}),
        });
        applyInitialSessionState(id, {
          cwd: info.cwd,
          worktree: { repoRoot: info.repoRoot, defaultBranch: undefined, diffBaseBranch: info.branch },
        });
      }
    }

    // Auto-relaunch the CLI so the session is immediately usable; it tells the
    // agent about a recreated worktree before any other input.
    const relaunchResult = await launcher.relaunch(id);
    return c.json({ ok: true, worktreeRecreated, relaunch: relaunchResult });
  });
}
