// Tests for Takode's Copilot gateway for Antigravity: which Copilot models are
// offered, how each request from Antigravity is adapted for Copilot (reasoning
// effort, parameterless tools, Copilot's request size limit), and retrying Copilot's
// short 429 bursts.
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("node:child_process", () => ({
  // `gh auth token`, without a real GitHub login.
  execFile: (_cmd: string, _args: string[], _opts: unknown, cb: (err: null, out: { stdout: string }) => void) =>
    cb(null, { stdout: "gho_test\n" }),
}));

const {
  adaptGatewayRequest,
  answerWithinHeaderTimeout,
  antigravityModelsFromCatalog,
  CopilotAnswerStalled,
  forwardToCopilot,
  LateCopilotFailure,
  gatewayReasoningEffort,
  listAntigravityModels,
  resetAntigravityGatewayCachesForTest,
  stopWhenSilent,
  withinRequestLimit,
} = await import("./antigravity-copilot-gateway.js");

afterEach(() => {
  resetAntigravityGatewayCachesForTest();
  vi.restoreAllMocks();
});

describe("antigravityModelsFromCatalog", () => {
  it("offers only Google's chat models that serve chat completions with tools", () => {
    const model = (id: string, vendor: string, endpoints: string[], extra: Record<string, unknown> = {}) => ({
      id,
      name: id.toUpperCase(),
      vendor,
      model_picker_enabled: true,
      supported_endpoints: endpoints,
      capabilities: {
        type: "chat",
        supports: { tool_calls: true, reasoning_effort: ["low", "high"] },
        limits: { max_context_window_tokens: 1000 },
      },
      ...extra,
    });
    const catalog = {
      data: [
        // Claude works through the gateway, but Antigravity is offered Google's models only.
        model("claude-opus-5.5", "Anthropic", ["/v1/messages", "/chat/completions"]),
        model("gemini-4-neon", "Google", ["/chat/completions"]),
        model("gemini-4-hydrogen", "Google", ["/chat/completions"]),
        // GPT models answer only the Responses API, which Antigravity's gateway mode does not speak.
        model("gpt-6-sol", "OpenAI", ["/responses"]),
        // MAI models list chat completions but failed through Antigravity.
        model("acme-code-2", "Acme", ["/chat/completions"]),
        model("gemini-hidden", "Google", ["/chat/completions"], { model_picker_enabled: false }),
      ],
    };
    expect(antigravityModelsFromCatalog(catalog)).toEqual([
      {
        value: "gemini-4-neon",
        label: "GEMINI-4-NEON",
        contextWindow: 1000,
        supportedReasoningLevels: [{ effort: "low" }, { effort: "high" }],
      },
      {
        value: "gemini-4-hydrogen",
        label: "GEMINI-4-HYDROGEN",
        contextWindow: 1000,
        supportedReasoningLevels: [{ effort: "low" }, { effort: "high" }],
      },
    ]);
  });
});

describe("gatewayReasoningEffort", () => {
  it("raises Antigravity's background `minimal` to `low`, which Copilot's Gemini accepts", () => {
    expect(gatewayReasoningEffort("minimal", "max", ["low", "high"])).toBe("low");
  });

  it("applies the session's effort, lowered to the highest level the model supports", () => {
    expect(gatewayReasoningEffort("high", "low", ["low", "medium", "high"])).toBe("low");
    expect(gatewayReasoningEffort(undefined, "max", ["low", "medium", "high", "xhigh"])).toBe("xhigh");
    expect(gatewayReasoningEffort("high", "medium", undefined)).toBe("medium");
  });

  it("keeps Antigravity's own effort when the session has no choice", () => {
    expect(gatewayReasoningEffort("high", null, ["low", "high"])).toBe("high");
    expect(gatewayReasoningEffort(undefined, undefined, ["low"])).toBeUndefined();
  });

  it("fits every effort into the model's levels, and drops one it cannot place", () => {
    // Antigravity's own choice is fitted too, and `minimal` goes to the lowest level offered.
    expect(gatewayReasoningEffort("xhigh", null, ["low", "high"])).toBe("high");
    expect(gatewayReasoningEffort("minimal", null, ["medium", "high"])).toBe("medium");
    // An unknown level leaves the model's default.
    expect(gatewayReasoningEffort("turbo", null, ["low", "high"])).toBeUndefined();
  });
});

