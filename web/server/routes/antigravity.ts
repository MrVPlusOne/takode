import { createHash } from "node:crypto";
import { Hono } from "hono";
import type { RouteContext } from "./context.js";
import {
  adaptGatewayRequest,
  answerWithinHeaderTimeout,
  COPILOT_SILENCE_LIMIT_MS,
  CopilotAnswerStalled,
  forwardToCopilot,
  LateCopilotFailure,
  listAntigravityModels,
  stopWhenSilent,
  withinRequestLimit,
} from "../antigravity-copilot-gateway.js";
import { loweredEffortThisTurn, restartStalledAntigravityRequest } from "../bridge/claude-request-cut.js";
import { attachReadImages } from "../antigravity-gateway-images.js";
import { type TriggerMissed, watchModelRequest } from "../antigravity-request-size.js";
import * as sessionNames from "../session-names.js";
import { machineFor } from "../remote-host/session-machine.js";

/**
 * The Copilot gateway Antigravity sessions send their model requests to (see
 * `antigravity-copilot-gateway.ts`). Antigravity appends `/v1/chat/completions`
 * to the gateway URL and sends the session's Takode headers with every request,
 * so the gateway knows the session, its chosen reasoning effort and the machine
 * whose image files it reads (see `antigravity-gateway-images.ts`).
 *
 * Antigravity retries a failed model request on its own and tells its client
 * nothing, so a turn whose requests keep failing looked like a model thinking.
 * The gateway recognizes a retry (the same messages again after an attempt that
 * failed or was dropped) and shows it like Claude Code's retries.
 */
