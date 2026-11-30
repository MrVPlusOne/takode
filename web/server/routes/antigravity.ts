import { Hono } from "hono";
import type { RouteContext } from "./context.js";
import { adaptGatewayRequest, forwardToCopilot, listAntigravityModels } from "../antigravity-copilot-gateway.js";

/**
 * The Copilot gateway Antigravity sessions send their model requests to (see
 * `antigravity-copilot-gateway.ts`). Antigravity appends `/v1/chat/completions`
 * to the gateway URL and sends the session's Takode headers with every request,
 * so the gateway knows the session and its chosen reasoning effort.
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
    const adapted = adaptGatewayRequest(body, auth.caller.claudeReasoningEffort, supported);
    try {
      const response = await forwardToCopilot(adapted, { signal: c.req.raw.signal });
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
