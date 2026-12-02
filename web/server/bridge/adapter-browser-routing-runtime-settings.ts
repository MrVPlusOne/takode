import { usesSdkAdapter } from "../backend-type.js";
import type { BrowserIncomingMessage } from "../session-types.js";
import { inferContextWindowFromModel } from "./context-usage.js";
import type { ClaudeModelSwitchOutcome } from "../claude-sdk-adapter.js";
import { catalogClaudeModelId } from "../claude-model-catalog.js";
import type {
  AdapterBrowserRoutingDeps,
  AdapterBrowserRoutingSessionLike,
} from "./adapter-browser-routing-controller.js";
import { clearActionAttentionIfNoPermissions as clearActionAttentionIfNoPermissionsSessionRegistryController } from "./session-registry-controller.js";
import {
  deriveAskPermissionForMode,
  deriveUiModeForMode,
  isCodexPermissionProfile,
  normalizeClaudePermissionMode,
  normalizeCodexPermissionProfile,
} from "../../shared/permission-modes.js";
import { isSafeCodexReasoningEffort, normalizeClaudeReasoningEffort } from "../../shared/session-defaults.js";
import { markCodexModelSwitchCompactionGuard } from "./codex-model-switch-compaction.js";
import { resolveModelAuthority } from "../model-identity-contract.js";
import { getCachedCodexModelCatalog } from "../codex-model-catalog.js";
import {
  findCodexReasoningEffortSupportIssue,
  formatCodexReasoningEffortSupportIssue,
} from "../../shared/codex-reasoning-effort.js";

/**
 * Record `requestedModel`, in the catalog's spelling (`catalogClaudeModelId`),
 * as the session's Claude model for its next launch. A running
 * Claude Code switches only if it accepts the model, so the session shows the
 * new model once `handleClaudeModelSwitch` hears that it did.
 */
export function handleSetModel(
  session: AdapterBrowserRoutingSessionLike,
  requestedModel: string,
  deps: Pick<AdapterBrowserRoutingDeps, "getLauncherSessionInfo" | "broadcastToBrowsers" | "persistSession">,
): void {
  // Antigravity names Copilot's models, which Claude's catalog spellings must not rewrite.
  const model = session.backendType === "antigravity" ? requestedModel : catalogClaudeModelId(requestedModel);
  const launchInfo = deps.getLauncherSessionInfo(session.id);
  if (launchInfo) launchInfo.model = model;
  if (session.claudeSdkAdapter) {
    session.claudeSdkAdapter.sendBrowserMessage({ type: "set_model", model } as any);
    return;
  }
  showClaudeModel(session, model, undefined, deps);
}

export interface ClaudeModelSwitchDeps
  extends Pick<AdapterBrowserRoutingDeps, "getLauncherSessionInfo" | "broadcastToBrowsers" | "persistSession"> {
  /** Restart the session at its first idle moment while `stillNeeded` holds (see `IdleRestarts`). */
  restartWhenIdle: (sessionId: string, reason: string, stillNeeded: () => boolean) => void;
}

/**
 * Apply what the running Claude Code did with a model switch. A refused model
 * (one that needs a newer Claude Code or settings than the process started
 * with) stays the model of the next launch, so the session restarts on the
 * current Claude Code once it is idle; until then it shows the model it runs.
 * `processRunning` says whether the process that answered still serves the session.
 */
