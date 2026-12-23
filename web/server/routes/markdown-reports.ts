import { normalizeThreadTarget } from "../../shared/thread-routing.js";
import { threadAddress } from "../../shared/topic-thread-key.js";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import {
  MAX_MARKDOWN_REPORT_BYTES,
  validateMarkdownReportContent,
  type MarkdownReportMessage,
  type SharedArtifactMeta,
} from "../../shared/markdown-report.js";
import { leaderResponseOriginalThreadKey } from "../../shared/leader-thread-response-routing.js";
import { buildLeaderThreadResponseState } from "../leader-thread-response.js";
import { recordReportUnreadNotification } from "../bridge/session-notification-controller.js";
import type { RouteContext } from "./context.js";
import { sideQuestOf } from "../side-quest.js";
import type { GuidedReviewMeta } from "../../shared/guided-review.js";
import { getArtifactLibrary, type ArtifactLibrary } from "../artifact-library.js";

/** How long publication waits for the Library to save the report, so the receipt can link it. */
const LIBRARY_CAPTURE_WAIT_MS = 3_000;

/** Publication accepts bytes already read by the authenticated agent; it never reads a server path. */
export function createMarkdownReportRoutes(
  ctx: RouteContext,
  library: () => ArtifactLibrary | null = getArtifactLibrary,
) {
  const api = new Hono();
  api.use("/takode/reports", bodyLimit({ maxSize: MAX_MARKDOWN_REPORT_BYTES * 6 + 8192 }));
  api.post("/takode/reports", async (c) => {
    const auth = ctx.authenticateTakodeCaller(c);
    if ("response" in auth) return auth.response;
    const session = ctx.wsBridge.getSession(auth.callerId);
    if (!session || auth.caller.archived) return c.json({ error: "Publishing session is unavailable." }, 409);
    try {
      const body = await c.req.json();
      validateMarkdownReportContent(body.content);
      if (typeof body.sourcePath !== "string" || !isAbsolute(body.sourcePath) || body.sourcePath.includes("\0")) {
        throw new Error("An exact absolute source path is required.");
      }
      const receipt = publishSessionReport(ctx, auth.callerId, session, {
        content: body.content,
        sourcePath: body.sourcePath,
        threadKey: body.threadKey,
        sessionId: body.sessionId,
        responsibleWorkerId: body.responsibleWorkerId,
      });
      if ("error" in receipt) return c.json({ error: receipt.error }, receipt.status);
      const artifact = await libraryArtifactOf(library(), session.id, receipt.message.id);
      return c.json(
        {
          reportId: receipt.message.id,
          sessionId: session.id,
          threadKey: threadAddress(receipt.message.threadKey),
          sha256: receipt.message.source.sha256,
          bytes: Buffer.byteLength(receipt.message.content, "utf8"),
          ...(receipt.answers.length ? { answers: receipt.answers } : {}),
          ...(artifact ? { artifact } : {}),
        },
        201,
      );
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "Invalid Markdown report." }, 400);
    }
  });
  return api;
}

/**
 * Publish a report into the caller's own session: history, live browsers, and an unread result
 * for leaders. Shared by Markdown reports, guided reviews and shared drafts. Throws on invalid
 * input; returns an error with a status for authority problems.
 */
