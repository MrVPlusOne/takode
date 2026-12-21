import type {
  BrowserOutgoingMessage,
  CodexAutoPauseInputSourceKind,
  ProgrammaticHistoryFollowUp,
  TakodeHerdBatchSnapshot,
} from "../session-types.js";
import type { ThreadRouteMetadata } from "../thread-routing-metadata.js";

type ProgrammaticUserMessage = Extract<BrowserOutgoingMessage, { type: "user_message" }>;

/** How a message Takode or another session injects into a session is delivered and recorded. */
export interface ProgrammaticUserMessageOptions {
  annotations?: ProgrammaticUserMessage["annotations"];
  deliveryContent?: ProgrammaticUserMessage["deliveryContent"];
  /** Stored images the message carries; with deliveryContent, that text must name where they are. */
  imageRefs?: ProgrammaticUserMessage["imageRefs"];
  historyFollowUps?: ProgrammaticHistoryFollowUp[];
  timerFiring?: ProgrammaticUserMessage["timerFiring"];
  replyContext?: ProgrammaticUserMessage["replyContext"];
  /** A leader note that asks for no reply (`takode send --no-reply`). */
  noReply?: boolean;
  sessionId?: string;
  vscodeSelection?: ProgrammaticUserMessage["vscodeSelection"];
  /** Safe human controls, such as answering a pending prompt, may bypass pause. */
  bypassPause?: boolean;
  /** Server-only source classification for Codex result-error auto-pause. */
  autoPauseSourceKind?: CodexAutoPauseInputSourceKind;
  /** Persisted server-only freshness proof for a deferred Thread Outcome Reminder. */
  leaderThreadOutcomeReminderGuard?: ProgrammaticUserMessage["leaderThreadOutcomeReminderGuard"];
  /** Runs only after the routed message is accepted without throwing. */
  afterAccepted?: () => void;
  /** Runs when routing is dropped, rejected, or throws before acceptance. */
  afterRejected?: (reason: "dropped" | "route_rejected" | "route_failed") => void;
}

/** The user message an injected text becomes, with its source, herd batch, thread and options. */
export function buildProgrammaticUserMessage(
  content: string,
  agentSource: { sessionId: string; sessionLabel?: string } | undefined,
  takodeHerdBatch: TakodeHerdBatchSnapshot | undefined,
  threadRoute: ThreadRouteMetadata | undefined,
  options: ProgrammaticUserMessageOptions | undefined,
): ProgrammaticUserMessage {
  return {
    type: "user_message",
    content,
    ...(options?.annotations ? { annotations: options.annotations } : {}),
    ...(options?.deliveryContent ? { deliveryContent: options.deliveryContent } : {}),
    ...(options?.imageRefs?.length ? { imageRefs: options.imageRefs } : {}),
    ...(options?.historyFollowUps?.length ? { historyFollowUps: options.historyFollowUps } : {}),
    ...(options?.timerFiring ? { timerFiring: options.timerFiring } : {}),
    ...(options?.replyContext ? { replyContext: options.replyContext } : {}),
    ...(options?.noReply ? { noReply: true } : {}),
    ...(options?.sessionId ? { session_id: options.sessionId } : {}),
    ...(options?.vscodeSelection ? { vscodeSelection: options.vscodeSelection } : {}),
    ...(options?.autoPauseSourceKind ? { autoPauseSourceKind: options.autoPauseSourceKind } : {}),
    ...(options?.leaderThreadOutcomeReminderGuard
      ? { leaderThreadOutcomeReminderGuard: options.leaderThreadOutcomeReminderGuard }
      : {}),
    ...(agentSource ? { agentSource } : {}),
    ...(takodeHerdBatch ? { takodeHerdBatch } : {}),
    ...(threadRoute ? { threadKey: threadRoute.threadKey } : {}),
    ...(threadRoute?.questId ? { questId: threadRoute.questId } : {}),
    ...(threadRoute?.threadRefs?.length ? { threadRefs: threadRoute.threadRefs } : {}),
  };
}