export function handleClaudeModelSwitch(
  session: AdapterBrowserRoutingSessionLike,
  outcome: ClaudeModelSwitchOutcome,
  processRunning: () => boolean,
  deps: ClaudeModelSwitchDeps,
): void {
  if (outcome.accepted) {
    showClaudeModel(session, outcome.model, outcome.contextWindow, deps);
    return;
  }
  const running = session.state.model ? ` and keeps running on ${session.state.model}` : "";
  // Antigravity knows only the models it was started with, so a restart offers it the current list.
  const backend = session.backendType === "antigravity" ? "Antigravity" : "Claude Code";
  const restart =
    session.backendType === "antigravity" ? "restarts the session" : "restarts the session on the current Claude Code";
  deps.broadcastToBrowsers(session, {
    type: "error",
    message:
      `${backend} in this session could not switch to ${outcome.model}${running}: ${outcome.error}. ` +
      `Takode ${restart} once it is idle, and it runs on ${outcome.model} from its next message.`,
  });
  deps.restartWhenIdle(
    session.id,
    `to switch it to ${outcome.model}`,
    () => processRunning() && deps.getLauncherSessionInfo(session.id)?.model === outcome.model,
  );
}

function showClaudeModel(
  session: AdapterBrowserRoutingSessionLike,
  model: string,
  contextWindow: number | undefined,
  deps: Pick<AdapterBrowserRoutingDeps, "broadcastToBrowsers" | "persistSession">,
): void {
  session.state.model = model;
  const window = contextWindow ?? inferContextWindowFromModel(model);
  if (window) {
    if (session.state.claude_token_details) {
      session.state.claude_token_details.modelContextWindow = window;
    } else {
      session.state.claude_token_details = {
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        modelContextWindow: window,
      };
    }
  }
  deps.broadcastToBrowsers(session, {
    type: "session_update",
    session: { model, claude_token_details: session.state.claude_token_details },
  });
  deps.persistSession(session);
}

/**
 * Claude Code changes effort mid-session, so a running process applies it from
 * its next request without a relaunch; the launch config carries it to resumes.
 * An empty effort returns to Claude's default; unsupported values are ignored.
 */
export function handleClaudeSetReasoningEffort(
  session: AdapterBrowserRoutingSessionLike,
  effort: string,
  deps: Pick<AdapterBrowserRoutingDeps, "getLauncherSessionInfo" | "broadcastToBrowsers" | "persistSession">,
): void {
  const next = normalizeClaudeReasoningEffort(effort) || null;
  if (!next && effort.trim()) return;
  // Live state appears only after a first change; before that, apply unconditionally (re-applying is harmless).
  if (
    Object.hasOwn(session.state, "claude_reasoning_effort") &&
    (session.state.claude_reasoning_effort ?? null) === next
  )
    return;
  session.claudeSdkAdapter?.sendBrowserMessage({ type: "set_claude_reasoning_effort", effort: next ?? "" });
  session.state.claude_reasoning_effort = next;
  const launchInfo = deps.getLauncherSessionInfo(session.id);
  if (launchInfo) launchInfo.claudeReasoningEffort = next ?? undefined;
  deps.broadcastToBrowsers(session, { type: "session_update", session: { claude_reasoning_effort: next } });
  deps.persistSession(session);
}

export function handleSetPermissionMode(
  session: AdapterBrowserRoutingSessionLike,
  mode: string,
  deps: AdapterBrowserRoutingDeps,
): void {
  const nextMode = normalizeClaudePermissionMode(mode);
  session.claudeSdkAdapter?.sendBrowserMessage({ type: "set_permission_mode", mode: nextMode });
  const uiMode = deriveUiModeForMode("claude", nextMode);
  const askPermission = deriveAskPermissionForMode("claude", nextMode);
  session.state.permissionMode = nextMode;
  session.state.uiMode = uiMode;
  session.state.askPermission = askPermission;
  const launchInfo = deps.getLauncherSessionInfo(session.id);
  if (launchInfo) {
    launchInfo.permissionMode = nextMode;
    launchInfo.askPermission = askPermission;
    launchInfo.uiMode = uiMode;
  }
  deps.broadcastToBrowsers(session, {
    type: "session_update",
    session: { permissionMode: nextMode, uiMode, askPermission },
  });
  deps.persistSession(session);
}