describe("adaptGatewayRequest", () => {
  it("gives parameterless tools empty properties, which Copilot's Gemini route requires", () => {
    const body = {
      model: "gemini-4-neon",
      reasoning_effort: "high",
      tools: [
        { type: "function", function: { name: "list", parameters: { type: "object" } } },
        { type: "function", function: { name: "read", parameters: { type: "object", properties: { p: {} } } } },
      ],
    };
    const adapted = adaptGatewayRequest(body, "low", ["low", "high"]);
    expect(adapted.reasoning_effort).toBe("low");
    expect(adapted.tools[0].function.parameters).toEqual({ type: "object", properties: {} });
    expect(adapted.tools[1]).toBe(body.tools[1]);
  });

  it("gives nested object schemas empty properties too", () => {
    // MCP tools declare nested objects (an options field, a list of objects) the same way.
    const parameters = {
      type: "object",
      properties: { options: { type: "object" }, items: { type: "array", items: { type: "object" } } },
    };
    const adapted = adaptGatewayRequest(
      { tools: [{ type: "function", function: { name: "t", parameters } }] },
      null,
      [],
    );
    expect(adapted.tools[0].function.parameters).toEqual({
      type: "object",
      properties: {
        options: { type: "object", properties: {} },
        items: { type: "array", items: { type: "object", properties: {} } },
      },
    });
  });
});

describe("withinRequestLimit", () => {
  // Shaped like agy's requests: tool outputs are JSON text, a conversation in
  // other scripts takes more bytes than characters.
  const tool = (id: string, output: string) => ({
    role: "tool",
    tool_call_id: id,
    content: JSON.stringify({ output }),
  });
  const bytes = (body: unknown) => Buffer.byteLength(JSON.stringify(body));

  it("leaves a request within the limit alone", () => {
    const body = { messages: [{ role: "user", content: "hi" }, tool("a", "x".repeat(1000))] };
    expect(withinRequestLimit(body, 5000)).toBe(body);
  });

  it("replaces the oldest tool outputs until the request fits, counting bytes, not characters", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const body = {
      messages: [
        { role: "user", content: "看看这些文件" },
        tool("a", "旧".repeat(1000)),
        tool("b", "中".repeat(1000)),
        { role: "assistant", content: "好" },
        tool("c", "新".repeat(1000)),
      ],
    };
    // 3,000 characters of output but about 9,000 bytes: only the oldest two must go.
    const out = withinRequestLimit(body, bytes(body) - 4000);
    expect(bytes(out)).toBeLessThanOrEqual(bytes(body) - 4000);
    expect(out.messages.map((m: any) => JSON.stringify(m.content).includes("left out"))).toEqual([
      false,
      true,
      true,
      false,
      false,
    ]);
    // Tool results keep their ids, so each still answers its call.
    expect(out.messages[1].tool_call_id).toBe("a");
  });
});

