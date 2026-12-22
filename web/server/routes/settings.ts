import { isSidebarViewMode, normalizeSidebarViewMode } from "../../shared/sidebar-view-mode.js";
import { isScenicBackground, normalizeScenicBackground } from "../../shared/scenic-background.js";
import { parseDiagnosticsSettings } from "../../shared/diagnostics-settings.js";
import { Hono, type Context } from "hono";
import { exec as execCb } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { resolveBinary, getEnrichedPath } from "../path-resolver.js";
import type { RestartPrepOperationSnapshot, RestartPrepSessionSummary } from "../herd-event-dispatcher.js";
import {
  buildRestartContinuationPlan,
  clearRestartContinuationPlan,
  saveHostUpdateRequest,
  saveRestartContinuationPlan,
  type RestartContinuationTarget,
} from "../restart-continuation-store.js";
import {
  getSettings,
  updateSettings,
  getServerName,
  setServerName,
  getServerId,
  getClaudeUserDefaultModel,
  getCodexUserDefaultModel,
  QUESTMASTER_COMPACT_SORT_COLUMNS,
  DEFAULT_QUESTMASTER_COMPACT_SORT,
  type NamerConfig,
  type TranscriptionConfig,
  type SttModel,
  type EditorConfig,
  type EnhancementMode,
  type QuestmasterCompactSort,
  type QuestmasterCompactSortColumn,
} from "../settings-manager.js";
import {
  DEFAULT_SHORTCUT_SETTINGS,
  parseShortcutSettings,
  type ShortcutSettings,
} from "../../shared/shortcut-settings.js";
import { normalizeGptTranscribeLanguageHints } from "../../shared/transcription-language-hints.js";
import { DEFAULT_PUSHOVER_EVENT_FILTERS, type PushoverEventFilters } from "../pushover.js";
import {
  applyNeedsInputReminderPatch,
  normalizeNeedsInputReminderSettings,
  type NeedsInputReminderSettings,
} from "../../shared/needs-input-reminder-settings.js";
import { createLogger, getLogPath } from "../server-logger.js";
import { COMPANION_SESSION_ID_HEADER } from "./auth.js";
import type { RouteContext } from "./context.js";
import {
  FALLBACK_LEADER_PROFILE_PORTRAIT,
  LEADER_PROFILE_POOLS,
  LEADER_PROFILE_PORTRAITS,
  normalizeLeaderProfileCollapsedPools,
  normalizeLeaderProfilePoolSettings,
} from "../../shared/leader-profile-portraits.js";
import {
  MAX_CHAT_MESSAGE_LINE_HEIGHT,
  MIN_CHAT_MESSAGE_LINE_HEIGHT,
  isValidChatMessageLineHeight,
  normalizeChatMessageLineHeight,
} from "../../shared/chat-display-settings.js";
import { isSendKeyScheme, normalizeSendKeyScheme } from "../../shared/send-key-scheme.js";
import {
  isTypingEffect,
  isTypingThrow,
  normalizeTypingEffect,
  normalizeTypingThrows,
} from "../../shared/typing-effect.js";
import { normalizeRemindLaterUnit } from "../../shared/remind-later-unit.js";
import {
  CLAUDE_1M_CONTEXT_TOKENS,
  DEFAULT_SESSION_DEFAULTS,
  isSupportedClaudeDefaultMaxContext,
  normalizeSessionDefaults,
} from "../../shared/session-defaults.js";
import { normalizeCodexLeaderCompactionMode } from "../../shared/codex-leader-compaction-mode.js";
import {
  MAX_WORKER_SLOT_LIMIT,
  isValidWorkerSlotLimit,
  normalizeWorkerSlotLimits,
} from "../../shared/takode-constants.js";
import { getCachedCodexModelCatalog } from "../codex-model-catalog.js";
import { processHostOf } from "../remote-host/host-registry.js";
import type { ServerChangeList, ServerChanges, ServerCheckout, ServerCheckoutUpdate } from "../server-checkout.js";
import {
  checkoutUpdateBlocker,
  RESTART_UPDATES_CHECKOUT_LABEL,
  type ServerCheckoutRestartMode,
} from "../server-checkout-policy.js";
import * as questStore from "../quest-store.js";
import type { QuestmasterTask } from "../quest-types.js";
import { deliverQuestSkill } from "../quest-skill-delivery.js";
import { canonicalTimeZone, serverDefaultTimeZone, timeZoneInEffect } from "../server-time-zone.js";
import {
  findCodexReasoningEffortSupportIssue,
  formatCodexReasoningEffortSupportIssue,
} from "../../shared/codex-reasoning-effort.js";
import { getAssistantService } from "./assistant.js";
import {
  MAX_ASSISTANT_CONTEXT_LIMIT_TOKENS,
  MIN_ASSISTANT_CONTEXT_LIMIT_TOKENS,
  normalizeAssistantContextLimit,
} from "../../shared/assistant-context-limit.js";

const restartLog = createLogger("server-restart");
const NO_HOSTS: ReadonlySet<string> = new Set();

/** Voice keys kept only while set: the agents' OpenAI test key, the Gemini key and the agents' Gemini test key. */
const OPTIONAL_VOICE_KEYS = ["testApiKey", "geminiApiKey", "geminiTestApiKey"] as const;