export function handleCodexSetPermissionMode(
  session: AdapterBrowserRoutingSessionLike,
  mode: string,
  deps: AdapterBrowserRoutingDeps,
): void {
  const nextProfile = normalizeCodexPermissionProfile(
    mode,
    isCodexPermissionProfile(session.state.permissionMode) ? session.state.permissionMode : "codex-default",
  );
  if (!nextProfile) return;
  const nextUiMode = "agent";
  if (session.state.permissionMode === nextProfile && session.state.uiMode === nextUiMode) return;
  const isFullAccessMode = nextProfile === "codex-full-access";
  if (session.pendingPermissions.size > 0) {
    const approve = isFullAccessMode;
    for (const [reqId, perm] of session.pendingPermissions) {
      if (session.codexAdapter) {
        session.codexAdapter.sendBrowserMessage({
          type: "permission_response",
          request_id: reqId,
          behavior: approve ? "allow" : "deny",
        });
      }
      if (approve) {
        const approvedMsg: BrowserIncomingMessage = {
          type: "permission_approved",
          id: `approval-${reqId}`,
          request_id: reqId,
          tool_name: perm.tool_name,
          tool_use_id: perm.tool_use_id,
          summary: `${perm.tool_name}`,
          timestamp: Date.now(),
        };
        session.messageHistory.push(approvedMsg);
        deps.broadcastToBrowsers(session, approvedMsg);
      } else {
        deps.broadcastToBrowsers(session, { type: "permission_cancelled", request_id: reqId });
      }
      deps.sessionNotificationDeps.cancelPermissionNotification?.(session.id, reqId);
      deps.emitTakodeEvent(session.id, "permission_resolved", {
        tool_name: perm.tool_name,
        outcome: approve ? "approved" : "denied",
      });
    }
    session.pendingPermissions.clear();
    clearActionAttentionIfNoPermissionsSessionRegistryController(session, deps.sessionNotificationDeps);
  }
  const codexUiMode = nextUiMode;
  const codexAskPermission = !isFullAccessMode;
  session.state.permissionMode = nextProfile;
  session.state.uiMode = codexUiMode;
  session.state.askPermission = codexAskPermission;
  const launchInfo = deps.getLauncherSessionInfo(session.id);
  if (launchInfo) {
    launchInfo.permissionMode = nextProfile;
    launchInfo.askPermission = codexAskPermission;
    launchInfo.uiMode = codexUiMode;
    setLauncherCodexSandbox(launchInfo, nextProfile);
  }
  deps.broadcastToBrowsers(session, {
    type: "session_update",
    session: { permissionMode: nextProfile, uiMode: codexUiMode, askPermission: codexAskPermission },
  });
  deps.persistSession(session);
  deps.requestCodexIntentionalRelaunch(session, "set_permission_mode", 100);
}

function resolveCodexSandboxForPermissionProfile(
  mode: string,
): "read-only" | "workspace-write" | "danger-full-access" | undefined {
  switch (mode) {
    case "codex-custom":
      return undefined;
    case "codex-full-access":
      return "danger-full-access";
    case "codex-default":
    case "codex-auto-review":
    default:
      return "workspace-write";
  }
}

function setLauncherCodexSandbox(
  launchInfo: { codexSandbox?: "read-only" | "workspace-write" | "danger-full-access" },
  mode: string,
): void {
  const sandbox = resolveCodexSandboxForPermissionProfile(mode);
  if (sandbox) {
    launchInfo.codexSandbox = sandbox;
  } else {
    delete launchInfo.codexSandbox;
  }
}