export function publishSessionReport(
  ctx: RouteContext,
  callerId: string,
  session: NonNullable<ReturnType<RouteContext["wsBridge"]["getSession"]>>,
  input: {
    content: string;
    sourcePath: string;
    threadKey: unknown;
    sessionId?: unknown;
    responsibleWorkerId?: unknown;
    guidedReview?: GuidedReviewMeta;
    sharedDraft?: SharedArtifactMeta;
    sharedReport?: SharedArtifactMeta;
    /** What the unread entry previews, when not the content (a draft's text without its block headers). */
    unreadText?: string;
  },
):
  | {
      message: MarkdownReportMessage;
      /** The user's requests in the thread it counts as the answer to (`settledWithoutAnswer`). */
      answers: string[];
    }
  | { error: string; status: 400 | 403 } {
  const requestedThreadKey = readThread(input.threadKey);
  // A side quest's report belongs where the user asked, as its results do (see sideQuestOf).
  const isLeader = ctx.launcher.getSession(callerId)?.isOrchestrator === true;
  const threadKey =
    (isLeader && sideQuestOf(session.messageHistory, callerId, requestedThreadKey)?.threadKey) || requestedThreadKey;
  // A leader's Main is only its log: its reports go in the thread they are about.
  if (threadKey === "main" && isLeader) {
    return {
      error:
        "Leaders don't publish reports in Main: Main is your log, and the user's Home lists threads. " +
        'Publish with --thread q-N or --thread t-N (open one with takode thread new "<subject>").',
      status: 400,
    };
  }
  if (input.sessionId !== undefined && input.sessionId !== callerId) {
    return { error: "Reports can only be published into the caller's own session.", status: 403 };
  }
  const requestedWorker = input.responsibleWorkerId;
  const workerId = requestedWorker === undefined ? undefined : ctx.resolveId(String(requestedWorker));
  if (requestedWorker !== undefined && (!workerId || !eligibleWorker(ctx, callerId, workerId))) {
    return { error: "The responsible worker must belong to the publishing session.", status: 403 };
  }
  const id = crypto.randomUUID();
  const message: MarkdownReportMessage = {
    type: "markdown_report",
    id,
    timestamp: Date.now(),
    content: input.content,
    threadKey,
    ...(threadKey !== "main" ? { questId: threadKey } : {}),
    source: {
      sessionId: callerId,
      reportId: id,
      sourcePath: input.sourcePath,
      sha256: createHash("sha256").update(input.content, "utf8").digest("hex"),
      ...(workerId ? { responsibleWorkerId: workerId } : {}),
    },
    ...(input.guidedReview ? { guidedReview: input.guidedReview } : {}),
    ...(input.sharedDraft ? { sharedDraft: input.sharedDraft } : {}),
    ...(input.sharedReport ? { sharedReport: input.sharedReport } : {}),
  };
  const answers =
    isLeader && leaderResponseOriginalThreadKey({ threadKey })
      ? buildLeaderThreadResponseState(session, threadKey).projection.pendingMessages.map((m) => m.userMessageId)
      : [];
  session.messageHistory.push(message);
  ctx.wsBridge.persistSessionById(session.id);
  ctx.wsBridge.broadcastToSession(session.id, message);
  ctx.wsBridge.refreshSessionConversation(session.id);
  if (ctx.launcher.getSession(session.id)?.isOrchestrator) {
    recordReportUnreadNotification(
      session,
      input.unreadText ? { ...message, content: input.unreadText } : message,
      ctx.wsBridge.getSessionNotificationDeps(),
    );
  }
  return { message, answers };
}

/**
 * The Library artifact a just-published report was saved as, so the agent can link it and its
 * sections from the answer beside it. The Library saves reports shortly after publication; when it
 * takes longer than a moment (it is still reading history at startup), the receipt goes without.
 */
async function libraryArtifactOf(
  lib: ArtifactLibrary | null,
  sessionId: string,
  messageId: string,
): Promise<{ id: string; title: string; version: number } | undefined> {
  if (!lib) return undefined;
  lib.sessionSaved(sessionId);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = await Promise.race([
    lib.idle().then(() => true),
    new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), LIBRARY_CAPTURE_WAIT_MS);
    }),
  ]).catch((error: Error) => {
    console.warn(`[markdown-reports] Library capture failed for ${messageId}:`, error.message);
    return false;
  });
  clearTimeout(timer);
  if (!waited) return undefined;
  const marker = lib.store.markersForMessage(sessionId, messageId)[0]?.marker;
  return marker ? { id: marker.id, title: marker.title, version: marker.version } : undefined;
}

function readThread(value: unknown): string {
  const target = typeof value === "string" ? normalizeThreadTarget(value) : null;
  if (!target) throw new Error("Choose main, an exact quest thread or a topic thread.");
  return target.threadKey;
}

function eligibleWorker(ctx: RouteContext, publisherId: string, workerId: string): boolean {
  const worker = ctx.launcher.getSession(workerId);
  return (
    !!worker &&
    !worker.archived &&
    !worker.isOrchestrator &&
    (workerId === publisherId || worker.herdedBy === publisherId)
  );
}
