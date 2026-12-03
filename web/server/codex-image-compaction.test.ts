import { describe, it, expect, vi, beforeEach } from "vitest";
import { CodexAdapter } from "./codex-adapter.js";
import { CODEX_CONTEXT_IMAGE_BUDGET, countCodexItemImages } from "./codex-image-compaction.js";
import type { BrowserIncomingMessage, BrowserOutgoingMessage } from "./session-types.js";

// The guard keeps Codex threads under Copilot's 50-images-per-request cap by
// compacting them. These tests drive a real CodexAdapter over a mock app-server
// with the notification sequences Codex 0.162 sends (checked against the real
// app-server with a fake model): an interrupted turn ends with status
// "interrupted", and thread/compact/start runs the compaction as a turn of its
// own (turn/started, a contextCompaction item, turn/completed).

const tick = () => new Promise<void>((r) => setTimeout(r, 1));

class MockWritableStream {
  chunks: string[] = [];
  private writer = {
    write: async (chunk: Uint8Array) => {
      this.chunks.push(new TextDecoder().decode(chunk));
    },
    releaseLock: () => {},
  };
  getWriter() {
    return this.writer;
  }
}

class MockReadableStream {
  private controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  readonly stream = new ReadableStream<Uint8Array>({
    start: (controller) => {
      this.controller = controller;
    },
  });
  push(data: unknown) {
    this.controller?.enqueue(new TextEncoder().encode(JSON.stringify(data) + "\n"));
  }
}

function requests(stdin: MockWritableStream): any[] {
  return stdin.chunks
    .join("")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((line) => typeof line.method === "string" && typeof line.id === "number");
}

function lastRequest(stdin: MockWritableStream, method: string): any {
  return requests(stdin)
    .filter((request) => request.method === method)
    .at(-1);
}

function imageViews(turnId: string, count: number, prefix = "img") {
  return Array.from({ length: count }, (_, i) => ({
    method: "item/completed",
    params: {
      threadId: "thr_1",
      turnId,
      item: { type: "imageView", id: `${prefix}-${turnId}-${i}`, path: "/tmp/a.png" },
    },
  }));
}

