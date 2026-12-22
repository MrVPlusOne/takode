import type { Hono } from "hono";
import {
  refreshGitInfoPublic as refreshGitInfoPublicController,
  setDiffBaseBranch as setDiffBaseBranchController,
} from "../bridge/session-git-state.js";
import type { RouteContext } from "./context.js";

/** Branch routes agents call for their own session: refresh git info, read it, set the diff base. */
export function registerTakodeBranchRoutes(api: Hono, ctx: RouteContext): void {
  const { wsBridge, authenticateTakodeCaller, resolveId } = ctx;
  const bridgeAny = wsBridge as any;
  const getSessionGitDeps = () => bridgeAny.getSessionGitStateDeps?.();
  const setDiffBaseBranch = (sessionId: string, branch: string): boolean => {
    const session = wsBridge.getSession(sessionId);
    const deps = getSessionGitDeps();
    if (session && deps) {
      setDiffBaseBranchController(session as any, branch, deps);
      return true;
    }
    return bridgeAny.setDiffBaseBranch?.(sessionId, branch) ?? false;
  };
  const refreshGitInfoPublic = async (
    sessionId: string,
    options: { broadcastUpdate?: boolean; notifyPoller?: boolean; force?: boolean } = {},
  ): Promise<boolean> => {
    const session = wsBridge.getSession(sessionId);
    const deps = getSessionGitDeps();
    if (session && deps) {
      await refreshGitInfoPublicController(session as any, deps, options);
      return true;
    }
    return (await bridgeAny.refreshGitInfoPublic?.(sessionId, options)) ?? false;
  };

  // ─── Branch management ─────────────────────────────────────────────

  /**
   * Trigger a git info refresh for the caller's own session.
   * Agents call this after git checkout / branch / rebase so the server
   * picks up the new HEAD and recomputes ahead/behind stats.
   */
  api.post("/sessions/:id/refresh-branch", async (c) => {
    const auth = authenticateTakodeCaller(c);
    if ("response" in auth) return auth.response;

    const id = resolveId(c.req.param("id"));
    if (!id) return c.json({ error: "Session not found" }, 404);

    const session = wsBridge.getSession(id);
    if (!session) return c.json({ error: "Session not found in bridge" }, 404);

    await refreshGitInfoPublic(id, { broadcastUpdate: true, notifyPoller: true, force: true });

    const state = wsBridge.getSession(id)?.state;
    return c.json({
      ok: true,
      gitBranch: state?.git_branch || null,
      gitDefaultBranch: state?.git_default_branch || null,
      diffBaseBranch: state?.diff_base_branch || null,
      gitAhead: state?.git_ahead || 0,
      gitBehind: state?.git_behind || 0,
    });
  });

  /**
   * Get branch info for the caller's session.
   * Returns current branch, base branch, default branch, HEAD SHA, and ahead/behind counts.
   */
  api.get("/sessions/:id/branch/status", async (c) => {
    const auth = authenticateTakodeCaller(c);
    if ("response" in auth) return auth.response;

    const id = resolveId(c.req.param("id"));
    if (!id) return c.json({ error: "Session not found" }, 404);

    const session = wsBridge.getSession(id);
    if (!session) return c.json({ error: "Session not found in bridge" }, 404);

    const state = session.state;
    return c.json({
      ok: true,
      gitBranch: state.git_branch || null,
      diffBaseBranch: state.diff_base_branch || null,
      gitDefaultBranch: state.git_default_branch || null,
      gitHeadSha: state.git_head_sha || null,
      gitAhead: state.git_ahead || 0,
      gitBehind: state.git_behind || 0,
      totalLinesAdded: state.total_lines_added || 0,
      totalLinesRemoved: state.total_lines_removed || 0,
      diffStatsSkippedReason: state.diff_stats_skipped_reason || null,
      gitStatusRefreshedAt: state.git_status_refreshed_at || null,
      gitStatusRefreshError: state.git_status_refresh_error || null,
      isWorktree: state.is_worktree || false,
    });
  });

  /**
   * Set the diff base branch for the caller's session.
   * This is the same operation as changing it in the DiffPanel UI.
   */
  api.post("/sessions/:id/branch/set-base", async (c) => {
    const auth = authenticateTakodeCaller(c);
    if ("response" in auth) return auth.response;

    const id = resolveId(c.req.param("id"));
    if (!id) return c.json({ error: "Session not found" }, 404);

    const session = wsBridge.getSession(id);
    if (!session) return c.json({ error: "Session not found in bridge" }, 404);

    const body = await c.req.json<{ branch?: string }>().catch(() => ({}) as { branch?: string });
    const branch = body.branch?.trim();
    if (!branch) return c.json({ error: "Missing 'branch' parameter" }, 400);
    if (branch.length > 255) return c.json({ error: "Branch name too long (max 255)" }, 400);

    const success = setDiffBaseBranch(id, branch);
    if (!success) return c.json({ error: "Failed to set base branch" }, 500);

    const state = wsBridge.getSession(id)?.state;
    return c.json({
      ok: true,
      diffBaseBranch: state?.diff_base_branch || null,
      gitBranch: state?.git_branch || null,
      gitAhead: state?.git_ahead || 0,
      gitBehind: state?.git_behind || 0,
    });
  });
}