describe("listAntigravityModels", () => {
  const catalog = (id: string) => ({
    data: [
      {
        id,
        vendor: "Google",
        model_picker_enabled: true,
        supported_endpoints: ["/chat/completions"],
        capabilities: { type: "chat", supports: { tool_calls: true } },
      },
    ],
  });

  it("answers from a stale list at once and refreshes it behind the answer", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const first = (async () => Response.json(catalog("gemini-a"))) as unknown as typeof fetch;
      expect((await listAntigravityModels(first)).map((m) => m.value)).toEqual(["gemini-a"]);
      vi.setSystemTime(Date.now() + 11 * 60_000);
      // A Copilot that has not answered yet does not hold up the caller.
      let answer!: (response: Response) => void;
      const slow = (() => new Promise<Response>((resolve) => (answer = resolve))) as unknown as typeof fetch;
      expect((await listAntigravityModels(slow)).map((m) => m.value)).toEqual(["gemini-a"]);
      await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
      answer(Response.json(catalog("gemini-b")));
      await vi.waitFor(async () =>
        expect((await listAntigravityModels(slow)).map((m) => m.value)).toEqual(["gemini-b"]),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("forwardToCopilot", () => {
  it("retries a rate-limited request and streams back Copilot's answer with the gh token", async () => {
    const calls: RequestInit[] = [];
    const answers = [
      new Response("slow down", { status: 429, headers: { "retry-after": "2" } }),
      new Response("data: ok\n\n", { status: 200, headers: { "content-type": "text/event-stream" } }),
    ];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      calls.push(init);
      return answers.shift()!;
    }) as unknown as typeof fetch;
    const waits: number[] = [];
    const response = await forwardToCopilot(
      { model: "gemini-4-neon", stream: true },
      { fetchImpl, sleep: async (ms) => void waits.push(ms) },
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("data: ok\n\n");
    expect(waits).toEqual([2000]);
    expect(calls).toHaveLength(2);
    expect((calls[0].headers as Record<string, string>).Authorization).toBe("Bearer gho_test");
  });

  it("reads the token again once when Copilot refuses it", async () => {
    const answers = [new Response("bad credentials", { status: 401 }), new Response("ok", { status: 200 })];
    const fetchImpl = (async () => answers.shift()!) as unknown as typeof fetch;
    const response = await forwardToCopilot({ model: "m" }, { fetchImpl, sleep: async () => {} });
    expect(response.status).toBe(200);
  });

  it("stops waiting out a rate limit when the turn is interrupted", async () => {
    const fetchImpl = (async () => new Response("busy", { status: 429 })) as unknown as typeof fetch;
    const aborter = new AbortController();
    const waiting = forwardToCopilot(
      { model: "m" },
      { fetchImpl, signal: aborter.signal, sleep: () => new Promise<void>(() => {}) },
    );
    aborter.abort(new Error("interrupted"));
    await expect(waiting).rejects.toThrow("interrupted");
  });

  it("returns Copilot's error after the last retry", async () => {
    const fetchImpl = (async () => new Response("busy", { status: 429 })) as unknown as typeof fetch;
    const response = await forwardToCopilot({ model: "m" }, { fetchImpl, sleep: async () => {} });
    expect(response.status).toBe(429);
  });
});

// agy drops a model request that has no response headers after 60 s and retries it from scratch,
// while Copilot can take longer than that to start a long, high-effort answer.
describe("answerWithinHeaderTimeout", () => {
  const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);

  it("passes a fast answer through unchanged, errors included", async () => {
    const answer = new Response("bad request", { status: 400 });
    expect(await answerWithinHeaderTimeout(Promise.resolve(answer), { deadlineMs: 1000 })).toBe(answer);
  });

  it("answers a slow request at once, keeps it alive, then streams Copilot's answer", async () => {
    let answer!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => (answer = resolve));
    const response = await answerWithinHeaderTimeout(pending, { deadlineMs: 5, keepAliveMs: 5 });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    const reader = response.body!.getReader();
    // SSE comments, which agy skips, until Copilot's stream begins.
    expect(decode((await reader.read()).value)).toBe(": waiting for the model\n\n");
    expect(decode((await reader.read()).value)).toBe(": waiting for the model\n\n");
    answer(new Response("data: hello\n\n", { status: 200 }));
    let rest = "";
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) rest += decode(chunk.value);
    expect(rest.replaceAll(": waiting for the model\n\n", "")).toBe("data: hello\n\n");
  });

  it("breaks the stream when Copilot fails after the headers went out, so agy retries it", async () => {
    let answer!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => (answer = resolve));
    const response = await answerWithinHeaderTimeout(pending, { deadlineMs: 5, keepAliveMs: 60_000 });
    const reader = response.body!.getReader();
    await reader.read();
    answer(new Response("upstream unavailable", { status: 503 }));
    const failure = await reader.read().catch((error) => error);
    expect(failure).toBeInstanceOf(LateCopilotFailure);
    expect(failure).toMatchObject({ status: 503, message: "Copilot answered 503: upstream unavailable" });
  });
});

