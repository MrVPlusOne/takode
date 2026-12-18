import type { Context } from "hono";
import type { MessageDeliveryRecord, MessageDeliveryTracker } from "../message-delivery-tracker.js";
import { inferThreadRouteFromTextContent } from "../thread-routing-metadata.js";
import type { WsBridge } from "../ws-bridge.js";
import type { RequiredAuthResult } from "./context.js";

/**
 * The first message for a session a leader creates (`takode spawn --message`).
 *
 * It travels inside the create request and the server delivers it as soon as
 * the session exists, so it reaches the new session even when the command that
 * asked is gone by then. Creating a worktree can take minutes, longer than a
 * connection or a leader's command may last; when the spawn command sent the
 * message itself after creation, such a spawn created the worker and lost the
 * message.
 */
export interface InitialMessage {
  content: string;
  /** The authenticated leader sending it. */
  senderSessionId: string;
  senderIsLeader: boolean;
  senderLabel?: string;
}

/** What happened to an initial message, as `takode send` reports a message's delivery. */
export interface InitialMessageDelivery {
  delivery: ReturnType<WsBridge["injectUserMessage"]>;
  /** Set when the message waits for the session to start; the sender can follow it until it arrives or fails. */
  messageDelivery?: MessageDeliveryRecord;
}

/**
 * Read `initialMessage: { content, senderLabel? }` from a create request body.
 * Checked before anything is created, so a refused message never leaves a
 * session behind without it. Only an authenticated session may send one, as
 * itself, and only a leader may send one to a new leader.
 */
export function parseInitialMessage(
  c: Context,
  body: Record<string, unknown>,
  deps: {
    authenticateTakodeCaller: (c: Context) => RequiredAuthResult;
    resolveId: (ref: string) => string | null;
  },
): { initialMessage?: InitialMessage } | { response: Response } {
  const raw = body.initialMessage;
  if (raw === undefined) return {};
  const fields = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const content = typeof fields.content === "string" ? fields.content : "";
  if (!content.trim()) return { response: c.json({ error: "initialMessage.content is required" }, 400) };

  const auth = deps.authenticateTakodeCaller(c);
  if ("response" in auth) return auth;
  if (typeof body.createdBy === "string" && deps.resolveId(body.createdBy) !== auth.callerId) {
    return { response: c.json({ error: "createdBy does not match the session sending initialMessage" }, 403) };
  }
  const senderIsLeader = auth.caller.isOrchestrator === true;
  if (body.role === "orchestrator" && !senderIsLeader) {
    return { response: c.json({ error: "Only leader sessions can send messages to a leader" }, 403) };
  }
  const senderLabel = typeof fields.senderLabel === "string" ? fields.senderLabel.trim() : "";
  return {
    initialMessage: {
      content,
      senderSessionId: auth.callerId,
      senderIsLeader,
      ...(senderLabel ? { senderLabel } : {}),
    },
  };
}

/**
 * Deliver an initial message to its new session, like `takode send`: a message
 * that waits for the session to start is tracked, and a leader hears when it
 * arrives or fails if its spawn command is not there to wait for that (pass the
 * create request's `signal`, which aborts when the caller is gone).
 */
export function deliverInitialMessage(
  deps: { wsBridge: Pick<WsBridge, "injectUserMessage">; messageDeliveries?: MessageDeliveryTracker },
  sessionId: string,
  message: InitialMessage,
  callerSignal?: AbortSignal,
): InitialMessageDelivery {
  const threadRoute = inferThreadRouteFromTextContent(message.content) ?? undefined;
  const agentSource = {
    sessionId: message.senderSessionId,
    ...(message.senderLabel ? { sessionLabel: message.senderLabel } : {}),
  };
  const delivery = deps.wsBridge.injectUserMessage(sessionId, message.content, agentSource, undefined, threadRoute, {
    autoPauseSourceKind: "manual",
  });
  if (delivery !== "queued" || !deps.messageDeliveries) return { delivery };
  const messageDelivery = deps.messageDeliveries.track({
    targetSessionId: sessionId,
    senderSessionId: message.senderSessionId,
    content: message.content,
    questId: threadRoute?.questId,
    followUp: message.senderIsLeader,
    senderWaits: !callerSignal?.aborted,
  });
  return { delivery, messageDelivery };
}
