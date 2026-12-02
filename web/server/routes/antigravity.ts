import { Hono } from "hono";
import type { RouteContext } from "./context.js";
import { adaptGatewayRequest, forwardToCopilot, listAntigravityModels } from "../antigravity-copilot-gateway.js";
import { attachReadImages } from "../antigravity-gateway-images.js";
import { machineFor } from "../remote-host/session-machine.js";

/**
 * The Copilot gateway Antigravity sessions send their model requests to (see
 * `antigravity-copilot-gateway.ts`). Antigravity appends `/v1/chat/completions`
 * to the gateway URL and sends the session's Takode headers with every request,
 * so the gateway knows the session, its chosen reasoning effort and the machine
 * whose image files it reads (see `antigravity-gateway-images.ts`).
 */
export function createAntigravityRoutes(ctx: RouteContext) {
  const api = new Hono();

  api.post("/antigravity/gateway/v1/chat/completions", async (c) => {
    const auth = ctx.authenticateTakodeCaller(c);
    if ("response" in auth) return auth.response;
    let body: Record<string, any>;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: { message: "The request body is not JSON" } }, 400);
    }
    const model = (await listAntigravityModels()).find((entry) => entry.value === body.model);
    const supported = model?.supportedReasoningLevels?.map((level) => level.effort);
    // Antigravity shows nothing while its model thinks or a sub-agent works; its requests here show it is busy.
    const noteActivity = () => ctx.wsBridge.noteBackendActivity(auth.callerId);
    try {
      const adapted = await attachReadImages(
        adaptGatewayRequest(body, auth.caller.claudeReasoningEffort, supported),
        { id: auth.callerId, cwd: auth.caller.cwd },
        (path, maxBytes) => machineFor(auth.caller.hostId).readFile(path, maxBytes),
      );
      noteActivity();
      const response = withActivity(await forwardToCopilot(adapted, { signal: c.req.raw.signal }), noteActivity);
      if (!response.ok) {
        console.warn(
          `[antigravity-gateway] Copilot answered ${response.status} for session ${auth.callerId} (model ${adapted.model}, effort ${adapted.reasoning_effort ?? "default"})`,
        );
      }
      return response;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[antigravity-gateway] Request for session ${auth.callerId} failed: ${message}`);
      return c.json({ error: { message: `Takode's Copilot gateway failed: ${message}` } }, 502);
    }
  });

  return api;
}

/** How often a model answer still streaming counts as the session's activity. */
const STREAMING_ACTIVITY_INTERVAL_MS = 30_000;

/** `response` with `note` called every 30 seconds until its body has been read or cancelled. */
function withActivity(response: Response, note: () => void): Response {
  if (!response.body) return response;
  const reader = response.body.getReader();
  const timer = setInterval(note, STREAMING_ACTIVITY_INTERVAL_MS);
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          clearInterval(timer);
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch (err) {
        clearInterval(timer);
        controller.error(err);
      }
    },
    cancel(reason) {
      clearInterval(timer);
      return reader.cancel(reason);
    },
  });
  return new Response(body, { status: response.status, headers: response.headers });
}
