import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callEnhancementLLM } from "./transcription-llm.js";

const config = {
  apiKey: "key",
  baseUrl: "https://api.openai.com/v1",
  enhancementEnabled: true,
  enhancementModel: "gpt-5.5",
};

/** Mock the chat completions API with one response per call; returns the parsed request bodies. */
function mockResponses(...responses: Response[]) {
  const fetchSpy = vi.spyOn(globalThis, "fetch");
  for (const response of responses) fetchSpy.mockResolvedValueOnce(response);
  return () => fetchSpy.mock.calls.map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);
}

const answer = (content: string) => Response.json({ choices: [{ message: { content }, finish_reason: "stop" }] });

describe("callEnhancementLLM service tier", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("asks for the flex tier, which bills the same model at half price", async () => {
    const requests = mockResponses(answer("Fixed."));
    expect(await callEnhancementLLM("prompt", config, "key", "system")).toEqual({ ok: true, text: "Fixed." });
    expect(requests()).toHaveLength(1);
    expect(requests()[0]).toMatchObject({ model: "gpt-5.5", service_tier: "flex", reasoning_effort: "low" });
  });

  it("retries on the default tier when flex has no capacity or the provider rejects the tier", async () => {
    // 429: OpenAI's "Resource Unavailable" for flex (not billed). 400: an OpenAI-compatible provider or a
    // model that does not take `service_tier`. Either way the dictation must still be cleaned up.
    for (const refusal of [429, 400]) {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const requests = mockResponses(new Response("busy", { status: refusal }), answer("Fixed."));
      expect(await callEnhancementLLM("prompt", config, "key", "system")).toEqual({ ok: true, text: "Fixed." });
      const [flex, standard] = requests();
      expect(flex.service_tier).toBe("flex");
      expect(standard).not.toHaveProperty("service_tier");
      expect(standard.messages).toEqual(flex.messages);
      vi.restoreAllMocks();
    }
  });

  /** A request that only ends when aborted, as a queued flex or slow request would. */
  const hang = (_url: unknown, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) =>
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))),
    );
  const tierOf = (init?: RequestInit) => JSON.parse(String(init?.body)).service_tier;

  describe("when flex has not answered within 4 s", () => {
    // Cleanup is already a slow step, so a busy flex tier must not add more than a few seconds. Long
    // dictations take over 4 s on either tier, so flex keeps running and the first answer wins.
    beforeEach(() => {
      vi.useFakeTimers();
      vi.spyOn(console, "warn").mockImplementation(() => {});
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("also asks the default tier and uses its answer when it comes first", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementationOnce(hang).mockResolvedValueOnce(answer("Std."));
      const result = callEnhancementLLM("prompt", config, "key", "system");
      await vi.advanceTimersByTimeAsync(3_999);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await result).toEqual({ ok: true, text: "Std." });
      expect(fetchSpy.mock.calls.map(([, init]) => tierOf(init))).toEqual(["flex", undefined]);
      // The flex request still waiting is cancelled.
      expect(fetchSpy.mock.calls[0][1]?.signal?.aborted).toBe(true);
    });

    it("keeps the flex answer when it arrives before the default tier's", async () => {
      const slowFlex = () => new Promise<Response>((resolve) => setTimeout(() => resolve(answer("Flex.")), 5_000));
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementationOnce(slowFlex).mockImplementationOnce(hang);
      const result = callEnhancementLLM("prompt", config, "key", "system");
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await result).toEqual({ ok: true, text: "Flex." });
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(fetchSpy.mock.calls[1][1]?.signal?.aborted).toBe(true);
    });
  });

  it("retries on the default tier when the flex request fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    fetchSpy.mockRejectedValueOnce(new TypeError("fetch failed"));
    fetchSpy.mockResolvedValueOnce(answer("Fixed."));
    expect(await callEnhancementLLM("prompt", config, "key", "system")).toEqual({ ok: true, text: "Fixed." });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("does not retry other HTTP errors", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const requests = mockResponses(new Response("boom", { status: 500 }));
    const result = await callEnhancementLLM("prompt", config, "key", "system");
    expect(result.ok).toBe(false);
    expect(requests()).toHaveLength(1);
  });
});
