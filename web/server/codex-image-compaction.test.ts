import { describe, it, expect, vi, beforeEach } from "vitest";
import { CodexAdapter } from "./codex-adapter.js";
import type { CodexContextSize } from "./codex-context-file.js";
import type { BrowserIncomingMessage, BrowserOutgoingMessage } from "./session-types.js";

// The guard keeps a Codex thread's requests within what the model API accepts:
// 32 MiB, and 50 images for some models. These tests drive a real CodexAdapter
// over a mock app-server with the notification sequences Codex 0.173 sends
// (checked against the real app-server and Copilot): an interrupted turn ends
// with status "interrupted", thread/compact/start runs the compaction as a turn
// of its own, and token usage is reported once a step's output joined the
// history. The thread's record is a stand-in whose size each test sets.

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

const MIB = 1024 * 1024;
const REFUSAL =
  "unexpected status 413 Payload Too Large: failed to parse request, url: https://api.example.com/responses";

describe("CodexImageCompactionGuard in the Codex adapter", () => {
  let stdin: MockWritableStream;
  let stdout: MockReadableStream;
  let adapter: CodexAdapter;
  let kill: ReturnType<typeof vi.fn>;
  let emitted: BrowserIncomingMessage[];
  let turnStarted: ReturnType<typeof vi.fn<(turnId: string) => void>>;
  /** What the thread's record holds now, by file; leaving out images halves it. */
  let record: { path: string; bytes: number; images: number };
  const leaveOutImages = vi.fn<(path: string, limits: object) => Promise<number>>();

  const results = () => emitted.flatMap((msg) => (msg.type === "result" ? [msg.data] : []));
  const errors = () => emitted.flatMap((msg) => (msg.type === "error" ? [msg.message] : []));
  const count = (method: string) => requests(stdin).filter((request) => request.method === method).length;

  async function start(initial: { bytes?: number; images?: number } = {}, model = "gpt-6.3-astra") {
    stdin = new MockWritableStream();
    stdout = new MockReadableStream();
    record = { path: "/rollout-1", bytes: 0, images: 0, ...initial };
    leaveOutImages.mockReset().mockImplementation(async () => {
      const leftOut = Math.ceil(record.images / 2);
      record.bytes /= 2;
      record.images -= leftOut;
      return leftOut;
    });
    kill = vi.fn();
    const proc = {
      stdin,
      stdout: stdout.stream,
      stderr: new MockReadableStream().stream,
      pid: 1,
      exited: new Promise<number>(() => {}),
      kill,
    };
    adapter = new CodexAdapter(proc as never, "s1", {
      model,
      cwd: "/tmp",
      contextFile: {
        measure: async (path): Promise<CodexContextSize> => {
          expect(path).toBe(record.path);
          return { path, offset: 0, bytes: record.bytes, images: record.images };
        },
        leaveOutImages,
      },
    });
    emitted = [];
    turnStarted = vi.fn<(turnId: string) => void>();
    adapter.onTurnStarted(turnStarted);
    adapter.onBrowserMessage((msg: BrowserIncomingMessage) => emitted.push(msg));
    await tick();
    stdout.push({ id: 1, result: { userAgent: "codex" } });
    await tick();
    stdout.push({ id: 2, result: { thread: { id: "thr_1", path: record.path } } });
    await tick();
    await tick();
  }

  /** Answer the latest request for `method`, then let the adapter act on it. */
  async function answer(method: string, result: unknown = {}) {
    const request = lastRequest(stdin, method);
    expect(request, `${method} was requested`).toBeDefined();
    stdout.push({ id: request.id, result });
    await tick();
    await tick();
  }

  async function send(...notifications: unknown[]) {
    for (const notification of notifications) stdout.push(notification);
    await tick();
    await tick();
  }

  const started = (turnId: string) => ({
    method: "turn/started",
    params: { threadId: "thr_1", turn: { id: turnId } },
  });
  const completed = (turnId: string, status = "completed", message?: string) => ({
    method: "turn/completed",
    params: { threadId: "thr_1", turn: { id: turnId, status, ...(message ? { error: { message } } : {}) } },
  });
  const compactionItem = (method: string, turnId: string) => ({
    method,
    params: { threadId: "thr_1", turnId, item: { type: "contextCompaction", id: `cc-${turnId}` } },
  });
  const refused = (turnId: string) => ({
    method: "error",
    params: {
      threadId: "thr_1",
      turnId,
      willRetry: true,
      error: { message: "Reconnecting... 1/5", additionalDetails: REFUSAL },
    },
  });

  async function startTurn(turnId: string, content = "do the thing") {
    adapter.sendBrowserMessage({ type: "user_message", content } as BrowserOutgoingMessage);
    await tick();
    await answer("turn/start", { turn: { id: turnId } });
    await send(started(turnId));
  }

  /** A step's output joined the history: Codex reports its token usage and sends the next request. */
  async function step(added: { bytes?: number; images?: number }, threadId = "thr_1") {
    record.bytes += added.bytes ?? 0;
    record.images += added.images ?? 0;
    await send({
      method: "thread/tokenUsage/updated",
      params: { threadId, turnId: "any", tokenUsage: { total: {}, last: {}, modelContextWindow: 700_000 } },
    });
  }

  /** Codex running a compaction requested with thread/compact/start, as its own turn. */
  async function runCompaction(turnId: string, status = "completed") {
    await answer("thread/compact/start");
    await send(started(turnId), compactionItem("item/started", turnId));
    if (status === "completed") {
      record.bytes = 100_000;
      record.images = 0;
      await send(compactionItem("item/completed", turnId));
    }
    await send(completed(turnId, status));
  }

  /** The turn that only makes Codex read the thread's record again: interrupted as it starts, then reverted. */
  async function runReload(turnId: string, newPath = "/rollout-2") {
    await answer("thread/compact/start");
    await send(started(turnId), compactionItem("item/started", turnId));
    expect(lastRequest(stdin, "turn/interrupt")?.params.turnId).toBe(turnId);
    await answer("turn/interrupt");
    await send(completed(turnId, "interrupted"));
    expect(lastRequest(stdin, "thread/revert")?.params).toEqual({ threadId: "thr_1", beforeTurnId: turnId });
    record.path = newPath;
    await answer("thread/revert", { thread: { id: "thr_1", path: newPath } });
  }

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("interrupts, compacts and continues a turn whose requests get too large, as one turn for the bridge", async () => {
    await start();
    await startTurn("turn_1");

    // 29 MiB leaves room for another step like these; many small images are no reason to compact.
    for (let i = 0; i < 29; i++) await step({ bytes: MIB, images: 4 });
    expect(count("turn/interrupt")).toBe(0);

    // At 30 MiB the next step might not fit.
    await step({ bytes: MIB, images: 1 });
    expect(lastRequest(stdin, "turn/interrupt")?.params).toEqual({ threadId: "thr_1", turnId: "turn_1" });
    await answer("turn/interrupt");

    // The interrupted turn's end is kept from the bridge; the compaction starts.
    await send(completed("turn_1", "interrupted"));
    expect(results()).toEqual([]);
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
    expect(count("turn/steer")).toBe(0);

    // The compaction's own turn is invisible to the bridge.
    await runCompaction("turn_compact");
    expect(results()).toEqual([]);
    expect(leaveOutImages).not.toHaveBeenCalled();

    // The work continues in a new Codex turn with a note for the model.
    const continuation = lastRequest(stdin, "turn/start");
    expect(continuation.params.input[0].text).toContain("compacted this conversation in the middle of your turn");
    await send(started("turn_2"));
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
    await send(completed("turn_2"));
    expect(results()).toEqual([expect.objectContaining({ codex_turn_id: "turn_1", is_error: false })]);
    expect(turnStarted.mock.calls.map((call) => call[0])).toEqual(["turn_1"]);
  });

  it("keeps room for a step as large as the largest one so far", async () => {
    await start();
    await startTurn("turn_1");
    await step({ bytes: 8 * MIB, images: 5 });
    await step({ bytes: 8 * MIB, images: 5 });
    await step({ bytes: 7 * MIB, images: 5 });
    expect(count("turn/interrupt")).toBe(0);
    // 25 MiB: another 8 MiB step would not fit any more.
    await step({ bytes: 2 * MIB, images: 1 });
    expect(count("turn/interrupt")).toBe(1);
  });

  it("limits the number of images only for models that do", async () => {
    await start({}, "gpt-6.2-astra");
    await startTurn("turn_1");
    await step({ bytes: MIB, images: 45 });
    // The largest step so far (45 images) would not fit again.
    expect(count("turn/interrupt")).toBe(1);

    await start({}, "gpt-6.3-astra");
    await startTurn("turn_1");
    await step({ bytes: MIB, images: 45 });
    await step({ bytes: MIB, images: 45 });
    expect(count("turn/interrupt")).toBe(0);
  });

  it("compacts before a turn when the resumed thread is already near the limit", async () => {
    await start({ bytes: 31 * MIB, images: 20 });

    adapter.sendBrowserMessage({ type: "user_message", content: "next task" } as BrowserOutgoingMessage);
    await tick();
    // The compaction goes first and the message waits for it.
    expect(count("turn/start")).toBe(0);
    await runCompaction("turn_compact");

    expect(JSON.stringify(lastRequest(stdin, "turn/start").params.input)).toContain("next task");
    await answer("turn/start", { turn: { id: "turn_1" } });
    expect(turnStarted.mock.calls.map((call) => call[0])).toEqual(["turn_1"]);
    expect(results()).toEqual([]);
  });

  it("revives a thread that is over the limit already by leaving out images, without a doomed compaction", async () => {
    await start({ bytes: 36 * MIB, images: 30 });
    adapter.sendBrowserMessage({ type: "user_message", content: "are you there?" } as BrowserOutgoingMessage);
    await tick();
    await runReload("turn_reload");
    expect(leaveOutImages).toHaveBeenCalledWith("/rollout-1", { maxBytes: 16 * MIB, maxImages: null });
    // On another machine the limits arrive as JSON.
    const limits = leaveOutImages.mock.calls[0][1];
    expect(JSON.parse(JSON.stringify(limits))).toEqual(limits);

    expect(JSON.stringify(lastRequest(stdin, "turn/start").params.input)).toContain("are you there?");
    // The turn used for the reload shows neither as a compaction nor as a turn.
    expect(emitted.filter((msg) => msg.type === "status_change")).toEqual([]);
    expect(results()).toEqual([]);
  });

  it("recovers a turn at its first refused request and continues it", async () => {
    await start();
    await startTurn("turn_1");
    // One step added more than the room kept, so the request after it is refused.
    record = { ...record, bytes: 34 * MIB, images: 10 };
    await send(refused("turn_1"));
    expect(lastRequest(stdin, "turn/interrupt")?.params.turnId).toBe("turn_1");
    await answer("turn/interrupt");
    await send(completed("turn_1", "interrupted"));
    await runReload("turn_reload");

    const note = lastRequest(stdin, "turn/start").params.input[0].text;
    expect(note).toContain("left the 5 oldest images out");
    await answer("turn/start", { turn: { id: "turn_2" } });
    await send(completed("turn_2"));
    expect(results()).toEqual([expect.objectContaining({ codex_turn_id: "turn_1", is_error: false })]);
  });

  it("recovers when the refusal only shows as the turn's failure, and learns an image limit from it", async () => {
    await start({}, "gpt-9-new");
    await startTurn("turn_1");
    await step({ bytes: MIB, images: 51 });
    expect(count("turn/interrupt")).toBe(0);
    await send(completed("turn_1", "failed", "Exceeded maximum number of images (50) allowed in the request."));
    expect(results()).toEqual([]);
    await runReload("turn_reload");
    expect(leaveOutImages).toHaveBeenCalledWith("/rollout-1", { maxBytes: 16 * MIB, maxImages: 25 });
    await answer("turn/start", { turn: { id: "turn_2" } });

    // From now on it compacts before that many images.
    await step({ images: 21 });
    await answer("turn/interrupt");
    await send(completed("turn_2", "interrupted"));
    await runCompaction("turn_compact");
    expect(results()).toEqual([]);
  });

  it("leaves images out when the compaction itself is refused, and closes what it showed", async () => {
    await start({ bytes: 31 * MIB, images: 20 });
    adapter.sendBrowserMessage({ type: "user_message", content: "next task" } as BrowserOutgoingMessage);
    await tick();
    await answer("thread/compact/start");
    await send(started("turn_compact"), compactionItem("item/started", "turn_compact"), refused("turn_compact"));
    expect(lastRequest(stdin, "turn/interrupt")?.params.turnId).toBe("turn_compact");
    await answer("turn/interrupt");
    await send(completed("turn_compact", "interrupted"));
    await runReload("turn_reload");
    expect(emitted.flatMap((msg) => (msg.type === "status_change" ? [msg.status] : []))).toEqual(["compacting", null]);
    expect(JSON.stringify(lastRequest(stdin, "turn/start").params.input)).toContain("next task");
  });

  it("reports the failure when there is no image to leave out, without restarting Codex", async () => {
    await start();
    await startTurn("turn_1");
    leaveOutImages.mockResolvedValue(0);
    await send(completed("turn_1", "failed", REFUSAL));
    await answer("thread/compact/start");
    await send(started("turn_reload"));
    await answer("turn/interrupt");
    await send(completed("turn_reload", "interrupted"));
    expect(count("thread/revert")).toBe(0);
    expect(results()).toEqual([
      expect.objectContaining({ codex_turn_id: "turn_1", is_error: true, result: expect.stringContaining("413") }),
    ]);
    expect(kill).not.toHaveBeenCalled();
  });

  it("restarts Codex when it cannot load the trimmed thread, since a new process reads the record", async () => {
    await start();
    await startTurn("turn_1");
    record = { ...record, bytes: 34 * MIB, images: 10 };
    await send(completed("turn_1", "failed", REFUSAL));
    await answer("thread/compact/start");
    await send(started("turn_reload"));
    await answer("turn/interrupt");
    await send(completed("turn_reload", "interrupted"));
    stdout.push({ id: lastRequest(stdin, "thread/revert").id, error: { code: -32600, message: "not supported" } });
    await tick();
    await tick();
    expect(results()).toEqual([expect.objectContaining({ codex_turn_id: "turn_1", is_error: true })]);
    expect(kill).toHaveBeenCalledWith("SIGTERM");
  });

  it("stops recovering a turn that is refused again and again", async () => {
    await start();
    await startTurn("turn_1");
    for (let i = 1; i <= 3; i++) {
      record = { ...record, bytes: 34 * MIB, images: 10 };
      await send(completed(`turn_${i}`, "failed", REFUSAL));
      expect(results()).toEqual([]);
      await runReload(`turn_reload_${i}`, `/rollout-${i + 1}`);
      await answer("turn/start", { turn: { id: `turn_${i + 1}` } });
    }
    await send(completed("turn_4", "failed", REFUSAL));
    expect(results()).toEqual([expect.objectContaining({ codex_turn_id: "turn_1", is_error: true })]);
  });

  it("sends held input on when Codex never starts the compaction it accepted", async () => {
    await start({ bytes: 31 * MIB, images: 20 });
    vi.useFakeTimers();
    try {
      adapter.sendBrowserMessage({ type: "user_message", content: "next task" } as BrowserOutgoingMessage);
      await vi.advanceTimersByTimeAsync(5);
      stdout.push({ id: lastRequest(stdin, "thread/compact/start").id, result: {} });
      await vi.advanceTimersByTimeAsync(5);
      expect(count("turn/start")).toBe(0);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(JSON.stringify(lastRequest(stdin, "turn/start")?.params.input)).toContain("next task");
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends the turn as interrupted when the user stops it during the compaction", async () => {
    await start();
    await startTurn("turn_1");
    await step({ bytes: 31 * MIB, images: 20 });
    await answer("turn/interrupt");
    await send(completed("turn_1", "interrupted"));

    await answer("thread/compact/start");
    await send(started("turn_compact"));
    adapter.sendBrowserMessage({ type: "interrupt" } as BrowserOutgoingMessage);
    await tick();
    // The user's stop reaches the compaction, which Codex then ends as interrupted.
    expect(lastRequest(stdin, "turn/interrupt")?.params.turnId).toBe("turn_compact");
    await send(completed("turn_compact", "interrupted"));

    expect(results()).toEqual([expect.objectContaining({ codex_turn_id: "turn_1", stop_reason: "interrupted" })]);
    expect(count("turn/start")).toBe(1);
  });

  it("lets a turn that ended before the interrupt reached it end as usual", async () => {
    await start();
    await startTurn("turn_1");
    await step({ bytes: 31 * MIB, images: 20 });
    await send(completed("turn_1"));

    expect(results()).toEqual([expect.objectContaining({ codex_turn_id: "turn_1", is_error: false })]);
    expect(count("thread/compact/start")).toBe(0);

    // The next turn compacts first.
    await answer("turn/interrupt");
    adapter.sendBrowserMessage({ type: "user_message", content: "next" } as BrowserOutgoingMessage);
    await tick();
    expect(count("thread/compact/start")).toBe(1);
  });

  it("continues without retrying when the compaction fails, and tries again on the next turn", async () => {
    await start();
    await startTurn("turn_1");
    await step({ bytes: 31 * MIB, images: 20 });
    await answer("turn/interrupt");
    await send(completed("turn_1", "interrupted"));
    await runCompaction("turn_compact", "failed");

    await answer("turn/start", { turn: { id: "turn_2" } });
    // More images in the continuation do not start another compaction in this turn.
    await step({ bytes: 100, images: 1 });
    expect(count("turn/interrupt")).toBe(1);

    await send(completed("turn_2"));
    expect(results()).toEqual([expect.objectContaining({ codex_turn_id: "turn_1" })]);
    adapter.sendBrowserMessage({ type: "user_message", content: "next" } as BrowserOutgoingMessage);
    await tick();
    expect(count("thread/compact/start")).toBe(2);
  });

  it("ignores other threads (native sub-agents)", async () => {
    await start();
    await startTurn("turn_1");
    record = { ...record, bytes: 31 * MIB, images: 20 };
    await step({}, "thr_child");
    expect(count("turn/interrupt")).toBe(0);
  });

  describe("/compact", () => {
    it("compacts an idle thread and holds a message sent meanwhile", async () => {
      await start({ bytes: 1000 });
      adapter.sendBrowserMessage({ type: "codex_compact" });
      await tick();
      adapter.sendBrowserMessage({ type: "user_message", content: "and then this" } as BrowserOutgoingMessage);
      await tick();
      expect(count("turn/start")).toBe(0);
      await runCompaction("turn_compact");
      const status = emitted.find((msg) => msg.type === "status_change");
      expect(status).toMatchObject({ status: "compacting", codexCompactionCause: "manual" });
      expect(JSON.stringify(lastRequest(stdin, "turn/start").params.input)).toContain("and then this");
      expect(results()).toEqual([]);
    });

    it("compacts in the middle of a running turn, which then goes on", async () => {
      await start({ bytes: 1000 });
      await startTurn("turn_1");
      adapter.sendBrowserMessage({ type: "codex_compact" });
      await tick();
      await answer("turn/interrupt");
      await send(completed("turn_1", "interrupted"));
      await runCompaction("turn_compact");
      expect(lastRequest(stdin, "turn/start").params.input[0].text).toContain("because you were sent /compact");
      expect(results()).toEqual([]);
    });

    it("makes room first when the thread is too large to compact", async () => {
      await start({ bytes: 36 * MIB, images: 30 });
      adapter.sendBrowserMessage({ type: "codex_compact" });
      await tick();
      await runReload("turn_reload");
      await runCompaction("turn_compact");
      expect(errors()).toEqual([]);
      expect(count("thread/compact/start")).toBe(2);
    });

    it("says so when the compaction fails", async () => {
      await start({ bytes: 1000 });
      adapter.sendBrowserMessage({ type: "codex_compact" });
      await tick();
      await answer("thread/compact/start");
      await send(started("turn_compact"), completed("turn_compact", "failed", "stream disconnected"));
      expect(errors()).toEqual(["Compaction failed: stream disconnected"]);
    });
  });
});
