import type { RecorderManager } from "./recorder.js";
import type { CodexResumeSnapshot } from "./codex-adapter-utils.js";
import type { CapturedInstructionContent } from "../shared/codex-instruction-content.js";

export type CodexInstructionSourceKind = "global" | "project" | "unknown";

export interface CodexInstructionSourceSnapshot {
  /** Environment-native path Codex reported as loaded. */
  path: string;
  kind: CodexInstructionSourceKind;
  /** Original user-global source copied into the isolated session home. */
  sourcePath?: string;
  delivery?: "copied_snapshot" | "direct";
}

export interface CodexConfigLayerSourceSnapshot {
  kind: "user" | "project" | "system" | "session_flags" | "managed" | "legacy_managed" | "unknown";
  path?: string;
  label?: string;
  profile?: string;
}

export interface CodexInstructionSnapshot {
  threadId: string;
  capturedAt: number;
  lifecycle: "thread_start" | "thread_resume";
  instructionSourcesReported: boolean;
  instructionSources: CodexInstructionSourceSnapshot[];
  configLayers: CodexConfigLayerSourceSnapshot[];
  developerInstructionsConfigured: boolean;
  /** Internal retained bodies. Never included in session metadata projections. */
  contents?: {
    generated: CapturedInstructionContent;
    sources: CapturedInstructionContent[];
    /** Private initialization evidence, never exposed by metadata or source-detail responses. */
    evidence?: import("./codex-instruction-content.js").CodexInstructionCaptureEvidence;
  };
}

export interface CodexAdapterOptions {
  /** Stable recovery context restored by Codex before post-compaction sampling. */
  recoveryRole?: "leader" | "standard";
  model?: string;
  cwd?: string;
  approvalMode?: string;
  askPermission?: boolean;
  uiMode?: "plan" | "agent";
  sandbox?: "read-only" | "workspace-write" | "danger-full-access";
  reasoningEffort?: string;
  /** Per-turn Codex app-server reasoning summary mode. Undefined preserves app-server defaults. */
  reasoningSummary?: "auto" | "concise" | "detailed";
  /** Codex app-server service tier for future turns. null/undefined means Standard. */
  serviceTier?: string | null;
  /** Opens an MCP sign-in callback on the machine running the session; returns its HTTP status. */
  deliverMcpOAuthCallback?: (callbackUrl: string) => Promise<number>;
  /** If provided, resume an existing thread instead of starting a new one. */
  threadId?: string;
  /** If provided, initialization must resume this exact thread and must not fall back to a fresh thread. */
  requireResumeThreadId?: string;
  /** Optional recorder for raw message capture. */
  recorder?: RecorderManager;
  /** Companion instructions injected via session-scoped Codex config before thread start/resume. */
  instructions?: string;
  /** How `instructions` differ from those the resumed conversation follows, when they do. */
  instructionChange?: import("./instruction-change-notice.js").CodexInstructionChange;
  /** Safe launcher-known provenance used to classify Codex-reported instruction sources. */
  instructionContext?: import("./codex-instruction-snapshot.js").CodexInstructionContext;
  /** Optional stderr/context captured by the launcher for early startup failures. */
  failureContextProvider?: () => string | null;
  /**
   * The process is an app-server a previous coordinator started and
   * initialized, still running on a remote host after a coordinator restart.
   * The adapter joins its loaded thread instead of initializing it again.
   */
  reattach?: boolean;
  /** Codex requests the previous coordinator never answered; handled again after a reattach. */
  unansweredServerRequests?: import("./codex-jsonrpc-transport.js").JsonRpcRequest[];
  /** Called whenever the Codex requests awaiting an answer change, so they can be saved for a reattach. */
  onUnansweredServerRequestsChange?: (requests: import("./codex-jsonrpc-transport.js").JsonRpcRequest[]) => void;
  /** The image count saved for the session's thread (see `codex-image-compaction.ts`). */
  contextImages?: import("./codex-image-compaction.js").CodexContextImages;
  /** Called when the thread's image count changes, so a relaunch resuming the thread keeps it. */
  onContextImagesChange?: (state: import("./codex-image-compaction.js").CodexContextImages) => void;
}

export interface CodexSessionMeta {
  cliSessionId?: string;
  model?: string;
  cwd?: string;
  resumeSnapshot?: CodexResumeSnapshot | null;
  instructionSnapshot?: CodexInstructionSnapshot;
  /** The thread to resume was not saved on this machine, so a fresh thread started instead. */
  resumedThreadMissing?: boolean;
}
