import { hostIsOnline } from "../remote-host/session-machine.js";
import { flushHeldSdkMessages } from "./claude-sdk-adapter-lifecycle-controller.js";
import {
  queueCodexPendingStartBatch,
  trySteerPendingCodexInputs,
  type CodexRecoveryOrchestratorDeps,
} from "./codex-recovery-orchestrator.js";

/** Whether the session runs on a remote host that is offline, so input written to its backend now may be lost. */
export function isSessionHostOffline(session: { state: { host_id?: string } } | undefined): boolean {
  const hostId = session?.state.host_id;
  return !!hostId && !hostIsOnline(hostId);
}

/**
 * Hand over the input held while a session's host was offline to the backend
 * that kept running there. A backend the host lost instead disconnects, and
 * its relaunch takes the input.
 */
export function deliverInputHeldForHost(session: any, codexDeps: CodexRecoveryOrchestratorDeps): void {
  flushHeldSdkMessages(session);
  if (!session.codexAdapter || trySteerPendingCodexInputs(session, "host_online", codexDeps)) return;
  // A turn that takes no more input now is followed by the queued one when it ends.
  if (!session.codexAdapter.getCurrentTurnId()) queueCodexPendingStartBatch(session, "host_online", codexDeps);
}
