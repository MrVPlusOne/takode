import { serverWorkAdmission } from "../server-work-admission.js";
import {
  injectUserMessage,
  type BrowserTransportDeps,
  type ProgrammaticUserMessageOptions,
} from "./browser-transport-controller.js";
import { prepareProgrammaticCodexAutoPauseDelivery } from "./codex-result-error-auto-pause-delivery.js";
import type { BrowserIncomingMessage, TakodeHerdBatchSnapshot, ThreadRef } from "../session-types.js";
import { buildProgrammaticUserMessage, isSessionPaused, queuePausedUserMessage } from "../session-pause.js";
import type { Session } from "./ws-bridge-session.js";

export type ProgrammaticUserMessageDeliveryStatus = "sent" | "queued" | "paused_queued" | "dropped";

interface ProgrammaticUserMessageDeliveryDeps {
  broadcastToBrowsers: (session: Session, msg: BrowserIncomingMessage) => void;
  persistSession: (session: Session) => void;
  getBrowserTransportDeps: () => BrowserTransportDeps;
  pruneStaleBoardStalledHerdBatch: (
    session: Session,
    batch: TakodeHerdBatchSnapshot | undefined,
  ) => { batch?: TakodeHerdBatchSnapshot; content?: string; changed: boolean };
  syncBackendTypeFromLauncher: (session: Session, reason: string) => void;
}

export function deliverProgrammaticUserMessage(
  session: Session,
  content: string,
  agentSource: { sessionId: string; sessionLabel?: string } | undefined,
  takodeHerdBatch: TakodeHerdBatchSnapshot | undefined,
  threadRoute: { threadKey: string; questId?: string; threadRefs?: ThreadRef[] } | undefined,
  options: ProgrammaticUserMessageOptions | undefined,
  deps: ProgrammaticUserMessageDeliveryDeps,
): ProgrammaticUserMessageDeliveryStatus {
  const stopping = serverWorkAdmission.isStopping() && !serverWorkAdmission.isPreservingQueuedWork();
  if (stopping || session.unreadableHistory !== undefined) {
    notifyProgrammaticMessageRejected(options, "route_rejected");
    return "dropped";
  }
  let deliveryContent = content;
  let deliveryBatch = takodeHerdBatch;
  if (agentSource?.sessionId === "herd-events" && deliveryBatch) {
    const pruned = deps.pruneStaleBoardStalledHerdBatch(session, deliveryBatch);
    if (pruned.changed) {
      if (!pruned.content || !pruned.batch) {
        notifyProgrammaticMessageRejected(options, "dropped");
        return "dropped";
      }
      deliveryContent = pruned.content;
      deliveryBatch = pruned.batch;
    }
  }

  if (isSessionPaused(session) && !options?.bypassPause) {
    const message = buildProgrammaticUserMessage({
      content: deliveryContent,
      agentSource,
      takodeHerdBatch: deliveryBatch,
      threadRoute,
      options,
    });
    const queued = queuePausedUserMessage(session, "programmatic", message);
    deps.broadcastToBrowsers(session, { type: "session_update", session: { pause: session.state.pause } });
    deps.persistSession(session);
    if (queued) notifyProgrammaticMessageAccepted(options);
    return "paused_queued";
  }

  const autoPauseDelivery = prepareProgrammaticCodexAutoPauseDelivery(
    session,
    {
      content: deliveryContent,
      agentSource,
      takodeHerdBatch: deliveryBatch,
      threadRoute,
      options,
    },
    deps,
  );
  if (autoPauseDelivery.status === "held") {
    notifyProgrammaticMessageAccepted(options);
    return "paused_queued";
  }

  deps.syncBackendTypeFromLauncher(session, "inject_user_message");
  return injectUserMessage(
    session,
    deliveryContent,
    agentSource,
    deliveryBatch,
    deps.getBrowserTransportDeps(),
    threadRoute,
    autoPauseDelivery.options,
  );
}

function notifyProgrammaticMessageAccepted(options: ProgrammaticUserMessageOptions | undefined): void {
  try {
    options?.afterAccepted?.();
  } catch (error) {
    console.warn(
      `[ws-bridge] Programmatic message acceptance callback failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function notifyProgrammaticMessageRejected(
  options: ProgrammaticUserMessageOptions | undefined,
  reason: "dropped" | "route_rejected" | "route_failed",
): void {
  try {
    options?.afterRejected?.(reason);
  } catch (error) {
    console.warn(
      `[ws-bridge] Programmatic message rejection callback failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
