import type { CliLauncher } from "../cli-launcher.js";
import type { WsBridge } from "../ws-bridge.js";
import type { SessionStore } from "../session-store.js";
import type { WorktreeTracker } from "../worktree-tracker.js";
import type { TerminalManager } from "../terminal-manager.js";
import type { PerfTracer } from "../perf-tracer.js";
import type { FrontendAvailabilityChecker } from "../frontend-availability.js";
import type { PreparedFrontendRestart } from "../frontend-restart-preparation.js";
import type { TakodeRuntimeBuildIdentity } from "../build-identity.js";

export type ResolvedSession = NonNullable<ReturnType<CliLauncher["getSession"]>>;

export type RequiredAuthResult = { callerId: string; caller: ResolvedSession } | { response: Response };

export type OptionalAuthResult = { callerId: string; caller: ResolvedSession } | { response: Response } | null;

export type UiMode = "plan" | "agent";

export interface InitialModeState {
  permissionMode: string;
  askPermission: boolean;
  uiMode: UiMode;
}

export interface RouteContext {
  launcher: CliLauncher;
  wsBridge: WsBridge;
  sessionStore: SessionStore;
  worktreeTracker: WorktreeTracker;
  terminalManager: TerminalManager;
  prPoller?: import("../pr-poller.js").PRPoller;
  recorder?: import("../recorder.js").RecorderManager;
  cronScheduler?: import("../cron-scheduler.js").CronScheduler;
  imageStore?: import("../image-store.js").ImageStore;
  localImageVariantStore?: import("../local-image-variant-store.js").LocalImageVariantStore;
  pushoverNotifier?: import("../pushover.js").PushoverNotifier;
  timerManager?: import("../timer-manager.js").TimerManager;
  resourceLeaseManager?: import("../resource-lease-manager.js").ResourceLeaseManager;
  modelProvenanceMigrationAcknowledgementStore?: import("../model-provenance-migration-acknowledgement-store.js").ModelProvenanceMigrationAcknowledgementStore;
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
    /** The user's presence, going ahead on unanswered questions and stalled-item nudges. */
    userAttention?: import("../user-attention-services.js").UserAttentionServices;
    /** `takode exec`: commands sessions run on any machine with a Takode node. */
    hostExec?: import("../remote-host/host-exec.js").HostExec;
  };
  perfTracer?: PerfTracer;
  checkFrontendAvailability?: FrontendAvailabilityChecker;

  resolveId: (raw: string) => string | null;
  authenticateTakodeCaller: (
    c: import("hono").Context,
    options?: { requireOrchestrator?: boolean },
  ) => RequiredAuthResult;
  authenticateCompanionCallerOptional: (c: import("hono").Context) => OptionalAuthResult;

  execAsync: (command: string, cwd: string, opts?: { maxBuffer?: number }) => Promise<string>;
  execCaptureStdoutAsync: (command: string, cwd: string, opts?: { maxBuffer?: number }) => Promise<string>;
  pathExists: (path: string) => Promise<boolean>;

  ROUTES_DIR: string;
  WEB_DIR: string;
  buildOrchestratorSystemPrompt: (backend: "claude" | "codex" | "claude-sdk" | "antigravity") => string;
  resolveInitialModeState: (
    backend: "claude" | "codex" | "claude-sdk" | "antigravity",
    requestedPermissionMode: unknown,
    askPermissionRequested: boolean,
  ) => InitialModeState;
}