describe("CodexImageCompactionGuard in the Codex adapter", () => {
  let stdin: MockWritableStream;
  let stdout: MockReadableStream;
  let adapter: CodexAdapter;
  let results: Array<{ codex_turn_id?: string; stop_reason?: string; is_error?: boolean }>;
  let turnStarted: ReturnType<typeof vi.fn<(turnId: string) => void>>;
  let saved: Array<{ threadId: string; count: number }>;

  async function start(contextImages?: { threadId: string; count: number }) {
    stdin = new MockWritableStream();
    stdout = new MockReadableStream();
    saved = [];
    const proc = {
      stdin,
      stdout: stdout.stream,
      stderr: new MockReadableStream().stream,
      pid: 1,
      exited: new Promise<number>(() => {}),
      kill: vi.fn(),
    };
    adapter = new CodexAdapter(proc as never, "s1", {
      model: "gpt-6-astra",
      cwd: "/tmp",
      contextImages,
      onContextImagesChange: (state) => saved.push(state),
    });
    results = [];
    turnStarted = vi.fn<(turnId: string) => void>();
    adapter.onTurnStarted(turnStarted);
    adapter.onBrowserMessage((msg: BrowserIncomingMessage) => {
      if (msg.type === "result") results.push(msg.data as never);
    });
    await tick();
    stdout.push({ id: 1, result: { userAgent: "codex" } });
    await tick();
    stdout.push({ id: 2, result: { thread: { id: "thr_1" } } });
    await tick();
  }

  /** Answer the latest request for `method`, then let the adapter act on it. */
  async function answer(method: string, result: unknown = {}) {
    const request = lastRequest(stdin, method);
    expect(request, `${method} was requested`).toBeDefined();
    stdout.push({ id: request.id, result });
    await tick();
  }

  async function send(...notifications: unknown[]) {
    for (const notification of notifications) stdout.push(notification);
    await tick();
  }

  async function startTurn(turnId: string, content = "do the thing") {
    adapter.sendBrowserMessage({ type: "user_message", content } as BrowserOutgoingMessage);
    await tick();
    await answer("turn/start", { turn: { id: turnId } });
    await send({ method: "turn/started", params: { threadId: "thr_1", turn: { id: turnId } } });
  }

  /** Codex running a compaction requested with thread/compact/start, as its own turn. */
  async function runCompaction(turnId: string, status = "completed") {
    await answer("thread/compact/start");
    await send(
      { method: "turn/started", params: { threadId: "thr_1", turn: { id: turnId } } },
      { method: "item/started", params: { threadId: "thr_1", turnId, item: { type: "contextCompaction", id: "cc" } } },
    );
    if (status === "completed") {
      await send({
        method: "item/completed",
        params: { threadId: "thr_1", turnId, item: { type: "contextCompaction", id: "cc" } },
      });
    }
    await send({ method: "turn/completed", params: { threadId: "thr_1", turn: { id: turnId, status } } });
  }

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  it("interrupts, compacts and continues a turn that gathers too many images, as one turn for the bridge", async () => {
    await start();
    await startTurn("turn_1");

    // Below the budget nothing happens.
    await send(...imageViews("turn_1", CODEX_CONTEXT_IMAGE_BUDGET - 1));
    expect(lastRequest(stdin, "turn/interrupt")).toBeUndefined();

    // The image that reaches the budget interrupts the turn.
    await send(...imageViews("turn_1", 1, "last"));
    expect(lastRequest(stdin, "turn/interrupt")?.params).toEqual({ threadId: "thr_1", turnId: "turn_1" });
    expect(saved.at(-1)).toEqual({ threadId: "thr_1", count: CODEX_CONTEXT_IMAGE_BUDGET });
    await answer("turn/interrupt");

    // The interrupted turn's end is kept from the bridge; the compaction starts.
    await send({
      method: "turn/completed",
      params: { threadId: "thr_1", turn: { id: "turn_1", status: "interrupted" } },
    });
    expect(results).toEqual([]);
    expect(lastRequest(stdin, "thread/compact/start")?.params).toEqual({ threadId: "thr_1" });

    // Input steered meanwhile waits for the continuation.
    const steered = vi.fn();
    adapter.onTurnSteered(steered);
    adapter.sendBrowserMessage({
      type: "codex_steer_pending",
      pendingInputIds: ["p1"],
      expectedTurnId: "turn_1",
      inputs: [{ content: "also this" }],
    } as BrowserOutgoingMessage);
    await tick();
    expect(lastRequest(stdin, "turn/steer")).toBeUndefined();

    // The compaction's own turn is invisible to the bridge and empties the count.
    await runCompaction("turn_compact");
    expect(results).toEqual([]);
    expect(saved.at(-1)).toEqual({ threadId: "thr_1", count: 0 });

    // The work continues in a new Codex turn with a note for the model.
    const continuation = lastRequest(stdin, "turn/start");
    expect(continuation.params.input[0].text).toContain("compacted this conversation in the middle of your turn");
    expect(continuation.params.input[0].text).toContain(`about ${CODEX_CONTEXT_IMAGE_BUDGET} images`);
    await send({ method: "turn/started", params: { threadId: "thr_1", turn: { id: "turn_2" } } });
    await answer("turn/start", { turn: { id: "turn_2" } });

    // The held steer goes into the continuation and is reported under the bridge's turn id.
    expect(lastRequest(stdin, "turn/steer")?.params.expectedTurnId).toBe("turn_2");
    await answer("turn/steer", { turnId: "turn_2" });
    expect(steered).toHaveBeenCalledWith("turn_1", ["p1"], expect.anything());
    // Everything else the bridge reads about the running turn uses that id too.
    expect(adapter.getCurrentTurnId()).toBe("turn_1");
    const receipts: string[] = [];
    adapter.onUserMessageRecorded((receipt) => receipts.push(receipt.turnId));
    const clientId = lastRequest(stdin, "turn/steer").params.clientUserMessageId;
    await send({
      method: "item/completed",
      params: { threadId: "thr_1", turnId: "turn_2", item: { type: "userMessage", id: "u1", clientId, content: [] } },
    });
    expect(receipts).toEqual(["turn_1"]);

    // The continuation's end is the original turn's end.
    await send({
      method: "turn/completed",
      params: { threadId: "thr_1", turn: { id: "turn_2", status: "completed" } },
    });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ codex_turn_id: "turn_1", is_error: false });
    expect(turnStarted.mock.calls.map((call) => call[0])).toEqual(["turn_1"]);
  });

  it("compacts before a turn when the resumed thread already holds too many images", async () => {
    await start({ threadId: "thr_1", count: CODEX_CONTEXT_IMAGE_BUDGET + 3 });

    adapter.sendBrowserMessage({ type: "user_message", content: "next task" } as BrowserOutgoingMessage);
    await tick();
    // The compaction goes first and the message waits for it.
    expect(lastRequest(stdin, "turn/start")).toBeUndefined();
    await runCompaction("turn_compact");

    const turnStart = lastRequest(stdin, "turn/start");
    expect(JSON.stringify(turnStart.params.input)).toContain("next task");
    await answer("turn/start", { turn: { id: "turn_1" } });
    expect(turnStarted.mock.calls.map((call) => call[0])).toEqual(["turn_1"]);
    expect(results).toEqual([]);
  });

  it("sends held input on when Codex never starts the compaction it accepted", async () => {
    await start({ threadId: "thr_1", count: CODEX_CONTEXT_IMAGE_BUDGET });
    vi.useFakeTimers();
    try {
      adapter.sendBrowserMessage({ type: "user_message", content: "next task" } as BrowserOutgoingMessage);
      await vi.advanceTimersByTimeAsync(5);
      stdout.push({ id: lastRequest(stdin, "thread/compact/start").id, result: {} });
      await vi.advanceTimersByTimeAsync(5);
      expect(lastRequest(stdin, "turn/start")).toBeUndefined();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(JSON.stringify(lastRequest(stdin, "turn/start")?.params.input)).toContain("next task");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not use a count saved for another thread", async () => {
    await start({ threadId: "thr_old", count: 49 });
    adapter.sendBrowserMessage({ type: "user_message", content: "next task" } as BrowserOutgoingMessage);
    await tick();
    expect(lastRequest(stdin, "thread/compact/start")).toBeUndefined();
    expect(lastRequest(stdin, "turn/start")).toBeDefined();
  });

  it("ends the turn as interrupted when the user stops it during the compaction", async () => {
    await start();
    await startTurn("turn_1");
    await send(...imageViews("turn_1", CODEX_CONTEXT_IMAGE_BUDGET));
    await answer("turn/interrupt");
    await send({
      method: "turn/completed",
      params: { threadId: "thr_1", turn: { id: "turn_1", status: "interrupted" } },
    });

    await answer("thread/compact/start");
    await send({ method: "turn/started", params: { threadId: "thr_1", turn: { id: "turn_compact" } } });
    adapter.sendBrowserMessage({ type: "interrupt" } as BrowserOutgoingMessage);
    await tick();
    // The user's stop reaches the compaction, which Codex then ends as interrupted.
    expect(lastRequest(stdin, "turn/interrupt")?.params.turnId).toBe("turn_compact");
    await send({
      method: "turn/completed",
      params: { threadId: "thr_1", turn: { id: "turn_compact", status: "interrupted" } },
    });

    expect(results).toEqual([expect.objectContaining({ codex_turn_id: "turn_1", stop_reason: "interrupted" })]);
    expect(requests(stdin).filter((request) => request.method === "turn/start")).toHaveLength(1);
  });

  it("lets a turn that ended before the interrupt reached it end as usual", async () => {
    await start();
    await startTurn("turn_1");
    await send(...imageViews("turn_1", CODEX_CONTEXT_IMAGE_BUDGET));
    await send({
      method: "turn/completed",
      params: { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } },
    });

    expect(results).toEqual([expect.objectContaining({ codex_turn_id: "turn_1", is_error: false })]);
    expect(lastRequest(stdin, "thread/compact/start")).toBeUndefined();

    // The next turn compacts first.
    await answer("turn/interrupt");
    adapter.sendBrowserMessage({ type: "user_message", content: "next" } as BrowserOutgoingMessage);
    await tick();
    expect(lastRequest(stdin, "thread/compact/start")).toBeDefined();
  });

  it("continues without retrying when the compaction fails, and tries again on the next turn", async () => {
    await start();
    await startTurn("turn_1");
    await send(...imageViews("turn_1", CODEX_CONTEXT_IMAGE_BUDGET));
    await answer("turn/interrupt");
    await send({
      method: "turn/completed",
      params: { threadId: "thr_1", turn: { id: "turn_1", status: "interrupted" } },
    });
    await runCompaction("turn_compact", "failed");

    await answer("turn/start", { turn: { id: "turn_2" } });
    // More images in the continuation do not start another compaction in this turn.
    const interrupts = requests(stdin).filter((request) => request.method === "turn/interrupt").length;
    await send(...imageViews("turn_2", 3));
    expect(requests(stdin).filter((request) => request.method === "turn/interrupt")).toHaveLength(interrupts);

    await send({
      method: "turn/completed",
      params: { threadId: "thr_1", turn: { id: "turn_2", status: "completed" } },
    });
    expect(results).toEqual([expect.objectContaining({ codex_turn_id: "turn_1" })]);
    adapter.sendBrowserMessage({ type: "user_message", content: "next" } as BrowserOutgoingMessage);
    await tick();
    expect(requests(stdin).filter((request) => request.method === "thread/compact/start")).toHaveLength(2);
  });

  it("ignores images of other threads (native sub-agents)", async () => {
    await start();
    await startTurn("turn_1");
    await send(
      ...imageViews("turn_1", CODEX_CONTEXT_IMAGE_BUDGET).map((n) => ({
        ...n,
        params: { ...n.params, threadId: "thr_child" },
      })),
    );
    expect(lastRequest(stdin, "turn/interrupt")).toBeUndefined();
  });
});