// Copilot sends a Gemini tool call only once it is written and drops an answer silent for
// about 5 minutes (some stay open far longer), so a long tool call never arrived and agy
// resent it without end. The gateway gives such an answer up itself and says so.
describe("stopWhenSilent", () => {
  /** A Copilot answer that sends `chunks` (a null waits for more) and fails as fetch does when aborted. */
  function copilot(signal: AbortSignal) {
    let push!: (text: string | null) => void;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        push = (text) => (text === null ? controller.close() : controller.enqueue(new TextEncoder().encode(text)));
        signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
      },
    });
    return { response: new Response(body, { status: 200 }), push: (text: string | null) => push(text) };
  }
  const readAll = async (response: Response) => {
    const reader = response.body!.getReader();
    let text = "";
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read())
      text += new TextDecoder().decode(chunk.value);
    return text;
  };

  it("passes an answer through while Copilot keeps sending, however long it takes", async () => {
    vi.useFakeTimers();
    const onStall = vi.fn();
    let answer!: ReturnType<typeof copilot>;
    const response = await stopWhenSilent(
      async (signal) => {
        answer = copilot(signal);
        return answer.response;
      },
      new AbortController().signal,
      { onStall, limitMs: 1000 },
    );
    const text = readAll(response);
    // Reasoning summaries every few seconds keep a long answer alive.
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(900);
      answer.push(`data: ${i}\n\n`);
    }
    answer.push(null);
    expect(await text).toBe("data: 0\n\ndata: 1\n\ndata: 2\n\ndata: 3\n\ndata: 4\n\n");
    await vi.advanceTimersByTimeAsync(5000);
    expect(onStall).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("gives up an answer that goes silent after it started, and reports the stall", async () => {
    vi.useFakeTimers();
    const onStall = vi.fn();
    let answer!: ReturnType<typeof copilot>;
    const response = await stopWhenSilent(
      async (signal) => {
        answer = copilot(signal);
        return answer.response;
      },
      new AbortController().signal,
      { onStall, limitMs: 1000 },
    );
    const reader = response.body!.getReader();
    answer.push("data: thinking\n\n");
    await reader.read();
    const failure = reader.read().catch((error) => error);
    await vi.advanceTimersByTimeAsync(1000);
    expect(onStall).toHaveBeenCalledTimes(1);
    expect(await failure).toBeInstanceOf(CopilotAnswerStalled);
    vi.useRealTimers();
  });

  it("gives up a request Copilot never starts answering", async () => {
    vi.useFakeTimers();
    const onStall = vi.fn();
    const pending = stopWhenSilent(
      (signal) =>
        new Promise<Response>((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        ),
      new AbortController().signal,
      { onStall, limitMs: 1000 },
    ).catch((error) => error);
    await vi.advanceTimersByTimeAsync(1000);
    expect(onStall).toHaveBeenCalledTimes(1);
    expect(await pending).toBeInstanceOf(CopilotAnswerStalled);
    vi.useRealTimers();
  });

  it("stops watching once Antigravity drops the request", async () => {
    vi.useFakeTimers();
    const onStall = vi.fn();
    const request = new AbortController();
    const pending = stopWhenSilent(
      (signal) =>
        new Promise<Response>((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        ),
      request.signal,
      { onStall, limitMs: 1000 },
    ).catch((error) => error);
    request.abort(new Error("interrupted"));
    expect(await pending).toMatchObject({ message: "interrupted" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(onStall).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