export function handleCodexSetUiMode(
  session: AdapterBrowserRoutingSessionLike,
  _uiMode: "plan" | "agent",
  deps: AdapterBrowserRoutingDeps,
): void {
  const nextProfile = normalizeCodexPermissionProfile(session.state.permissionMode ?? "codex-default");
  if (!nextProfile) return;
  const codexAskPermission = nextProfile !== "codex-full-access";
  if (
    session.state.permissionMode === nextProfile &&
    session.state.uiMode === "agent" &&
    session.state.askPermission === codexAskPermission
  ) {
    return;
  }

  session.state.permissionMode = nextProfile;
  session.state.uiMode = "agent";
  session.state.askPermission = codexAskPermission;
  const launchInfo = deps.getLauncherSessionInfo(session.id);
  if (launchInfo) {
    launchInfo.permissionMode = nextProfile;
    launchInfo.askPermission = codexAskPermission;
    launchInfo.uiMode = "agent";
    setLauncherCodexSandbox(launchInfo, nextProfile);
  }
  deps.broadcastToBrowsers(session, {
    type: "session_update",
    session: { permissionMode: nextProfile, uiMode: "agent", askPermission: codexAskPermission },
  });
  deps.persistSession(session);
  deps.requestCodexIntentionalRelaunch(session, "set_codex_ui_mode", 100);
}

function clearCodexEffectiveReasoningEffort(session: AdapterBrowserRoutingSessionLike): void {
  session.state.codex_effective_reasoning_effort = null;
  session.state.codex_effective_reasoning_effort_reported = false;
}

function rejectUnsupportedCodexReasoning(
  session: AdapterBrowserRoutingSessionLike,
  model: string | undefined,
  effort: string | undefined,
  broadcast: AdapterBrowserRoutingDeps["broadcastToBrowsers"],
): boolean {
  const issue = findCodexReasoningEffortSupportIssue(getCachedCodexModelCatalog()?.models, model, effort);
  if (!issue) return false;
  broadcast(session, { type: "error", message: formatCodexReasoningEffortSupportIssue(issue) });
  return true;
}

export function handleCodexSetModel(
  session: AdapterBrowserRoutingSessionLike,
  model: string,
  deps: Pick<
    AdapterBrowserRoutingDeps,
    "getLauncherSessionInfo" | "broadcastToBrowsers" | "persistSession" | "requestCodexIntentionalRelaunch"
  >,
): void {
  const nextModel = model.trim();
  if (!nextModel || session.state.model === nextModel) return;
  let modelAuthority;
  try {
    modelAuthority = resolveModelAuthority([{ source: "explicit_request", model: nextModel, precedence: 400 }]);
  } catch (error) {
    deps.broadcastToBrowsers(session, {
      type: "error",
      message: error instanceof Error ? error.message : String(error),
    });
    return;
  }
  const launchInfo = deps.getLauncherSessionInfo(session.id);
  const requestedEffort = session.state.codex_reasoning_effort ?? launchInfo?.codexReasoningEffort;
  if (rejectUnsupportedCodexReasoning(session, nextModel, requestedEffort, deps.broadcastToBrowsers)) return;
  const previousModel =
    typeof session.state.model === "string"
      ? session.state.model
      : typeof launchInfo?.model === "string"
        ? launchInfo.model
        : undefined;
  session.state.model = nextModel;
  clearCodexEffectiveReasoningEffort(session);
  markCodexModelSwitchCompactionGuard(session, { previousModel, nextModel });
  if (launchInfo) {
    launchInfo.model = nextModel;
    launchInfo.modelAuthority = modelAuthority;
  }
  deps.broadcastToBrowsers(session, {
    type: "session_update",
    session: {
      model: nextModel,
      codex_effective_reasoning_effort: null,
      codex_effective_reasoning_effort_reported: false,
    },
  });
  deps.persistSession(session);
  deps.requestCodexIntentionalRelaunch(session, "set_model");
}