describe("countCodexItemImages", () => {
  it("counts the images each kind of item adds to the thread", () => {
    expect(countCodexItemImages({ type: "imageView", path: "/a.png" })).toBe(1);
    expect(
      countCodexItemImages({
        type: "mcpToolCall",
        result: {
          content: [
            { type: "image", data: "x" },
            { type: "text", text: "hi" },
          ],
        },
      }),
    ).toBe(1);
    expect(
      countCodexItemImages({
        type: "dynamicToolCall",
        contentItems: [
          { type: "inputImage", imageUrl: "data:" },
          { type: "inputText", text: "x" },
        ],
      }),
    ).toBe(1);
    expect(
      countCodexItemImages({
        type: "userMessage",
        content: [
          { type: "text", text: "x" },
          { type: "localImage", path: "/a.png" },
          { type: "image", url: "u" },
        ],
      }),
    ).toBe(2);
    expect(countCodexItemImages({ type: "agentMessage", text: '"type":"image"' })).toBe(0);
  });

  it("counts screenshots a code-mode computer-use call returns as JSON text", () => {
    // Shape seen in the laptop's Codex logs: node_repl's js tool result wraps
    // the screenshot in JSON text, which the exec script passes on with image().
    const text = JSON.stringify({ content: [{ type: "image", data: "/9j/4AAQ", mimeType: "image/jpeg" }] });
    expect(countCodexItemImages({ type: "mcpToolCall", result: { content: [{ type: "text", text }] } })).toBe(1);
  });
});