export function createAntigravityRoutes(ctx: RouteContext) {
  const api = new Hono();
  /**
   * Per session, the requests whose last attempt failed, by fingerprint: how many attempts failed
   * and the last one's status. Several requests can be in flight (safety checks, titles), so each
   * keeps its own count; only the most recent few are kept.
   */
  const failedRequests = new Map<string, Map<string, { failures: number; status: number | null }>>();
  let triggerMissAlertedAt = 0;

  /**
   * Antigravity went on without the compaction the gateway asked for (see
   * `antigravity-request-size.ts`): its long turns now rely on shrinking images, and a
   * newer agy has probably moved its compaction point. The user is alerted on the
   * phone like a failing backup. Every session is affected, so while it keeps
   * happening the alert repeats only after `TRIGGER_MISS_ALERT_INTERVAL_MS` (a phone
   * showing Takode at that moment gets no alert, so once per run could be lost).
   */
  const alertTriggerMissed = (sessionId: string, missed: TriggerMissed) => {
    const name = sessionNames.getName(sessionId) ?? ctx.launcher.getSession(sessionId)?.name ?? sessionId.slice(0, 8);
    const body =
      `In "${name}" (${missed.model}), Takode reported ${missed.reportedTokens} prompt tokens so Antigravity ` +
      "would compact before its next request, but it went on without compacting. A newer agy may compact at " +
      "another point; until Takode is updated, long turns shrink or leave out images instead.";
    console.warn(`[antigravity-gateway] Antigravity did not compact when asked: ${body}`);
    if (Date.now() - triggerMissAlertedAt < TRIGGER_MISS_ALERT_INTERVAL_MS) return;
    triggerMissAlertedAt = Date.now();
    void ctx.pushoverNotifier?.sendReminder({
      title: "Antigravity did not compact when Takode asked",
      body,
      path: `/#/session/${encodeURIComponent(sessionId)}`,
    });
  };

  api.post("/antigravity/gateway/v1/chat/completions", async (c) => {
    const auth = ctx.authenticateTakodeCaller(c);
    if ("response" in auth) return auth.response;
    let body: Record<string, any>;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: { message: "The request body is not JSON" } }, 400);
    }
    const sessionId = auth.callerId;
    const fingerprint = createHash("sha256")
      .update(JSON.stringify(body.messages ?? null))
      .digest("hex");
    const failed = failedRequests.get(sessionId)?.get(fingerprint);
    if (failed) {
      console.warn(
        `[antigravity-gateway] Session ${sessionId} retries a failed model request (retry ${failed.failures})`,
      );
      ctx.wsBridge.noteModelRequestRetry(sessionId, { attempt: failed.failures, status: failed.status });
    }
    const settle = (failure: { status: number | null } | null) => {
      const session = failedRequests.get(sessionId) ?? new Map<string, { failures: number; status: number | null }>();
      const failures = (session.get(fingerprint)?.failures ?? 0) + 1;
      session.delete(fingerprint);
      if (failure) session.set(fingerprint, { failures, status: failure.status });
      if (session.size > MAX_FAILED_REQUESTS) session.delete(session.keys().next().value!);
      if (session.size > 0) failedRequests.set(sessionId, session);
      else failedRequests.delete(sessionId);
    };

    const model = (await listAntigravityModels()).find((entry) => entry.value === body.model);
    const supported = model?.supportedReasoningLevels?.map((level) => level.effort);
    // Antigravity shows nothing while its model thinks or a sub-agent works; its requests here show it is busy.
    const noteActivity = () => ctx.wsBridge.noteBackendActivity(sessionId);
    // A stalled request lowers the effort of the rest of its turn (`restartStalledAntigravityRequest`).
    const bridgeSession = ctx.wsBridge.getSession(sessionId);
    const sessionEffort = (bridgeSession && loweredEffortThisTurn(bridgeSession)) ?? auth.caller.claudeReasoningEffort;
    try {
      const withImages = await attachReadImages(
        adaptGatewayRequest(body, sessionEffort, supported),
        { id: sessionId, cwd: auth.caller.cwd },
        (path, maxBytes) => machineFor(auth.caller.hostId).readFile(path, maxBytes),
      );
      // Measured before fitting: what the conversation would send decides when it compacts.
      const watch = watchModelRequest(sessionId, withImages.body, withImages.bytes, (missed) =>
        alertTriggerMissed(sessionId, missed),
      );
      const adapted = withinRequestLimit(withImages.body);
      noteActivity();
      const effort = adapted.reasoning_effort ?? null;
      const onStall = () => {
        console.warn(
          `[antigravity-gateway] Copilot sent nothing for ${COPILOT_SILENCE_LIMIT_MS / 1000} s on a model request of session ${sessionId} (model ${adapted.model}, effort ${effort ?? "default"}); giving it up as stalled`,
        );
        if (bridgeSession) restartStalledAntigravityRequest(bridgeSession, effort);
      };
      const pending = stopWhenSilent((signal) => forwardToCopilot(adapted, { signal }), c.req.raw.signal, { onStall });
      const startedAt = Date.now();
      let held = false;
      const onHeld = () => {
        held = true;
        console.log(
          `[antigravity-gateway] Copilot has not started answering session ${sessionId} after 15 s; holding Antigravity's stream open`,
        );
      };
      const response = await (adapted.stream ? answerWithinHeaderTimeout(pending, { onHeld }) : pending);
      if (!response.ok) {
        settle({ status: response.status });
        console.warn(
          `[antigravity-gateway] Copilot answered ${response.status} for session ${sessionId} (model ${adapted.model}, effort ${adapted.reasoning_effort ?? "default"}, ${Buffer.byteLength(JSON.stringify(adapted))} bytes)`,
        );
        return response;
      }
      const watched = response.body
        ? new Response(response.body.pipeThrough(watch), { status: response.status, headers: response.headers })
        : response;
      return observeStream(watched, noteActivity, (error) => {
        if (held && error === undefined) {
          const seconds = Math.round((Date.now() - startedAt) / 1000);
          console.log(`[antigravity-gateway] Held answer for session ${sessionId} completed after ${seconds} s`);
        }
        if (error === undefined) return settle(null);
        settle({ status: error instanceof LateCopilotFailure ? error.status : null });
        // Antigravity dropping the request (an interrupt) is no failure to report; a stall was reported already.
        if (c.req.raw.signal.aborted || error instanceof CopilotAnswerStalled) return;
        const message = error instanceof Error ? error.message : String(error);
        console.warn(`[antigravity-gateway] Model request for session ${sessionId} failed: ${message}`);
      });
    } catch (err) {
      settle({ status: null });
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[antigravity-gateway] Request for session ${sessionId} failed: ${message}`);
      return c.json({ error: { message: `Takode's Copilot gateway failed: ${message}` } }, 502);
    }
  });

  return api;
}

/** How often a compaction Antigravity keeps skipping is alerted again. */
const TRIGGER_MISS_ALERT_INTERVAL_MS = 12 * 60 * 60_000;

/** Failed requests remembered per session, to recognize their retries. */
const MAX_FAILED_REQUESTS = 8;

/** How often a model answer still streaming counts as the session's activity. */
const STREAMING_ACTIVITY_INTERVAL_MS = 30_000;

/**
 * `response` with `note` called every 30 seconds until its body has been read,
 * and `onEnd` told how it ended: no argument when it was read to the end, the
 * error when it broke or Antigravity dropped it.
 */
function observeStream(response: Response, note: () => void, onEnd: (error?: unknown) => void): Response {
  if (!response.body) {
    onEnd();
    return response;
  }
  const reader = response.body.getReader();
  const timer = setInterval(note, STREAMING_ACTIVITY_INTERVAL_MS);
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          clearInterval(timer);
          onEnd();
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch (err) {
        clearInterval(timer);
        onEnd(err ?? new Error("stream failed"));
        controller.error(err);
      }
    },
    cancel(reason) {
      clearInterval(timer);
      onEnd(reason ?? new Error("cancelled"));
      return reader.cancel(reason);
    },
  });
  return new Response(body, { status: response.status, headers: response.headers });
}
