import type { SdkSessionInfo } from "./session-info.js";
import { type PauseableSession, isSessionPaused } from "./session-pause.js";
import { sessionTag } from "./session-tag.js";

/** The parts of a bridge session that say whether work waits for a backend. */
export interface WaitingWorkSession {
  isGenerating: boolean;
  pendingMessages: readonly unknown[];
  pendingCodexInputs: readonly unknown[];
  pendingCodexTurns: ReadonlyArray<{ status?: string }>;
}

export interface HostReturnLaunchesDeps {
  sessions: () => SdkSessionInfo[];
  session: (sessionId: string) => SdkSessionInfo | undefined;
  bridgeSession: (sessionId: string) => (PauseableSession & WaitingWorkSession) | undefined;
  isBackendAttached: (sessionId: string) => boolean;
  /** Why no process can start on the host now, or null when it can (`HostLinkManager.startBlocker`). */
  startBlocker: (hostId: string) => string | null;
  /** Whether the host still runs the process, which the session then keeps or takes over instead of a new one. */
  hasProcess: (hostId: string, procId: string) => boolean;
  /** Start the session's backend process. */
  launch: (sessionId: string) => Promise<{ ok: boolean; error?: string }>;
  /** Ask for a launch, which comes back here through {@link HostReturnLaunches.relaunch}. */
  requestRelaunch: (sessionId: string) => void;
  /** A launch failed for a reason of its own. */
  failed: (sessionId: string, message: string) => void;
}

/**
 * Whether a session without a backend needs one now: input is held for it, or
 * it shows a turn as running that nothing is left to end.
 */
export function workWaitsForBackend(session: WaitingWorkSession): boolean {
  return (
    session.isGenerating ||
    session.pendingMessages.length > 0 ||
    session.pendingCodexInputs.length > 0 ||
    session.pendingCodexTurns.some((turn) => turn.status !== "completed")
  );
}

/**
 * Launches of sessions whose machine may be away. No process can start on a
 * machine that is offline or restarting for an update, so such a launch is not
 * tried; once the machine can start processes again, every session there with
 * work waiting is launched. What waits is read from the sessions then, not
 * remembered here, so it also covers input held since before a server restart.
 */
export class HostReturnLaunches {
  /** How often each host went offline, to tell a launch its outage cut off from one that failed by itself. */
  private readonly outages = new Map<string, number>();

  constructor(private readonly deps: HostReturnLaunchesDeps) {}

  /** Launch the session, or leave it for when its machine is back. */
  async relaunch(sessionId: string): Promise<void> {
    const hostId = this.deps.session(sessionId)?.hostId;
    const blocker = hostId ? this.deps.startBlocker(hostId) : null;
    if (blocker) {
      console.log(`[server] Session ${sessionTag(sessionId)} waits to start: its machine ${blocker}`);
      return;
    }
    const outages = this.outages.get(hostId ?? "") ?? 0;
    const result = await this.deps.launch(sessionId);
    if (result.ok) return;
    if (!hostId || (this.outages.get(hostId) ?? 0) === outages) {
      this.deps.failed(sessionId, result.error ?? "the relaunch failed");
      return;
    }
    console.log(`[server] Session ${sessionTag(sessionId)} waits to start: its machine went offline meanwhile`);
    // It may be back already, in which case nothing else would start the session.
    if (this.isWaiting(this.deps.session(sessionId))) this.deps.requestRelaunch(sessionId);
  }

  /** A host connected, dropped off, or its update ended without a restart. */
  hostChanged(host: { hostId: string; online: boolean }): void {
    if (!host.online) {
      this.outages.set(host.hostId, (this.outages.get(host.hostId) ?? 0) + 1);
      return;
    }
    if (this.deps.startBlocker(host.hostId)) return;
    for (const info of this.deps.sessions()) {
      if (info.hostId === host.hostId && this.isWaiting(info)) this.deps.requestRelaunch(info.sessionId);
    }
  }

  /** Whether the session has work waiting and nothing but a launch would get it going. */
  private isWaiting(info: SdkSessionInfo | undefined): boolean {
    if (!info?.hostId || info.archived || info.killedByIdleManager) return false;
    if (this.deps.startBlocker(info.hostId) || this.deps.isBackendAttached(info.sessionId)) return false;
    if (info.hostProcId && this.deps.hasProcess(info.hostId, info.hostProcId)) return false;
    const session = this.deps.bridgeSession(info.sessionId);
    if (!session || isSessionPaused(session)) return false;
    // These wait for the user's Resume, which launches them.
    if (session.state.backend_state === "broken" || session.state.backend_state === "recovery_suppressed") return false;
    return workWaitsForBackend(session);
  }
}