export function createSettingsRoutes(ctx: RouteContext) {
  const api = new Hono();
  const { launcher, wsBridge, sessionStore, options, pushoverNotifier } = ctx;
  const execPromise = promisify(execCb);
  const restartPrepTimeoutMs = Number(process.env.COMPANION_RESTART_PREP_TIMEOUT_MS || "8000");
  const restartPrepMaxInterruptAttempts = readPositiveIntEnv("COMPANION_RESTART_PREP_MAX_INTERRUPT_ATTEMPTS", 3);
  const restartPrepRetryDelayMs = readNonNegativeIntEnv("COMPANION_RESTART_PREP_RETRY_DELAY_MS", 100);
  let restartRequestInFlight = false;

  interface RestartBlockingSession {
    sessionId: string;
    label: string;
    herdedBy: string | null;
    reasons: string[];
    originalIndex: number;
  }

  interface RestartPrepResult {
    ok: boolean;
    operationId: string | null;
    mode: "standalone" | "restart";
    restartRequested: boolean;
    timedOut: boolean;
    retryAttempts: RestartPrepAttemptResult[];
    interrupted: Array<{ sessionId: string; label: string; reasons: string[] }>;
    skipped: Array<{ sessionId: string; label: string; reasons: string[]; detail: string }>;
    failures: Array<{ sessionId: string; label: string; reasons: string[]; detail: string }>;
    fallbacks: Array<{
      sessionId: string;
      label: string;
      reasons: string[];
      detail: string;
      diagnostics?: Record<string, string | number | boolean | null>;
    }>;
    protectedLeaders: RestartPrepSessionSummary[];
    unresolvedBlockers: Array<{ sessionId: string; label: string; reasons: string[]; detail?: string }>;
    herdDelivery: {
      suppressed: number;
      held: number;
      trackingActive: boolean;
      countsFinal: boolean;
      detail?: string;
    };
  }

  interface RestartPrepAttemptResult {
    attempt: number;
    interrupted: RestartPrepResult["interrupted"];
    skipped: RestartPrepResult["skipped"];
    failures: RestartPrepResult["failures"];
    remainingBlockers: RestartPrepResult["unresolvedBlockers"];
    timedOut: boolean;
  }

  interface RestartPrepCoordinator {
    beginRestartPrepOperation: (options: {
      operationId: string;
      mode: "standalone" | "restart";
      targetSessions: RestartPrepSessionSummary[];
      protectedLeaders: RestartPrepSessionSummary[];
      timeoutMs: number;
      suppressionTtlMs?: number;
    }) => RestartPrepOperationSnapshot;
    updateRestartPrepUnresolvedBlockers: (operationId: string, blockers: RestartPrepSessionSummary[]) => void;
    getRestartPrepOperationSnapshot: (operationId: string) => RestartPrepOperationSnapshot | null;
  }

  /**
   * The sessions a restart must interrupt first. `updatedNodes` are the hosts
   * whose node the restarted server updates right away, ending its processes.
   */
  function getRestartBlockingSessions(updatedNodes: ReadonlySet<string> = NO_HOSTS): RestartBlockingSession[] {
    return launcher.listSessions().flatMap((sessionInfo, originalIndex) => {
      if (sessionInfo.state === "exited") return [];
      // Its host's node (or this machine's) keeps the process running through
      // the restart, and the next server takes it over, unless it updates that
      // node first: then the session is interrupted and continued like one
      // without a node, rather than cut off by the update. An Antigravity process is
      // never taken over (see `HostTakeovers.hostOnline`), so it is interrupted too.
      const nodeHost = processHostOf(sessionInfo);
      if (nodeHost && !updatedNodes.has(nodeHost) && sessionInfo.backendType !== "antigravity") return [];
      const bridgeSession = wsBridge.getSession(sessionInfo.sessionId);
      if (!bridgeSession) return [];

      const reasons: string[] = [];
      if (bridgeSession.isGenerating) reasons.push("running");
      const pendingPermissionCount = bridgeSession.pendingPermissions.size;
      if (pendingPermissionCount > 0) {
        reasons.push(
          pendingPermissionCount === 1 ? "1 pending permission" : `${pendingPermissionCount} pending permissions`,
        );
      }
      if (reasons.length === 0) return [];

      const sessionNum =
        typeof launcher.getSessionNum === "function" ? launcher.getSessionNum(sessionInfo.sessionId) : null;
      const label = sessionInfo.name || (sessionNum != null ? `#${sessionNum}` : sessionInfo.sessionId.slice(0, 8));
      return [
        {
          sessionId: sessionInfo.sessionId,
          label,
          herdedBy: sessionInfo.herdedBy ?? null,
          reasons,
          originalIndex,
        },
      ];
    });
  }

  function sortInterruptSessionsByDependency(blockers: RestartBlockingSession[]): RestartBlockingSession[] {
    const blockerById = new Map(blockers.map((blocker) => [blocker.sessionId, blocker]));
    const depthMemo = new Map<string, number>();

    const getDepth = (sessionId: string): number => {
      const cached = depthMemo.get(sessionId);
      if (cached !== undefined) return cached;

      let depth = 0;
      const seen = new Set<string>([sessionId]);
      let parentId = blockerById.get(sessionId)?.herdedBy ?? null;
      while (parentId) {
        const parent = blockerById.get(parentId);
        if (!parent || seen.has(parentId)) break;
        seen.add(parentId);
        depth += 1;
        parentId = parent.herdedBy;
      }
      depthMemo.set(sessionId, depth);
      return depth;
    };

    return [...blockers].sort((left, right) => {
      const depthDiff = getDepth(right.sessionId) - getDepth(left.sessionId);
      if (depthDiff !== 0) return depthDiff;
      return left.originalIndex - right.originalIndex;
    });
  }

  function getRestartPrepCoordinator(): RestartPrepCoordinator | null {
    return (
      ((wsBridge as unknown as { herdEventDispatcher?: unknown }).herdEventDispatcher as RestartPrepCoordinator) ?? null
    );
  }

  function summarizeSession(sessionId: string, fallbackLabel?: string): RestartPrepSessionSummary {
    const sessionInfo = launcher.getSession(sessionId);
    const sessionNum = typeof launcher.getSessionNum === "function" ? launcher.getSessionNum(sessionId) : null;
    return {
      sessionId,
      label: sessionInfo?.name || fallbackLabel || (sessionNum != null ? `#${sessionNum}` : sessionId.slice(0, 8)),
    };
  }

  function getProtectedLeaders(blockers: RestartBlockingSession[]): RestartPrepSessionSummary[] {
    const protectedById = new Map<string, RestartPrepSessionSummary>();
    const launcherSessions = new Map(
      launcher.listSessions().map((sessionInfo) => [sessionInfo.sessionId, sessionInfo]),
    );

    for (const blocker of blockers) {
      const blockerInfo = launcherSessions.get(blocker.sessionId);
      if (blockerInfo?.isOrchestrator) {
        protectedById.set(blocker.sessionId, summarizeSession(blocker.sessionId, blocker.label));
      }

      const seen = new Set<string>([blocker.sessionId]);
      let leaderId = blocker.herdedBy;
      while (leaderId && !seen.has(leaderId)) {
        seen.add(leaderId);
        protectedById.set(leaderId, summarizeSession(leaderId));
        leaderId = launcherSessions.get(leaderId)?.herdedBy ?? null;
      }
    }

    return [...protectedById.values()];
  }

  function blockerToResultItem(blocker: RestartBlockingSession): {
    sessionId: string;
    label: string;
    reasons: string[];
    detail?: string;
  } {
    const permissionReason = blocker.reasons.find((reason) => reason.includes("pending permission"));
    return {
      sessionId: blocker.sessionId,
      label: blocker.label,
      reasons: blocker.reasons,
      ...(permissionReason
        ? {
            detail:
              "Pending permission blockers remain unresolved until the backend reports cancellation or resolution.",
          }
        : {}),
    };
  }

  function snapshotHerdDelivery(operationId: string | null): RestartPrepResult["herdDelivery"] {
    if (!operationId) {
      return {
        suppressed: 0,
        held: 0,
        trackingActive: false,
        countsFinal: true,
        detail: "No restart-prep herd delivery operation was created.",
      };
    }
    const snapshot = getRestartPrepCoordinator()?.getRestartPrepOperationSnapshot(operationId);
    if (!snapshot) {
      return {
        suppressed: 0,
        held: 0,
        trackingActive: false,
        countsFinal: true,
        detail: "Restart-prep herd delivery tracking is no longer active.",
      };
    }
    return {
      suppressed: snapshot.suppressedHerdEvents,
      held: snapshot.heldHerdEvents,
      trackingActive: true,
      countsFinal: false,
      detail:
        "Restart-prep herd delivery tracking is active. Counts are current as of this response and may increase as worker events settle.",
    };
  }

  function beginRestartPrepOperation(
    blockers: RestartBlockingSession[],
    mode: "standalone" | "restart",
    timeoutMs: number,
  ): string | null {
    if (blockers.length === 0) return null;
    const coordinator = getRestartPrepCoordinator();
    if (!coordinator) return null;

    const operationId = randomUUID();
    coordinator.beginRestartPrepOperation({
      operationId,
      mode,
      targetSessions: blockers.map((blocker) => ({ sessionId: blocker.sessionId, label: blocker.label })),
      protectedLeaders: getProtectedLeaders(blockers),
      timeoutMs,
    });
    return operationId;
  }

  async function interruptRestartBlockers(
    blockers: RestartBlockingSession[],
    operationId: string | null,
  ): Promise<Pick<RestartPrepResult, "interrupted" | "skipped" | "failures">> {
    const interrupted: RestartPrepResult["interrupted"] = [];
    const skipped: RestartPrepResult["skipped"] = [];
    const failures: RestartPrepResult["failures"] = [];

    for (const blocker of sortInterruptSessionsByDependency(blockers)) {
      try {
        const routed = await wsBridge.interruptSession(
          blocker.sessionId,
          "user",
          operationId ? { interruptOrigin: "restart_prep", restartPrepOperationId: operationId } : undefined,
        );
        if (!routed) {
          skipped.push({
            sessionId: blocker.sessionId,
            label: blocker.label,
            reasons: blocker.reasons,
            detail: "Session was no longer loaded when interrupts were dispatched.",
          });
          continue;
        }
        interrupted.push({
          sessionId: blocker.sessionId,
          label: blocker.label,
          reasons: blocker.reasons,
        });
      } catch (error) {
        failures.push({
          sessionId: blocker.sessionId,
          label: blocker.label,
          reasons: blocker.reasons,
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return { interrupted, skipped, failures };
  }

  async function waitForRestartReadiness(
    timeoutMs: number,
    updatedNodes: ReadonlySet<string> = NO_HOSTS,
  ): Promise<{ timedOut: boolean; blockers: RestartBlockingSession[] }> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const blockers = getRestartBlockingSessions(updatedNodes);
      if (blockers.length === 0) return { timedOut: false, blockers: [] };
      await sleep(Math.min(100, Math.max(1, deadline - Date.now())));
    }
    const blockers = getRestartBlockingSessions(updatedNodes);
    return { timedOut: blockers.length > 0, blockers };
  }

  async function runRestartPrepAttempts(
    initialBlockers: RestartBlockingSession[],
    operationId: string | null,
    timeoutMs: number,
    updatedNodes: ReadonlySet<string> = NO_HOSTS,
  ): Promise<{
    interrupted: RestartPrepResult["interrupted"];
    skipped: RestartPrepResult["skipped"];
    failures: RestartPrepResult["failures"];
    retryAttempts: RestartPrepAttemptResult[];
    timedOut: boolean;
    blockers: RestartBlockingSession[];
  }> {
    let blockers = initialBlockers;
    let timedOut = false;
    const interrupted = new Map<string, RestartPrepResult["interrupted"][number]>();
    const skipped = new Map<string, RestartPrepResult["skipped"][number]>();
    let latestFailures: RestartPrepResult["failures"] = [];
    const retryAttempts: RestartPrepAttemptResult[] = [];
    const attemptWaitMs = Math.max(1, Math.floor(timeoutMs / restartPrepMaxInterruptAttempts));

    for (let attempt = 1; attempt <= restartPrepMaxInterruptAttempts && blockers.length > 0; attempt++) {
      const result = await interruptRestartBlockers(blockers, operationId);
      for (const item of result.interrupted) interrupted.set(item.sessionId, item);
      for (const item of result.skipped) skipped.set(`${item.sessionId}:${item.detail}`, item);
      latestFailures = result.failures;

      const readiness = await waitForRestartReadiness(attemptWaitMs, updatedNodes);
      timedOut ||= readiness.timedOut;
      blockers = readiness.blockers;
      retryAttempts.push({
        attempt,
        ...result,
        remainingBlockers: blockers.map(blockerToResultItem),
        timedOut: readiness.timedOut,
      });

      if (blockers.length === 0 || !blockers.some((blocker) => blocker.reasons.includes("running"))) break;
      if (attempt < restartPrepMaxInterruptAttempts && restartPrepRetryDelayMs > 0) {
        await sleep(restartPrepRetryDelayMs);
      }
    }

    return {
      interrupted: [...interrupted.values()],
      skipped: [...skipped.values()],
      failures: blockers.length > 0 ? latestFailures : [],
      retryAttempts,
      timedOut,
      blockers,
    };
  }

  async function applyCodexRestartPrepFallbacks(
    blockers: RestartBlockingSession[],
    operationId: string | null,
  ): Promise<{ fallbacks: RestartPrepResult["fallbacks"]; failures: RestartPrepResult["failures"] }> {
    const fallbacks: RestartPrepResult["fallbacks"] = [];
    const failures: RestartPrepResult["failures"] = [];
    const recover = (
      wsBridge as unknown as {
        recoverCodexRestartPrepBlocker?: (
          sessionId: string,
          options?: { restartPrepOperationId?: string | null },
        ) => Promise<{
          ok: boolean;
          detail: string;
          diagnostics?: Record<string, string | number | boolean | null>;
        }>;
      }
    ).recoverCodexRestartPrepBlocker;
    if (!recover) return { fallbacks, failures };

    for (const blocker of sortInterruptSessionsByDependency(blockers)) {
      if (!blocker.reasons.includes("running")) continue;
      const session = wsBridge.getSession(blocker.sessionId);
      if (session?.backendType !== "codex") continue;
      const outcome = await recover.call(wsBridge, blocker.sessionId, { restartPrepOperationId: operationId });
      const item = {
        sessionId: blocker.sessionId,
        label: blocker.label,
        reasons: blocker.reasons,
        detail: outcome.detail,
        ...(outcome.diagnostics ? { diagnostics: outcome.diagnostics } : {}),
      };
      if (outcome.ok) fallbacks.push(item);
      else failures.push(item);
    }
    return { fallbacks, failures };
  }

  function buildRestartPrepResult(options: {
    mode: "standalone" | "restart";
    operationId: string | null;
    restartRequested: boolean;
    timedOut: boolean;
    interrupted: RestartPrepResult["interrupted"];
    skipped: RestartPrepResult["skipped"];
    failures: RestartPrepResult["failures"];
    fallbacks?: RestartPrepResult["fallbacks"];
    retryAttempts?: RestartPrepAttemptResult[];
    protectedLeaders: RestartPrepSessionSummary[];
    unresolvedBlockers: RestartBlockingSession[];
  }): RestartPrepResult {
    const unresolvedBlockers = options.unresolvedBlockers.map(blockerToResultItem);
    if (options.operationId) {
      getRestartPrepCoordinator()?.updateRestartPrepUnresolvedBlockers(options.operationId, unresolvedBlockers);
    }
    return {
      ok: options.failures.length === 0 && unresolvedBlockers.length === 0,
      operationId: options.operationId,
      mode: options.mode,
      restartRequested: options.restartRequested,
      timedOut: options.timedOut,
      retryAttempts: options.retryAttempts ?? [],
      interrupted: options.interrupted,
      skipped: options.skipped,
      failures: options.failures,
      fallbacks: options.fallbacks ?? [],
      protectedLeaders: options.protectedLeaders,
      unresolvedBlockers,
      herdDelivery: snapshotHerdDelivery(options.operationId),
    };
  }

  async function queueRestartContinuations(options: {
    operationId: string | null;
    interrupted: RestartPrepResult["interrupted"];
    excludeSessionIds?: Set<string>;
  }): Promise<{ ok: true; queued: boolean } | { ok: false; error: string }> {
    if (!options.operationId) return { ok: true, queued: false };

    const sessions: RestartContinuationTarget[] = options.interrupted
      .filter((item) => item.reasons.includes("running"))
      .filter((item) => !options.excludeSessionIds?.has(item.sessionId))
      .map((item) => ({ sessionId: item.sessionId, label: item.label }));
    if (sessions.length === 0) return { ok: true, queued: false };

    try {
      await saveRestartContinuationPlan(
        sessionStore.directory,
        buildRestartContinuationPlan({ operationId: options.operationId, sessions }),
      );
      return { ok: true, queued: true };
    } catch (error) {
      return {
        ok: false,
        error: `Restart continuation queue could not be saved: ${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }
  }

  /**
   * Have the next server update every auto-updating host right away, so their
   * sessions run the new build too. Without it they update once idle, so a
   * failure here does not block the restart.
   */
  async function requestHostUpdates(): Promise<void> {
    try {
      await saveHostUpdateRequest(sessionStore.directory);
    } catch (error) {
      console.warn("[restart] Could not record that hosts should update right after the restart:", error);
    }
  }

  // ─── Server restart ───────────────────────────────────────────────

  /** Whether Restart Server brings the server checkout up to date first. */
  function checkoutRestartMode(): ServerCheckoutRestartMode {
    if (!options?.updateCheckoutOnRestart) return "development";
    return getSettings().restartUpdatesCheckout === false ? "off" : "on";
  }

  /**
   * Brings the server checkout up to date with its branch (fetch, fast-forward,
   * frozen install) and logs the outcome. A checkout that cannot follow its
   * branch blocks the restart instead of silently loading older code.
   */
  async function updateServerCheckoutBeforeRestart(checkout: ServerCheckout): Promise<ServerCheckoutUpdate | string> {
    let update: ServerCheckoutUpdate;
    try {
      update = await checkout.updateBeforeRestart();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      restartLog.warn("Could not update the server checkout before restart", { error: message });
      return `Could not update the server checkout: ${message}`;
    }
    const { status } = update;
    const details = {
      branch: status.branch,
      upstream: status.upstream,
      head: status.head,
      behind: status.behind,
      ahead: status.ahead,
      localChanges: status.localChanges,
      fetchError: status.fetchError,
    };
    if (update.action === "updated") {
      restartLog.info("Fast-forwarded the server checkout before restart", { ...details, from: update.from });
    } else if (update.action === "blocked") {
      restartLog.warn("Could not update the server checkout before restart", { ...details, error: update.error });
      return update.error ?? "The server checkout could not be updated.";
    }
    return update;
  }

  api.get("/server/checkout", async (c) => {
    if (!options?.serverCheckout) {
      return c.json({ status: null, changes: null, restartMode: checkoutRestartMode(), blocker: null });
    }
    try {
      const status = await options.serverCheckout.status({ refresh: c.req.query("refresh") === "1" });
      const restartMode = checkoutRestartMode();
      // Say ahead of time why a restart would stop, in the restart's own words.
      const blocker = restartMode === "on" ? checkoutUpdateBlocker(status) : null;
      const changes = withQuestIds(
        await options.serverCheckout.changes(status, { updatesCheckout: restartMode === "on" }),
        await questStore.listQuests(),
      );
      return c.json({ status, changes, restartMode, blocker });
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 500);
    }
  });

  const handleServerRestart = async (c: Context): Promise<Response> => {
    if (!options?.requestRestart || options.restartSupported === false) {
      return c.json({ error: "Restart not supported in this mode" }, 503);
    }
    if (restartRequestInFlight) {
      return c.json({ error: "A server restart is already being prepared" }, 409);
    }

    restartRequestInFlight = true;
    let restartScheduled = false;
    let preparedRestart: Awaited<ReturnType<NonNullable<typeof options.prepareRestart>>> | null = null;
    let continuationQueued = false;

    const discardPreparedRestart = async (): Promise<string | null> => {
      if (!preparedRestart) return null;
      try {
        await preparedRestart.discard();
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    };

    const clearQueuedContinuation = async (): Promise<string | null> => {
      if (!continuationQueued) return null;
      try {
        await clearRestartContinuationPlan(sessionStore.directory);
        continuationQueued = false;
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    };

    try {
      // Load the code that reached the checkout's branch (e.g. by landings
      // pushed from another checkout) rather than whatever was last checked out.
      let checkoutUpdate: ServerCheckoutUpdate | null = null;
      if (options.serverCheckout && checkoutRestartMode() === "on") {
        const update = await updateServerCheckoutBeforeRestart(options.serverCheckout);
        if (typeof update === "string") {
          return c.json(
            {
              error: `Restart blocked: ${asSentence(update)} The server keeps running; restart again once that is fixed, or turn off "${RESTART_UPDATES_CHECKOUT_LABEL}" in Settings > Restart to restart onto the checkout as it is.`,
            },
            409,
          );
        }
        checkoutUpdate = update;
      }
      const checkoutNote =
        checkoutUpdate?.action === "updated" && checkoutUpdate.status.head
          ? ` The checkout was first fast-forwarded to ${checkoutUpdate.status.head.slice(0, 8)}.`
          : "";

      if (options.checkBackendStartup) {
        try {
          // The replacement backend runs the code now on disk and has no fallback, so check it before anything stops.
          await options.checkBackendStartup();
        } catch (error) {
          return c.json(
            { error: `Restart blocked: ${error instanceof Error ? error.message : String(error)}${checkoutNote}` },
            409,
          );
        }
      }

      if (options.prepareRestart) {
        const prepareStartedAt = Date.now();
        restartLog.info("Building the replacement frontend for restart");
        try {
          // Production builds the candidate before interrupting sessions or stopping the current compatible pair.
          preparedRestart = await options.prepareRestart();
          restartLog.info("Replacement frontend ready", {
            buildId: preparedRestart.buildId,
            durationMs: Date.now() - prepareStartedAt,
          });
        } catch (error) {
          return c.json(
            {
              error: `Frontend restart preparation failed: ${error instanceof Error ? error.message : String(error)}${checkoutNote}`,
            },
            500,
          );
        }
      }

      // Block restart while sessions are still holding the restart readiness gate.
      const updatedNodes = (await options.nodesUpdatedAfterRestart?.()) ?? NO_HOSTS;
      const busySessions = getRestartBlockingSessions(updatedNodes);
      if (busySessions.length > 0) {
        restartLog.info("Stopping sessions that block restart", {
          sessions: busySessions.map((session) => session.label),
        });
        const timeoutMs = restartPrepTimeoutMs;
        const operationId = beginRestartPrepOperation(busySessions, "restart", timeoutMs);
        const protectedLeaders = getProtectedLeaders(busySessions);
        const prep = await runRestartPrepAttempts(busySessions, operationId, timeoutMs, updatedNodes);
        const fallback = await applyCodexRestartPrepFallbacks(prep.blockers, operationId);
        const fallbackSessionIds = new Set(fallback.fallbacks.map((item) => item.sessionId));
        const readiness =
          fallback.fallbacks.length > 0
            ? await waitForRestartReadiness(1, updatedNodes)
            : { timedOut: false, blockers: prep.blockers };
        const failures = [...(readiness.blockers.length > 0 ? prep.failures : []), ...fallback.failures];
        if (readiness.blockers.length > 0 || failures.length > 0) {
          const cleanupError = await discardPreparedRestart();
          if (cleanupError) {
            return c.json(
              { error: `Restart was blocked and its prepared frontend could not be removed: ${cleanupError}` },
              500,
            );
          }
          const result = buildRestartPrepResult({
            mode: "restart",
            operationId,
            restartRequested: false,
            timedOut: prep.timedOut || readiness.timedOut,
            retryAttempts: prep.retryAttempts,
            interrupted: prep.interrupted,
            skipped: prep.skipped,
            failures,
            fallbacks: fallback.fallbacks,
            protectedLeaders,
            unresolvedBlockers: readiness.blockers,
          });
          return c.json(
            {
              error: `Cannot restart while ${readiness.blockers.length} session(s) are still blocking restart readiness: ${readiness.blockers
                .map((session) => session.label)
                .join(", ")}`,
              result,
            },
            409,
          );
        }
        const continuation = await queueRestartContinuations({
          operationId,
          interrupted: prep.interrupted,
          excludeSessionIds: fallbackSessionIds,
        });
        continuationQueued = continuation.ok && continuation.queued;
        const result = buildRestartPrepResult({
          mode: "restart",
          operationId,
          restartRequested: continuation.ok,
          timedOut: false,
          retryAttempts: prep.retryAttempts,
          interrupted: prep.interrupted,
          skipped: prep.skipped,
          failures,
          fallbacks: fallback.fallbacks,
          protectedLeaders,
          unresolvedBlockers: [],
        });
        if (!continuation.ok) {
          const cleanupError = await discardPreparedRestart();
          if (cleanupError) {
            return c.json(
              { error: `${continuation.error}; prepared frontend cleanup also failed: ${cleanupError}`, result },
              500,
            );
          }
          return c.json({ error: continuation.error, result }, 500);
        }

        try {
          await preparedRestart?.publish();
        } catch (error) {
          const continuationCleanupError = await clearQueuedContinuation();
          const suffix = continuationCleanupError
            ? ` Restart continuation cleanup also failed: ${continuationCleanupError}`
            : "";
          return c.json(
            {
              error: `Frontend restart handoff failed: ${error instanceof Error ? error.message : String(error)}.${suffix}`,
              result: { ...result, restartRequested: false },
            },
            500,
          );
        }

        await requestHostUpdates();
        options.requestRestart();
        restartScheduled = true;
        return c.json({ ...result, replacementBuildId: preparedRestart?.buildId ?? null, checkoutUpdate });
      }

      try {
        await preparedRestart?.publish();
      } catch (error) {
        return c.json(
          { error: `Frontend restart handoff failed: ${error instanceof Error ? error.message : String(error)}` },
          500,
        );
      }
      await requestHostUpdates();
      options.requestRestart();
      restartScheduled = true;
      return c.json({
        ok: true,
        restartRequested: true,
        replacementBuildId: preparedRestart?.buildId ?? null,
        checkoutUpdate,
      });
    } catch (error) {
      const [preparedCleanupError, continuationCleanupError] = await Promise.all([
        discardPreparedRestart(),
        clearQueuedContinuation(),
      ]);
      const cleanupErrors = [preparedCleanupError, continuationCleanupError].filter(Boolean);
      return c.json(
        {
          error: `Server restart preparation failed: ${error instanceof Error ? error.message : String(error)}${
            cleanupErrors.length > 0 ? `; cleanup failed: ${cleanupErrors.join("; ")}` : ""
          }`,
        },
        500,
      );
    } finally {
      if (!restartScheduled) restartRequestInFlight = false;
    }
  };

  // Every request is logged with its source and outcome, so a restart that never
  // happens can be told apart from one that failed or was rejected.
  api.post("/server/restart", async (c) => {
    const startedAt = Date.now();
    const callerSessionId = c.req.header(COMPANION_SESSION_ID_HEADER)?.trim();
    const source = callerSessionId ? `session ${callerSessionId}` : "browser";
    restartLog.info("Server restart requested", { source, userAgent: c.req.header("user-agent") ?? null });
    const response = await handleServerRestart(c);
    const durationMs = Date.now() - startedAt;
    if (response.ok) {
      restartLog.info("Server restart scheduled", { source, durationMs });
    } else {
      const body = (await response
        .clone()
        .json()
        .catch(() => null)) as { error?: unknown } | null;
      restartLog.warn("Server restart not started", {
        source,
        status: response.status,
        error: typeof body?.error === "string" ? body.error : null,
        durationMs,
      });
    }
    return response;
  });

  api.post("/server/interrupt-all", async (c) => {
    const blockers = getRestartBlockingSessions();
    const timeoutMs = restartPrepTimeoutMs;
    const operationId = beginRestartPrepOperation(blockers, "standalone", timeoutMs);
    const protectedLeaders = getProtectedLeaders(blockers);
    const { interrupted, skipped, failures } = await interruptRestartBlockers(blockers, operationId);
    const unresolvedBlockers = getRestartBlockingSessions();

    return c.json(
      buildRestartPrepResult({
        mode: "standalone",
        operationId,
        restartRequested: false,
        timedOut: false,
        interrupted,
        skipped,
        failures,
        fallbacks: [],
        protectedLeaders,
        unresolvedBlockers,
      }),
    );
  });

  // ─── Settings (~/.companion/settings-{port}.json; migrates legacy settings.json) ────────────────────────

  /** Mask sensitive fields in NamerConfig for API responses. */
  function maskNamerConfig(config: NamerConfig): NamerConfig {
    if (config.backend === "openai") {
      return { ...config, apiKey: config.apiKey ? "***" : "" };
    }
    return config;
  }

  /** Parse a namerConfig from a request body (already validated).
   *  If apiKey is "***" (masked sentinel), preserve the existing key from settings. */
  function parseNamerConfigFromBody(nc: Record<string, unknown>): NamerConfig {
    if (nc.backend === "openai") {
      let apiKey = typeof nc.apiKey === "string" ? nc.apiKey.trim() : "";
      if (apiKey === "***") {
        const current = getSettings().namerConfig;
        apiKey = current.backend === "openai" ? current.apiKey : "";
      }
      return {
        backend: "openai",
        apiKey,
        baseUrl: typeof nc.baseUrl === "string" ? nc.baseUrl.trim() : "",
        model: typeof nc.model === "string" ? nc.model.trim() : "",
      };
    }
    return { backend: "claude" };
  }

  function parseCodexLeaderRecycleThresholdTokensByModelFromBody(
    raw: unknown,
  ): { ok: true; value: Record<string, number> } | { ok: false; error: string } {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, error: "codexLeaderRecycleThresholdTokensByModel must be an object" };
    }
    const normalizedEntries: Array<[string, number]> = [];
    const seenModelIds = new Set<string>();
    for (const [rawModelId, rawThreshold] of Object.entries(raw as Record<string, unknown>)) {
      const modelId = rawModelId.trim();
      if (!modelId) {
        return { ok: false, error: "codexLeaderRecycleThresholdTokensByModel keys must be non-empty strings" };
      }
      if (seenModelIds.has(modelId)) {
        return {
          ok: false,
          error: `codexLeaderRecycleThresholdTokensByModel contains duplicate model key after trimming: ${modelId}`,
        };
      }
      if (typeof rawThreshold !== "number" || rawThreshold < 1 || !Number.isInteger(rawThreshold)) {
        return {
          ok: false,
          error: `codexLeaderRecycleThresholdTokensByModel.${modelId} must be a positive integer`,
        };
      }
      seenModelIds.add(modelId);
      normalizedEntries.push([modelId, rawThreshold]);
    }
    normalizedEntries.sort(([left], [right]) => left.localeCompare(right));
    return { ok: true, value: Object.fromEntries(normalizedEntries) };
  }

  /** Mask sensitive fields in TranscriptionConfig for API responses. */
  function maskTranscriptionConfig(config: TranscriptionConfig): TranscriptionConfig {
    const masked = { ...config, apiKey: config.apiKey ? "***" : "" };
    for (const key of OPTIONAL_VOICE_KEYS) if (config[key]) masked[key] = "***";
    return masked;
  }

  /** Parse a transcriptionConfig from a request body.
   *  A key sent as "***" (the masked sentinel) or left out keeps the stored key; an empty one clears it. */
  function parseTranscriptionConfigFromBody(tc: Record<string, unknown>): TranscriptionConfig {
    const current = getSettings().transcriptionConfig;
    const keyFromBody = (key: "apiKey" | (typeof OPTIONAL_VOICE_KEYS)[number]) => {
      const sent = tc[key];
      if (typeof sent !== "string" || sent.trim() === "***") return current[key] ?? "";
      return sent.trim();
    };
    const optionalKeys = Object.fromEntries(
      OPTIONAL_VOICE_KEYS.map((key) => [key, keyFromBody(key)]).filter(([, value]) => value),
    );
    return {
      apiKey: keyFromBody("apiKey"),
      ...optionalKeys,
      baseUrl: typeof tc.baseUrl === "string" ? tc.baseUrl.trim() : current.baseUrl,
      enhancementEnabled:
        typeof tc.enhancementEnabled === "boolean" ? tc.enhancementEnabled : current.enhancementEnabled,
      showRawTranscriptFirst:
        typeof tc.showRawTranscriptFirst === "boolean" ? tc.showRawTranscriptFirst : current.showRawTranscriptFirst,
      enhancementModel: typeof tc.enhancementModel === "string" ? tc.enhancementModel.trim() : current.enhancementModel,
      customVocabulary:
        typeof tc.customVocabulary === "string" ? tc.customVocabulary.trim() : current.customVocabulary || "",
      sttModel:
        typeof tc.sttModel === "string" && tc.sttModel.trim() ? (tc.sttModel.trim() as SttModel) : current.sttModel,
      sttLanguageHints: Array.isArray(tc.sttLanguageHints)
        ? normalizeGptTranscribeLanguageHints(tc.sttLanguageHints)
        : current.sttLanguageHints || [],
      enhancementMode:
        typeof tc.enhancementMode === "string" && (tc.enhancementMode === "default" || tc.enhancementMode === "bullet")
          ? (tc.enhancementMode as EnhancementMode)
          : current.enhancementMode,
      enhancementInstructions:
        typeof tc.enhancementInstructions === "string"
          ? tc.enhancementInstructions.trim()
          : current.enhancementInstructions || "",
      voiceCaptureMode:
        typeof tc.voiceCaptureMode === "string" && (tc.voiceCaptureMode === "edit" || tc.voiceCaptureMode === "append")
          ? (tc.voiceCaptureMode as "edit" | "append")
          : current.voiceCaptureMode,
    };
  }

  function parseEditorConfigFromBody(ec: Record<string, unknown>): EditorConfig {
    const editor = ec.editor;
    if (editor === "vscode-local" || editor === "vscode-remote" || editor === "cursor" || editor === "none") {
      return { editor };
    }
    if (editor === "vscode") return { editor: "vscode-local" };
    return { editor: "none" };
  }

  function normalizeQuestmasterCompactSort(sort: unknown): QuestmasterCompactSort {
    if (!sort || typeof sort !== "object" || Array.isArray(sort)) return DEFAULT_QUESTMASTER_COMPACT_SORT;
    const raw = sort as Record<string, unknown>;
    if (
      !QUESTMASTER_COMPACT_SORT_COLUMNS.includes(raw.column as QuestmasterCompactSortColumn) ||
      (raw.direction !== "asc" && raw.direction !== "desc")
    ) {
      return DEFAULT_QUESTMASTER_COMPACT_SORT;
    }
    return { column: raw.column as QuestmasterCompactSortColumn, direction: raw.direction };
  }

  function normalizePushoverEventFilters(filters: unknown): PushoverEventFilters {
    const raw =
      filters && typeof filters === "object" && !Array.isArray(filters) ? (filters as Record<string, unknown>) : {};
    return {
      needsInput: typeof raw.needsInput === "boolean" ? raw.needsInput : DEFAULT_PUSHOVER_EVENT_FILTERS.needsInput,
      review: typeof raw.review === "boolean" ? raw.review : DEFAULT_PUSHOVER_EVENT_FILTERS.review,
      notifyMe: typeof raw.notifyMe === "boolean" ? raw.notifyMe : DEFAULT_PUSHOVER_EVENT_FILTERS.notifyMe,
      error: typeof raw.error === "boolean" ? raw.error : DEFAULT_PUSHOVER_EVENT_FILTERS.error,
      urgent: typeof raw.urgent === "boolean" ? raw.urgent : DEFAULT_PUSHOVER_EVENT_FILTERS.urgent,
      overdueTodos:
        typeof raw.overdueTodos === "boolean" ? raw.overdueTodos : DEFAULT_PUSHOVER_EVENT_FILTERS.overdueTodos,
    };
  }

  function parsePushoverEventFiltersFromBody(raw: Record<string, unknown>): PushoverEventFilters {
    const current = normalizePushoverEventFilters(getSettings().pushoverEventFilters);
    return {
      needsInput: typeof raw.needsInput === "boolean" ? raw.needsInput : current.needsInput,
      review: typeof raw.review === "boolean" ? raw.review : current.review,
      notifyMe: typeof raw.notifyMe === "boolean" ? raw.notifyMe : current.notifyMe,
      error: typeof raw.error === "boolean" ? raw.error : current.error,
      urgent: typeof raw.urgent === "boolean" ? raw.urgent : current.urgent,
      overdueTodos: typeof raw.overdueTodos === "boolean" ? raw.overdueTodos : current.overdueTodos,
    };
  }

  function parseShortcutSettingsFromBody(raw: Record<string, unknown>): ShortcutSettings {
    return parseShortcutSettings(raw) ?? DEFAULT_SHORTCUT_SETTINGS;
  }

  function buildSettingsResponse(
    settings: ReturnType<typeof getSettings>,
    extras?: { claudeDefaultModel?: string; includeRuntimeInfo?: boolean },
  ): Record<string, unknown> {
    return {
      serverName: getServerName(),
      serverId: getServerId(),
      serverSlug: settings.serverSlug,
      serverTimeZone: settings.serverTimeZone ?? "",
      serverTimeZoneInEffect: timeZoneInEffect(),
      serverTimeZoneDefault: serverDefaultTimeZone(),
      restartUpdatesCheckout: settings.restartUpdatesCheckout !== false,
      diagnostics: parseDiagnosticsSettings(settings.diagnostics),
      pushoverConfigured: !!(settings.pushoverUserKey.trim() && settings.pushoverApiToken.trim()),
      pushoverEnabled: settings.pushoverEnabled,
      pushoverEventFilters: normalizePushoverEventFilters(settings.pushoverEventFilters),
      needsInputReminders: normalizeNeedsInputReminderSettings(settings.needsInputReminders),
      assistantOrderEnabled: settings.assistantOrderEnabled === true,
      pushoverDelaySeconds: settings.pushoverDelaySeconds,
      pushoverBaseUrl: settings.pushoverBaseUrl,
      maxKeepAlive: settings.maxKeepAlive,
      heavyRepoModeEnabled: settings.heavyRepoModeEnabled,
      namerConfig: maskNamerConfig(settings.namerConfig),
      autoNamerEnabled: settings.autoNamerEnabled,
      questQuizzesEnabled: settings.questQuizzesEnabled === true,
      transcriptionConfig: maskTranscriptionConfig(settings.transcriptionConfig),
      editorConfig: settings.editorConfig,
      sleepInhibitorDurationMinutes: settings.sleepInhibitorDurationMinutes,
      sidebarViewMode: normalizeSidebarViewMode(settings.sidebarViewMode),
      questmasterCompactSort: normalizeQuestmasterCompactSort(settings.questmasterCompactSort),
      chatMessageLineHeight: normalizeChatMessageLineHeight(settings.chatMessageLineHeight),
      scenicBackground: normalizeScenicBackground(settings.scenicBackground),
      typingEffect: normalizeTypingEffect(settings.typingEffect),
      typingThrows: normalizeTypingThrows(settings.typingThrows),
      sendKeyScheme: normalizeSendKeyScheme(settings.sendKeyScheme),
      codexLeaderContextWindowOverrideTokens: settings.codexLeaderContextWindowOverrideTokens,
      ...(typeof settings.codexNonLeaderAutoCompactThresholdPercent === "number"
        ? { codexNonLeaderAutoCompactThresholdPercent: settings.codexNonLeaderAutoCompactThresholdPercent }
        : {}),
      codexLeaderRecycleThresholdTokens: settings.codexLeaderRecycleThresholdTokens,
      codexLeaderRecycleThresholdTokensByModel: settings.codexLeaderRecycleThresholdTokensByModel ?? {},
      codexLeaderCompactionMode: normalizeCodexLeaderCompactionMode(settings.codexLeaderCompactionMode),
      leaderProfilePools: normalizeLeaderProfilePoolSettings(settings.leaderProfilePools),
      leaderProfileCollapsedPools: normalizeLeaderProfileCollapsedPools(settings.leaderProfileCollapsedPools),
      remindLaterUnit: normalizeRemindLaterUnit(settings.remindLaterUnit),
      ...(settings.shortcutSettings ? { shortcutSettings: settings.shortcutSettings } : {}),
      sessionDefaults: settings.sessionDefaults ?? DEFAULT_SESSION_DEFAULTS,
      workerSlotLimits: normalizeWorkerSlotLimits(settings.workerSlotLimits),
      assistantBackend: settings.assistantBackend ?? "auto",
      assistantContextLimitTokens: normalizeAssistantContextLimit(settings.assistantContextLimitTokens),
      // Kept by the assistant itself, not in the settings file; shown and edited in its Settings section.
      assistantInstructions: getAssistantService()?.store.instructions()?.text ?? "",
      leaderProfilePortraits: LEADER_PROFILE_PORTRAITS,
      leaderProfileFallbackPortrait: FALLBACK_LEADER_PROFILE_PORTRAIT,
      leaderProfilePoolOptions: LEADER_PROFILE_POOLS,
      ...(extras?.includeRuntimeInfo
        ? {
            restartSupported: options?.restartSupported ?? !!process.env.COMPANION_SUPERVISED,
            logFile: getLogPath(),
          }
        : {}),
      ...(extras?.claudeDefaultModel !== undefined ? { claudeDefaultModel: extras.claudeDefaultModel } : {}),
    };
  }

  api.get("/settings", async (c) => {
    const settings = getSettings();
    const claudeDefaultModel = await getClaudeUserDefaultModel();
    return c.json(buildSettingsResponse(settings, { claudeDefaultModel, includeRuntimeInfo: true }));
  });

  // Agent sessions only: browsers see the test key masked like every other key.
  api.get("/settings/openai-test-key", (c) => {
    const auth = ctx.authenticateTakodeCaller(c);
    if ("response" in auth) return auth.response;
    const { testApiKey, baseUrl } = getSettings().transcriptionConfig;
    return c.json({ apiKey: testApiKey || null, baseUrl: baseUrl || "https://api.openai.com/v1" });
  });

  // Agent sessions only, like the OpenAI test key: for agents' paid Gemini tests.
  api.get("/settings/gemini-test-key", (c) => {
    const auth = ctx.authenticateTakodeCaller(c);
    if ("response" in auth) return auth.response;
    return c.json({ apiKey: getSettings().transcriptionConfig.geminiTestApiKey || null });
  });

  api.get("/settings/codex-default-model", async (c) => {
    const model = await getCodexUserDefaultModel();
    return c.json({ model });
  });

  api.put("/settings", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsedCodexLeaderRecycleThresholdTokensByModel =
      body.codexLeaderRecycleThresholdTokensByModel !== undefined
        ? parseCodexLeaderRecycleThresholdTokensByModelFromBody(body.codexLeaderRecycleThresholdTokensByModel)
        : null;
    const parsedSessionDefaults =
      body.sessionDefaults !== undefined ? normalizeSessionDefaults(body.sessionDefaults) : undefined;
    if (parsedSessionDefaults) {
      const profiles: Array<[string, { model: string; reasoningEffort: string }]> = [
        ["Worker Defaults", parsedSessionDefaults.codex],
        ["AI council", parsedSessionDefaults.council.codex],
      ];
      if (!parsedSessionDefaults.leaderUsesWorkerDefaults) {
        profiles.push(["Leader Defaults", parsedSessionDefaults.leader.codex]);
      }
      for (const [label, defaults] of profiles) {
        const issue = findCodexReasoningEffortSupportIssue(
          getCachedCodexModelCatalog()?.models,
          defaults.model,
          defaults.reasoningEffort,
        );
        if (issue) return c.json({ error: `${label}: ${formatCodexReasoningEffortSupportIssue(issue)}` }, 400);
      }
    }
    if (body.serverName !== undefined && typeof body.serverName !== "string") {
      return c.json({ error: "serverName must be a string" }, 400);
    }
    if (body.serverSlug !== undefined && typeof body.serverSlug !== "string") {
      return c.json({ error: "serverSlug must be a string" }, 400);
    }
    const normalizedServerSlug = typeof body.serverSlug === "string" ? body.serverSlug.trim().toLowerCase() : undefined;
    if (normalizedServerSlug !== undefined && !/^[a-z0-9][a-z0-9._-]{0,79}$/.test(normalizedServerSlug)) {
      return c.json(
        {
          error:
            "serverSlug must use lowercase letters, numbers, dots, underscores, and hyphens, and start with a letter or number",
        },
        400,
      );
    }
    if (body.serverTimeZone !== undefined && typeof body.serverTimeZone !== "string") {
      return c.json({ error: "serverTimeZone must be a string" }, 400);
    }
    let normalizedServerTimeZone: string | undefined;
    if (typeof body.serverTimeZone === "string") {
      const zone = body.serverTimeZone.trim() ? canonicalTimeZone(body.serverTimeZone) : "";
      if (zone === null) {
        return c.json(
          { error: `"${body.serverTimeZone.trim()}" is not a time zone; use an IANA name such as America/Los_Angeles` },
          400,
        );
      }
      normalizedServerTimeZone = zone;
    }
    if (body.pushoverUserKey !== undefined && typeof body.pushoverUserKey !== "string") {
      return c.json({ error: "pushoverUserKey must be a string" }, 400);
    }
    if (body.pushoverApiToken !== undefined && typeof body.pushoverApiToken !== "string") {
      return c.json({ error: "pushoverApiToken must be a string" }, 400);
    }
    if (
      body.pushoverDelaySeconds !== undefined &&
      (typeof body.pushoverDelaySeconds !== "number" ||
        body.pushoverDelaySeconds < 5 ||
        body.pushoverDelaySeconds > 300)
    ) {
      return c.json({ error: "pushoverDelaySeconds must be a number between 5 and 300" }, 400);
    }
    if (body.pushoverEnabled !== undefined && typeof body.pushoverEnabled !== "boolean") {
      return c.json({ error: "pushoverEnabled must be a boolean" }, 400);
    }
    if (
      body.shortcutSettings !== undefined &&
      (typeof body.shortcutSettings !== "object" ||
        body.shortcutSettings === null ||
        Array.isArray(body.shortcutSettings))
    ) {
      return c.json({ error: "shortcutSettings must be an object" }, 400);
    }
    if (body.pushoverEventFilters !== undefined) {
      if (
        typeof body.pushoverEventFilters !== "object" ||
        body.pushoverEventFilters === null ||
        Array.isArray(body.pushoverEventFilters)
      ) {
        return c.json({ error: "pushoverEventFilters must be an object" }, 400);
      }
      const filters = body.pushoverEventFilters as Record<string, unknown>;
      if (filters.needsInput !== undefined && typeof filters.needsInput !== "boolean") {
        return c.json({ error: "pushoverEventFilters.needsInput must be a boolean" }, 400);
      }
      if (filters.review !== undefined && typeof filters.review !== "boolean") {
        return c.json({ error: "pushoverEventFilters.review must be a boolean" }, 400);
      }
      if (filters.notifyMe !== undefined && typeof filters.notifyMe !== "boolean") {
        return c.json({ error: "pushoverEventFilters.notifyMe must be a boolean" }, 400);
      }
      if (filters.error !== undefined && typeof filters.error !== "boolean") {
        return c.json({ error: "pushoverEventFilters.error must be a boolean" }, 400);
      }
    }
    let needsInputReminders: NeedsInputReminderSettings | undefined;
    if (body.needsInputReminders !== undefined) {
      const current = normalizeNeedsInputReminderSettings(getSettings().needsInputReminders);
      const result = applyNeedsInputReminderPatch(current, body.needsInputReminders);
      if ("error" in result) return c.json({ error: result.error }, 400);
      needsInputReminders = result.settings;
    }
    if (body.pushoverBaseUrl !== undefined && typeof body.pushoverBaseUrl !== "string") {
      return c.json({ error: "pushoverBaseUrl must be a string" }, 400);
    }
    if (
      body.maxKeepAlive !== undefined &&
      (typeof body.maxKeepAlive !== "number" || body.maxKeepAlive < 0 || !Number.isInteger(body.maxKeepAlive))
    ) {
      return c.json({ error: "maxKeepAlive must be a non-negative integer" }, 400);
    }
    if (body.assistantOrderEnabled !== undefined && typeof body.assistantOrderEnabled !== "boolean") {
      return c.json({ error: "assistantOrderEnabled must be a boolean" }, 400);
    }
    if (body.heavyRepoModeEnabled !== undefined && typeof body.heavyRepoModeEnabled !== "boolean") {
      return c.json({ error: "heavyRepoModeEnabled must be a boolean" }, 400);
    }
    if (body.namerConfig !== undefined) {
      if (typeof body.namerConfig !== "object" || body.namerConfig === null || Array.isArray(body.namerConfig)) {
        return c.json({ error: "namerConfig must be an object" }, 400);
      }
      const nc = body.namerConfig;
      if (nc.backend !== "claude" && nc.backend !== "openai") {
        return c.json({ error: 'namerConfig.backend must be "claude" or "openai"' }, 400);
      }
      if (nc.backend === "openai") {
        if (nc.apiKey !== undefined && typeof nc.apiKey !== "string") {
          return c.json({ error: "namerConfig.apiKey must be a string" }, 400);
        }
        if (nc.baseUrl !== undefined && typeof nc.baseUrl !== "string") {
          return c.json({ error: "namerConfig.baseUrl must be a string" }, 400);
        }
        if (nc.model !== undefined && typeof nc.model !== "string") {
          return c.json({ error: "namerConfig.model must be a string" }, 400);
        }
      }
    }
    if (body.autoNamerEnabled !== undefined && typeof body.autoNamerEnabled !== "boolean") {
      return c.json({ error: "autoNamerEnabled must be a boolean" }, 400);
    }
    if (body.questQuizzesEnabled !== undefined && typeof body.questQuizzesEnabled !== "boolean") {
      return c.json({ error: "questQuizzesEnabled must be a boolean" }, 400);
    }
    if (body.editorConfig !== undefined) {
      if (typeof body.editorConfig !== "object" || body.editorConfig === null || Array.isArray(body.editorConfig)) {
        return c.json({ error: "editorConfig must be an object" }, 400);
      }
      const ec = body.editorConfig as Record<string, unknown>;
      if (
        ec.editor !== undefined &&
        ec.editor !== "vscode" &&
        ec.editor !== "vscode-local" &&
        ec.editor !== "vscode-remote" &&
        ec.editor !== "cursor" &&
        ec.editor !== "none"
      ) {
        return c.json(
          { error: 'editorConfig.editor must be "vscode-local", "vscode-remote", "cursor", or "none"' },
          400,
        );
      }
    }
    if (body.restartUpdatesCheckout !== undefined && typeof body.restartUpdatesCheckout !== "boolean") {
      return c.json({ error: "restartUpdatesCheckout must be a boolean" }, 400);
    }
    if (
      body.diagnostics !== undefined &&
      (typeof body.diagnostics !== "object" || body.diagnostics === null || Array.isArray(body.diagnostics))
    ) {
      return c.json({ error: "diagnostics must be an object" }, 400);
    }
    if (
      body.sleepInhibitorDurationMinutes !== undefined &&
      (typeof body.sleepInhibitorDurationMinutes !== "number" ||
        body.sleepInhibitorDurationMinutes < 1 ||
        body.sleepInhibitorDurationMinutes > 30 ||
        !Number.isInteger(body.sleepInhibitorDurationMinutes))
    ) {
      return c.json({ error: "sleepInhibitorDurationMinutes must be an integer between 1 and 30" }, 400);
    }
    if (body.sidebarViewMode !== undefined && !isSidebarViewMode(body.sidebarViewMode)) {
      return c.json({ error: 'sidebarViewMode must be "recent" or "threads"' }, 400);
    }
    if (body.scenicBackground !== undefined && !isScenicBackground(body.scenicBackground)) {
      return c.json({ error: 'scenicBackground must be "off", "ink", "rain", "pond" or "starfall"' }, 400);
    }
    if (body.typingEffect !== undefined && !isTypingEffect(body.typingEffect)) {
      return c.json({ error: 'typingEffect must be "off", "scenic" or "always"' }, 400);
    }
    if (
      body.typingThrows !== undefined &&
      !(
        body.typingThrows &&
        typeof body.typingThrows === "object" &&
        isTypingThrow(body.typingThrows.light) &&
        isTypingThrow(body.typingThrows.dark)
      )
    ) {
      return c.json({ error: 'typingThrows must be { light, dark }, each "sparks", "glints" or "leaf"' }, 400);
    }
    if (body.questmasterCompactSort !== undefined) {
      if (
        typeof body.questmasterCompactSort !== "object" ||
        body.questmasterCompactSort === null ||
        Array.isArray(body.questmasterCompactSort)
      ) {
        return c.json({ error: "questmasterCompactSort must be an object" }, 400);
      }
      const sort = body.questmasterCompactSort as Record<string, unknown>;
      if (!QUESTMASTER_COMPACT_SORT_COLUMNS.includes(sort.column as QuestmasterCompactSortColumn)) {
        return c.json({ error: "questmasterCompactSort.column is invalid" }, 400);
      }
      if (sort.direction !== "asc" && sort.direction !== "desc") {
        return c.json({ error: 'questmasterCompactSort.direction must be "asc" or "desc"' }, 400);
      }
    }
    if (body.chatMessageLineHeight !== undefined && !isValidChatMessageLineHeight(body.chatMessageLineHeight)) {
      return c.json(
        {
          error: `chatMessageLineHeight must be a number between ${MIN_CHAT_MESSAGE_LINE_HEIGHT} and ${MAX_CHAT_MESSAGE_LINE_HEIGHT}`,
        },
        400,
      );
    }
    if (body.sendKeyScheme !== undefined && !isSendKeyScheme(body.sendKeyScheme)) {
      return c.json({ error: 'sendKeyScheme must be "enter" or "mod-enter"' }, 400);
    }
    if (body.assistantBackend !== undefined && !["auto", "claude", "codex"].includes(body.assistantBackend as string)) {
      return c.json({ error: 'assistantBackend must be "auto", "claude" or "codex"' }, 400);
    }
    if (
      body.assistantContextLimitTokens !== undefined &&
      (typeof body.assistantContextLimitTokens !== "number" ||
        !Number.isInteger(body.assistantContextLimitTokens) ||
        body.assistantContextLimitTokens < MIN_ASSISTANT_CONTEXT_LIMIT_TOKENS ||
        body.assistantContextLimitTokens > MAX_ASSISTANT_CONTEXT_LIMIT_TOKENS)
    ) {
      return c.json(
        {
          error: `assistantContextLimitTokens must be a whole number of tokens from ${MIN_ASSISTANT_CONTEXT_LIMIT_TOKENS} to ${MAX_ASSISTANT_CONTEXT_LIMIT_TOKENS}`,
        },
        400,
      );
    }
    if (body.workerSlotLimits !== undefined) {
      const limits = body.workerSlotLimits as Record<string, unknown> | null;
      const valid =
        typeof limits === "object" &&
        limits !== null &&
        Object.entries(limits).every(
          ([backend, limit]) =>
            (backend === "claude" || backend === "codex" || backend === "antigravity") && isValidWorkerSlotLimit(limit),
        );
      if (!valid) {
        return c.json(
          {
            error: `workerSlotLimits must map "claude", "codex" or "antigravity" to an integer between 1 and ${MAX_WORKER_SLOT_LIMIT}`,
          },
          400,
        );
      }
    }
    if (
      body.codexLeaderContextWindowOverrideTokens !== undefined &&
      (typeof body.codexLeaderContextWindowOverrideTokens !== "number" ||
        body.codexLeaderContextWindowOverrideTokens < 1 ||
        !Number.isInteger(body.codexLeaderContextWindowOverrideTokens))
    ) {
      return c.json({ error: "codexLeaderContextWindowOverrideTokens must be a positive integer" }, 400);
    }
    if (
      body.codexNonLeaderAutoCompactThresholdPercent !== undefined &&
      (typeof body.codexNonLeaderAutoCompactThresholdPercent !== "number" ||
        body.codexNonLeaderAutoCompactThresholdPercent < 1 ||
        body.codexNonLeaderAutoCompactThresholdPercent > 100 ||
        !Number.isInteger(body.codexNonLeaderAutoCompactThresholdPercent))
    ) {
      return c.json({ error: "codexNonLeaderAutoCompactThresholdPercent must be an integer between 1 and 100" }, 400);
    }
    if (
      body.codexLeaderRecycleThresholdTokens !== undefined &&
      (typeof body.codexLeaderRecycleThresholdTokens !== "number" ||
        body.codexLeaderRecycleThresholdTokens < 1 ||
        !Number.isInteger(body.codexLeaderRecycleThresholdTokens))
    ) {
      return c.json({ error: "codexLeaderRecycleThresholdTokens must be a positive integer" }, 400);
    }
    if (
      body.codexLeaderRecycleThresholdTokensByModel !== undefined &&
      parsedCodexLeaderRecycleThresholdTokensByModel &&
      !parsedCodexLeaderRecycleThresholdTokensByModel.ok
    ) {
      return c.json({ error: parsedCodexLeaderRecycleThresholdTokensByModel.error }, 400);
    }
    if (
      body.codexLeaderCompactionMode !== undefined &&
      body.codexLeaderCompactionMode !== "recycle" &&
      body.codexLeaderCompactionMode !== "compact"
    ) {
      return c.json({ error: 'codexLeaderCompactionMode must be "recycle" or "compact"' }, 400);
    }
    if (parsedSessionDefaults) {
      const invalidClaudeContextField = !isSupportedClaudeDefaultMaxContext(
        parsedSessionDefaults.claude.maxContextLength,
      )
        ? "sessionDefaults.claude.maxContextLength"
        : !isSupportedClaudeDefaultMaxContext(parsedSessionDefaults.leader.claude.maxContextLength)
          ? "sessionDefaults.leader.claude.maxContextLength"
          : null;
      if (invalidClaudeContextField) {
        return c.json(
          {
            error: `${invalidClaudeContextField} currently supports only ${CLAUDE_1M_CONTEXT_TOKENS} or empty`,
          },
          400,
        );
      }
    }
    if (body.leaderProfilePools !== undefined) {
      if (
        typeof body.leaderProfilePools !== "object" ||
        body.leaderProfilePools === null ||
        Array.isArray(body.leaderProfilePools)
      ) {
        return c.json({ error: "leaderProfilePools must be an object" }, 400);
      }
      for (const key of Object.keys(body.leaderProfilePools as Record<string, unknown>)) {
        if (!LEADER_PROFILE_POOLS.some((pool) => pool.id === key)) {
          return c.json({ error: `Unknown leader profile pool: ${key}` }, 400);
        }
        if (typeof (body.leaderProfilePools as Record<string, unknown>)[key] !== "boolean") {
          return c.json({ error: `leaderProfilePools.${key} must be a boolean` }, 400);
        }
      }
    }
    if (body.remindLaterUnit !== undefined && body.remindLaterUnit !== "minutes" && body.remindLaterUnit !== "hours") {
      return c.json({ error: 'remindLaterUnit must be "minutes" or "hours"' }, 400);
    }
    if (body.leaderProfileCollapsedPools !== undefined) {
      if (!Array.isArray(body.leaderProfileCollapsedPools)) {
        return c.json({ error: "leaderProfileCollapsedPools must be an array of pool ids" }, 400);
      }
      for (const id of body.leaderProfileCollapsedPools as unknown[]) {
        if (!LEADER_PROFILE_POOLS.some((pool) => pool.id === id)) {
          return c.json({ error: `Unknown leader profile pool: ${String(id)}` }, 400);
        }
      }
    }

    // Check that at least one known field is present
    const knownFields = [
      "serverName",
      "serverSlug",
      "serverTimeZone",
      "restartUpdatesCheckout",
      "diagnostics",
      "pushoverUserKey",
      "pushoverApiToken",
      "pushoverDelaySeconds",
      "pushoverEnabled",
      "pushoverEventFilters",
      "needsInputReminders",
      "assistantOrderEnabled",
      "pushoverBaseUrl",
      "maxKeepAlive",
      "heavyRepoModeEnabled",
      "namerConfig",
      "autoNamerEnabled",
      "questQuizzesEnabled",
      "transcriptionConfig",
      "editorConfig",
      "sleepInhibitorDurationMinutes",
      "sidebarViewMode",
      "questmasterCompactSort",
      "chatMessageLineHeight",
      "scenicBackground",
      "typingEffect",
      "typingThrows",
      "sendKeyScheme",
      "codexLeaderContextWindowOverrideTokens",
      "codexNonLeaderAutoCompactThresholdPercent",
      "codexLeaderRecycleThresholdTokens",
      "codexLeaderRecycleThresholdTokensByModel",
      "codexLeaderCompactionMode",
      "leaderProfilePools",
      "leaderProfileCollapsedPools",
      "remindLaterUnit",
      "shortcutSettings",
      "sessionDefaults",
      "workerSlotLimits",
      "assistantBackend",
      "assistantContextLimitTokens",
    ];
    if (!knownFields.some((f) => body[f] !== undefined)) {
      return c.json({ error: "At least one settings field is required" }, 400);
    }

    if (typeof body.serverName === "string") {
      setServerName(body.serverName);
    }

    const settingsPatch = {
      pushoverUserKey: typeof body.pushoverUserKey === "string" ? body.pushoverUserKey.trim() : undefined,
      pushoverApiToken: typeof body.pushoverApiToken === "string" ? body.pushoverApiToken.trim() : undefined,
      pushoverDelaySeconds: typeof body.pushoverDelaySeconds === "number" ? body.pushoverDelaySeconds : undefined,
      pushoverEnabled: typeof body.pushoverEnabled === "boolean" ? body.pushoverEnabled : undefined,
      pushoverEventFilters: body.pushoverEventFilters
        ? parsePushoverEventFiltersFromBody(body.pushoverEventFilters as Record<string, unknown>)
        : undefined,
      needsInputReminders,
      assistantOrderEnabled: typeof body.assistantOrderEnabled === "boolean" ? body.assistantOrderEnabled : undefined,
      pushoverBaseUrl: typeof body.pushoverBaseUrl === "string" ? body.pushoverBaseUrl.trim() : undefined,
      maxKeepAlive: typeof body.maxKeepAlive === "number" ? body.maxKeepAlive : undefined,
      heavyRepoModeEnabled: typeof body.heavyRepoModeEnabled === "boolean" ? body.heavyRepoModeEnabled : undefined,
      namerConfig: body.namerConfig ? parseNamerConfigFromBody(body.namerConfig) : undefined,
      autoNamerEnabled: typeof body.autoNamerEnabled === "boolean" ? body.autoNamerEnabled : undefined,
      questQuizzesEnabled: typeof body.questQuizzesEnabled === "boolean" ? body.questQuizzesEnabled : undefined,
      transcriptionConfig: body.transcriptionConfig
        ? parseTranscriptionConfigFromBody(body.transcriptionConfig)
        : undefined,
      editorConfig: body.editorConfig ? parseEditorConfigFromBody(body.editorConfig) : undefined,
      restartUpdatesCheckout:
        typeof body.restartUpdatesCheckout === "boolean" ? body.restartUpdatesCheckout : undefined,
      diagnostics: body.diagnostics === undefined ? undefined : parseDiagnosticsSettings(body.diagnostics),
      sleepInhibitorDurationMinutes:
        typeof body.sleepInhibitorDurationMinutes === "number" ? body.sleepInhibitorDurationMinutes : undefined,
      sidebarViewMode: isSidebarViewMode(body.sidebarViewMode) ? body.sidebarViewMode : undefined,
      questmasterCompactSort:
        body.questmasterCompactSort && typeof body.questmasterCompactSort === "object"
          ? normalizeQuestmasterCompactSort(body.questmasterCompactSort)
          : undefined,
      ...(typeof body.chatMessageLineHeight === "number"
        ? { chatMessageLineHeight: normalizeChatMessageLineHeight(body.chatMessageLineHeight) }
        : {}),
      scenicBackground: isScenicBackground(body.scenicBackground) ? body.scenicBackground : undefined,
      typingEffect: isTypingEffect(body.typingEffect) ? body.typingEffect : undefined,
      typingThrows: body.typingThrows === undefined ? undefined : normalizeTypingThrows(body.typingThrows),
      sendKeyScheme: isSendKeyScheme(body.sendKeyScheme) ? body.sendKeyScheme : undefined,
      codexLeaderContextWindowOverrideTokens:
        typeof body.codexLeaderContextWindowOverrideTokens === "number"
          ? body.codexLeaderContextWindowOverrideTokens
          : undefined,
      codexNonLeaderAutoCompactThresholdPercent:
        typeof body.codexNonLeaderAutoCompactThresholdPercent === "number"
          ? body.codexNonLeaderAutoCompactThresholdPercent
          : undefined,
      codexLeaderRecycleThresholdTokens:
        typeof body.codexLeaderRecycleThresholdTokens === "number" ? body.codexLeaderRecycleThresholdTokens : undefined,
      codexLeaderRecycleThresholdTokensByModel: parsedCodexLeaderRecycleThresholdTokensByModel?.ok
        ? parsedCodexLeaderRecycleThresholdTokensByModel.value
        : undefined,
      codexLeaderCompactionMode:
        body.codexLeaderCompactionMode === "recycle" || body.codexLeaderCompactionMode === "compact"
          ? normalizeCodexLeaderCompactionMode(body.codexLeaderCompactionMode)
          : undefined,
      leaderProfilePools:
        body.leaderProfilePools && typeof body.leaderProfilePools === "object"
          ? normalizeLeaderProfilePoolSettings(body.leaderProfilePools)
          : undefined,
      // Choosing portrait sets in Settings answers the one-time Animals offer too.
      leaderProfileAnimalsOfferDone: body.leaderProfilePools ? true : undefined,
      leaderProfileCollapsedPools: Array.isArray(body.leaderProfileCollapsedPools)
        ? normalizeLeaderProfileCollapsedPools(body.leaderProfileCollapsedPools)
        : undefined,
      remindLaterUnit: body.remindLaterUnit === undefined ? undefined : normalizeRemindLaterUnit(body.remindLaterUnit),
      shortcutSettings:
        body.shortcutSettings && typeof body.shortcutSettings === "object"
          ? parseShortcutSettingsFromBody(body.shortcutSettings as Record<string, unknown>)
          : undefined,
      sessionDefaults: parsedSessionDefaults,
      // Either backend's limit can change alone; the other keeps its saved value.
      workerSlotLimits: body.workerSlotLimits
        ? normalizeWorkerSlotLimits({ ...getSettings().workerSlotLimits, ...body.workerSlotLimits })
        : undefined,
      assistantBackend: body.assistantBackend as "auto" | "claude" | "codex" | undefined,
      assistantContextLimitTokens: body.assistantContextLimitTokens as number | undefined,
      ...(normalizedServerSlug !== undefined ? { serverSlug: normalizedServerSlug } : {}),
      serverTimeZone: normalizedServerTimeZone,
    };
    const previousAssistantLimit = normalizeAssistantContextLimit(getSettings().assistantContextLimitTokens);
    const previousQuestQuizzes = getSettings().questQuizzesEnabled;
    const previousAssistantOrder = getSettings().assistantOrderEnabled;
    const settings = updateSettings(settingsPatch);
    // Agents read the quest skill from disk, so every machine's copy is rewritten for the new setting.
    if (!!settings.questQuizzesEnabled !== !!previousQuestQuizzes)
      void deliverQuestSkill("Quest Quizzes setting changed");
    const assistantOrderChanged = settings.assistantOrderEnabled !== previousAssistantOrder;
    // Backends read the limit and the brief only at start, so a running assistant restarts to use a
    // changed one (the assistant order adds or drops its labelling instructions).
    if (
      normalizeAssistantContextLimit(settings.assistantContextLimitTokens) !== previousAssistantLimit ||
      assistantOrderChanged
    ) {
      getAssistantService()
        ?.restart()
        .catch((error) => console.warn("[settings] Restarting the assistant for its new settings failed:", error));
    }
    // What already waits on the user gets its labels now rather than with each leader's next news.
    if (assistantOrderChanged && settings.assistantOrderEnabled) getAssistantService()?.labelBacklog();
    if (normalizedServerSlug !== undefined && typeof launcher.setServerSlug === "function") {
      launcher.setServerSlug(settings.serverSlug);
    }
    if (parsedSessionDefaults || assistantOrderChanged) {
      wsBridge.broadcastGlobal({
        type: "settings_updated",
        ...(parsedSessionDefaults ? { sessionDefaults: settings.sessionDefaults ?? DEFAULT_SESSION_DEFAULTS } : {}),
        ...(assistantOrderChanged ? { assistantOrderEnabled: settings.assistantOrderEnabled } : {}),
      });
    }

    return c.json(buildSettingsResponse(settings));
  });

  // ─── Binary test ──────────────────────────────────────────────────

  api.post("/settings/test-binary", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const binary = typeof body.binary === "string" ? body.binary.trim() : "";
    if (!binary) {
      return c.json({ ok: false, error: "binary is required" }, 400);
    }

    const resolved = resolveBinary(binary);
    if (!resolved) {
      return c.json({ ok: false, error: `"${binary}" not found in PATH` }, 400);
    }

    try {
      const quotedBinary = JSON.stringify(resolved);
      const { stdout } = await execPromise(`${quotedBinary} --version`, {
        timeout: 5_000,
        env: process.env,
      });
      const version = stdout.trim();
      return c.json({ ok: true, resolvedPath: resolved, version });
    } catch {
      // Binary exists but --version failed — still report it as found
      return c.json({ ok: true, resolvedPath: resolved, version: "(version unknown)" });
    }
  });

  // ─── Pushover test ──────────────────────────────────────────────────

  api.post("/pushover/test", async (c) => {
    if (!pushoverNotifier) {
      return c.json({ error: "Pushover notifier not available" }, 500);
    }
    const result = await pushoverNotifier.sendTest();
    if (result.ok) {
      return c.json({ ok: true });
    }
    return c.json({ error: result.error || "Test notification failed" }, 400);
  });

  return api;
}

function readPositiveIntEnv(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function readNonNegativeIntEnv(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Name the quest that recorded each change's commit, so the Restart section can link to it. */
export function withQuestIds(
  changes: ServerChanges,
  quests: Pick<QuestmasterTask, "questId" | "commitShas">[],
): ServerChanges {
  // Older quests may store abbreviated SHAs, so look them up by prefix.
  const byPrefix = new Map<string, { sha: string; questId: string }[]>();
  for (const quest of quests) {
    for (const sha of quest.commitShas ?? []) {
      const key = sha.slice(0, 7).toLowerCase();
      byPrefix.set(key, [...(byPrefix.get(key) ?? []), { sha: sha.toLowerCase(), questId: quest.questId }]);
    }
  }
  const tag = <T extends ServerChangeList>(list: T): T => ({
    ...list,
    changes: list.changes.map((change) => ({
      ...change,
      questId: byPrefix.get(change.sha.slice(0, 7))?.find((entry) => change.sha.startsWith(entry.sha))?.questId ?? null,
    })),
  });
  return { incoming: tag(changes.incoming), currentBuild: changes.currentBuild && tag(changes.currentBuild) };
}

/** Ends `text` with a full stop unless it already ends a sentence. */
function asSentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}