export function handleCodexSetReasoningEffort(
  session: AdapterBrowserRoutingSessionLike,
  effort: string,
  deps: Pick<
    AdapterBrowserRoutingDeps,
    "getLauncherSessionInfo" | "broadcastToBrowsers" | "persistSession" | "requestCodexIntentionalRelaunch"
  >,
): void {
  const normalized = effort.trim().toLowerCase();
  const next = normalized || undefined;
  if (next && !isSafeCodexReasoningEffort(next)) return;
  if (session.state.codex_reasoning_effort === next) return;
  const launchInfo = deps.getLauncherSessionInfo(session.id);
  if (
    rejectUnsupportedCodexReasoning(session, session.state.model ?? launchInfo?.model, next, deps.broadcastToBrowsers)
  )
    return;
  session.state.codex_reasoning_effort = next;
  clearCodexEffectiveReasoningEffort(session);
  if (launchInfo) launchInfo.codexReasoningEffort = next;
  deps.broadcastToBrowsers(session, {
    type: "session_update",
    session: {
      codex_reasoning_effort: next,
      codex_effective_reasoning_effort: null,
      codex_effective_reasoning_effort_reported: false,
    },
  });
  deps.persistSession(session);
  deps.requestCodexIntentionalRelaunch(session, "set_codex_reasoning_effort");
}

export function handleCodexSetServiceTier(
  session: AdapterBrowserRoutingSessionLike,
  serviceTier: string | null,
  deps: Pick<AdapterBrowserRoutingDeps, "getLauncherSessionInfo" | "broadcastToBrowsers" | "persistSession">,
): void {
  const normalized = typeof serviceTier === "string" ? serviceTier.trim() : "";
  const next = normalized || null;
  if ((session.state.codex_service_tier ?? null) === next) return;
  session.state.codex_service_tier = next;
  const launchInfo = deps.getLauncherSessionInfo(session.id);
  if (launchInfo) launchInfo.codexServiceTier = next;
  session.codexAdapter?.sendBrowserMessage({
    type: "set_codex_service_tier",
    serviceTier: next,
  } as any);
  deps.broadcastToBrowsers(session, {
    type: "session_update",
    session: { codex_service_tier: next },
  });
  deps.persistSession(session);
}

export function handleSetAskPermission(
  session: AdapterBrowserRoutingSessionLike,
  askPermission: boolean,
  deps: AdapterBrowserRoutingDeps,
): void {
  if (session.backendType === "codex") {
    const uiMode = "agent";
    const newMode = askPermission ? "codex-default" : "codex-full-access";
    if (session.state.askPermission === askPermission && session.state.permissionMode === newMode) return;
    session.state.askPermission = askPermission;
    session.state.permissionMode = newMode;
    session.state.uiMode = uiMode;
    const launchInfo = deps.getLauncherSessionInfo(session.id);
    if (launchInfo) {
      launchInfo.permissionMode = newMode;
      launchInfo.askPermission = askPermission;
    }
    deps.broadcastToBrowsers(session, {
      type: "session_update",
      session: { askPermission, permissionMode: newMode, uiMode },
    });
    deps.persistSession(session);
    deps.requestCodexIntentionalRelaunch(session, "set_ask_permission");
    return;
  }
  session.state.askPermission = askPermission;
  const currentMode = session.state.permissionMode || "acceptEdits";
  const uiMode = deriveUiModeForMode("claude", currentMode);
  const newMode = askPermission
    ? currentMode === "bypassPermissions" || currentMode === "dontAsk"
      ? "acceptEdits"
      : currentMode
    : "bypassPermissions";
  session.state.permissionMode = newMode;
  deps.broadcastToBrowsers(session, {
    type: "session_update",
    session: { askPermission, permissionMode: newMode, uiMode },
  });
  deps.persistSession(session);
  if (usesSdkAdapter(session.backendType) && session.claudeSdkAdapter) {
    session.claudeSdkAdapter.sendBrowserMessage({ type: "set_permission_mode", mode: newMode });
    const launchInfo = deps.getLauncherSessionInfo(session.id);
    if (launchInfo) launchInfo.permissionMode = newMode;
  } else {
    deps.onPermissionModeChanged?.(session.id, newMode);
  }
}
