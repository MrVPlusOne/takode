// The gateway route counts Antigravity's model requests as its session's activity:
// Antigravity shows nothing while its model thinks or a sub-agent works, so without
// it the stuck-turn watchdog would cut off healthy turns.
import { afterEach, describe, expect, it, vi } from "vitest";

const forwardToCopilot = vi.hoisted(() => vi.fn());
vi.mock("../antigravity-copilot-gateway.js", () => ({
  adaptGatewayRequest: (body: unknown) => body,
  listAntigravityModels: async () => [],
  forwardToCopilot,
}));

const { createAntigravityRoutes } = await import("./antigravity.js");

afterEach(() => vi.useRealTimers());

describe("Antigravity gateway route", () => {
  it("notes activity when a request starts and every 30 seconds while its answer streams", async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: thinking\n\n"));
        finish = () => controller.close();
      },
    });
    forwardToCopilot.mockResolvedValue(new Response(stream, { status: 200 }));
    const noteBackendActivity = vi.fn();
    const routes = createAntigravityRoutes({
      authenticateTakodeCaller: () => ({ callerId: "s-1", caller: { cwd: "/w", claudeReasoningEffort: null } }),
      wsBridge: { noteBackendActivity },
    } as never);

    const response = await routes.request("/antigravity/gateway/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-4-neon", messages: [] }),
    });
    expect(noteBackendActivity).toHaveBeenCalledTimes(1);
    const reader = response.body!.getReader();
    await reader.read();
    // A model that thinks for minutes before writing still shows the session busy.
    await vi.advanceTimersByTimeAsync(65_000);
    expect(noteBackendActivity).toHaveBeenCalledTimes(3);
    finish();
    expect((await reader.read()).done).toBe(true);
    await vi.advanceTimersByTimeAsync(65_000);
    expect(noteBackendActivity).toHaveBeenCalledTimes(3);
    expect(noteBackendActivity).toHaveBeenCalledWith("s-1");
  });
});
