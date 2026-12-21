// The gateway route counts Antigravity's model requests as its session's activity:
// Antigravity shows nothing while its model thinks or a sub-agent works, so without
// it the stuck-turn watchdog would cut off healthy turns. It also recognizes
// Antigravity retrying a failed request, which Antigravity itself never reports.
import { afterEach, describe, expect, it, vi } from "vitest";

const forwardToCopilot = vi.hoisted(() => vi.fn());
// The silence watch is tested on its own (`antigravity-copilot-gateway.test.ts`); here the
// route hands it the request and its stall callback.
const silence = vi.hoisted(() => ({ onStall: null as null | (() => void) }));
vi.mock("../antigravity-copilot-gateway.js", () => ({
  adaptGatewayRequest: (body: object, effort: string | null) => ({ ...body, reasoning_effort: effort ?? undefined }),
  listAntigravityModels: async () => [],
  forwardToCopilot,
  answerWithinHeaderTimeout: (pending: Promise<Response>) => pending,
  stopWhenSilent: (
    send: (signal: AbortSignal) => Promise<Response>,
    signal: AbortSignal,
    options: { onStall: () => void },
  ) => {
    silence.onStall = options.onStall;
    return send(signal);
  },
  COPILOT_SILENCE_LIMIT_MS: 280_000,
  CopilotAnswerStalled: class extends Error {},
  LateCopilotFailure: class extends Error {},
  withinRequestLimit: (body: unknown) => body,
  COPILOT_MAX_REQUEST_BYTES: 5 * 1024 * 1024,
}));

const requestCut = vi.hoisted(() => ({ lowered: null as string | null, restart: vi.fn() }));
vi.mock("../bridge/claude-request-cut.js", () => ({
  loweredEffortThisTurn: () => requestCut.lowered,
  restartStalledAntigravityRequest: requestCut.restart,
}));

// The request watch is tested on its own (`antigravity-request-size.test.ts`); here it
// passes answers through and hands the route its callback for a skipped compaction.
const triggerMissed = vi.hoisted(() => ({ report: null as null | ((missed: unknown) => void) }));
vi.mock("../antigravity-request-size.js", () => ({
  watchModelRequest: (_session: string, _body: unknown, _bytes: number, onTriggerMissed: (missed: unknown) => void) => {
    triggerMissed.report = onTriggerMissed;
    return new TransformStream();
  },
}));

const { createAntigravityRoutes } = await import("./antigravity.js");

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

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
      wsBridge: { noteBackendActivity, getSession: () => undefined },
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

  it("shows Antigravity retrying the same request after an attempt failed", async () => {
    const noteModelRequestRetry = vi.fn();
    const routes = createAntigravityRoutes({
      authenticateTakodeCaller: () => ({ callerId: "s-1", caller: { cwd: "/w", claudeReasoningEffort: null } }),
      wsBridge: { noteBackendActivity: () => {}, noteModelRequestRetry, getSession: () => undefined },
    } as never);
    const send = (messages: unknown[]) =>
      routes.request("/antigravity/gateway/v1/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "gemini-4-neon", messages }),
      });
    const turn = [{ role: "user", content: "review the code" }];

    forwardToCopilot.mockResolvedValue(new Response("unavailable", { status: 503 }));
    await send(turn);
    // Another request (a title or a safety check) is not a retry of the failed one.
    await send([{ role: "user", content: "name this conversation" }]);
    expect(noteModelRequestRetry).not.toHaveBeenCalled();

    await send(turn);
    expect(noteModelRequestRetry).toHaveBeenLastCalledWith("s-1", { attempt: 1, status: 503 });
    // A dropped connection (no answer at all) counts as a failed attempt too.
    forwardToCopilot.mockRejectedValue(new Error("socket hang up"));
    await send(turn);
    expect(noteModelRequestRetry).toHaveBeenLastCalledWith("s-1", { attempt: 2, status: 503 });
    forwardToCopilot.mockResolvedValue(new Response("data: ok\n\n", { status: 200 }));
    await (await send(turn)).text();
    expect(noteModelRequestRetry).toHaveBeenLastCalledWith("s-1", { attempt: 3, status: null });

    // Once an attempt succeeds, the same messages again are a new request.
    await (await send(turn)).text();
    expect(noteModelRequestRetry).toHaveBeenCalledTimes(3);
  });

  // Copilot leaves a long Gemini tool call silent until Copilot drops it; the session's turn then
  // continues at a lower effort, which the gateway applies to the rest of the turn's requests.
  it("reports a stalled request with the effort it used, and applies the turn's lowered effort", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    forwardToCopilot.mockResolvedValue(new Response("data: ok\n\n", { status: 200 }));
    const session = { id: "s-1" };
    const routes = createAntigravityRoutes({
      authenticateTakodeCaller: () => ({ callerId: "s-1", caller: { cwd: "/w", claudeReasoningEffort: "xhigh" } }),
      wsBridge: { noteBackendActivity: () => {}, noteModelRequestRetry: () => {}, getSession: () => session },
    } as never);
    const send = () =>
      routes.request("/antigravity/gateway/v1/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "gemini-4-neon", messages: [] }),
      });

    await (await send()).text();
    expect(forwardToCopilot.mock.lastCall?.[0]).toMatchObject({ reasoning_effort: "xhigh" });
    silence.onStall!();
    expect(requestCut.restart).toHaveBeenCalledWith(session, "xhigh");

    requestCut.lowered = "high";
    await (await send()).text();
    expect(forwardToCopilot.mock.lastCall?.[0]).toMatchObject({ reasoning_effort: "high" });
    requestCut.lowered = null;
  });

  // A newer agy that compacts at another point would quietly leave long turns to image
  // shrinking; the user hears of it on the phone, like failing backups, without an
  // alert for every request while it keeps happening.
  it("alerts the user when Antigravity skips the compaction it was asked for", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    forwardToCopilot.mockResolvedValue(new Response("data: ok\n\n", { status: 200 }));
    const sendReminder = vi.fn(async () => {});
    const routes = createAntigravityRoutes({
      authenticateTakodeCaller: () => ({ callerId: "s-1", caller: { cwd: "/w", claudeReasoningEffort: null } }),
      wsBridge: { noteBackendActivity: () => {}, noteModelRequestRetry: () => {}, getSession: () => undefined },
      launcher: { getSession: () => ({ name: "Neon leader" }) },
      pushoverNotifier: { sendReminder },
    } as never);
    await routes.request("/antigravity/gateway/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-4-neon", messages: [] }),
    });
    const missed = { model: "gemini-4-neon", reportedTokens: 600_000 };
    triggerMissed.report!(missed);
    expect(sendReminder).toHaveBeenCalledWith({
      title: "Antigravity did not compact when Takode asked",
      body: expect.stringContaining("gemini-4-neon"),
      path: "/#/session/s-1",
    });
    triggerMissed.report!(missed);
    expect(sendReminder).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 13 * 60 * 60_000);
    triggerMissed.report!(missed);
    expect(sendReminder).toHaveBeenCalledTimes(2);
  });
});
