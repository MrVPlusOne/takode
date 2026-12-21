import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockExecSync = vi.hoisted(() => vi.fn());
const mockExec = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execSync: mockExecSync, exec: mockExec }));

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WsBridge } from "./ws-bridge.js";
import { createClaudeSdkTestBackend, type ClaudeSdkTestBackend } from "./claude-sdk-test-helpers.js";
import { SessionStore } from "./session-store.js";
import { MEMORY_CORRECTION_MESSAGE_SOURCE } from "../shared/memory-correction.js";
import { deliverMemoryCorrection } from "./memory-correction-delivery.js";

/**
 * When a memory note is corrected, every session that read it used to be woken at once: idle
 * workers on other quests each started a turn, reread the note, said nothing changed, and woke
 * their leader. Now a running session still hears at once, while an idle one hears with its next
 * ordinary input, through the real Claude adapter path.
 */
describe("memory corrections through the bridge", () => {
  let tempDir: string;
  let bridge: WsBridge;
  let cli: ClaudeSdkTestBackend;

  const notice = (path: string, subject: string) => ({
    text: `[Memory correction] \`${path}\` was corrected after you read it: "${subject}".`,
    notes: [path],
  });
  const tell = (text: { text: string; notes: string[] }) =>
    deliverMemoryCorrection(bridge.getSession("worker")!, text, (body) =>
      bridge.injectUserMessage("worker", body, MEMORY_CORRECTION_MESSAGE_SOURCE),
    );
  const correctionsShown = () =>
    bridge
      .getSession("worker")!
      .messageHistory.filter(
        (entry) =>
          entry.type === "user_message" && entry.agentSource?.sessionId === MEMORY_CORRECTION_MESSAGE_SOURCE.sessionId,
      );

  /** Let the turn-start delivery, which runs after the routing that started the turn, happen. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "memory-correction-"));
    bridge = new WsBridge();
    bridge.store = new SessionStore(tempDir);
    bridge.launcher = {
      touchActivity: vi.fn(),
      touchUserMessage: vi.fn(),
      getSession: vi.fn(() => ({ herdedBy: "leader" })),
    } as any;
    cli = createClaudeSdkTestBackend("worker").attach(bridge);
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("waits for an idle session's next input instead of starting a turn", async () => {
    expect(tell(notice("tools/a.md", "The flag is --fast"))).toBe("next_input");
    // No prompt reaches Claude: the correction alone does not wake the worker.
    expect(cli.promptTexts()).toEqual([]);

    bridge.injectUserMessage("worker", "Next step: run the eval", { sessionId: "leader", sessionLabel: "#1 Leader" });

    await settle();
    // Once only: the turn this input starts does not send the taken corrections again.
    expect(cli.promptTexts()).toHaveLength(1);
    expect(cli.promptTexts()[0]).toMatch(/Next step: run the eval\n\n\[Memory correction\] `tools\/a.md`/);
    // The feed shows it as its own memory-correction entry, and it is sent only once.
    expect(correctionsShown()).toHaveLength(1);
    expect(bridge.getSession("worker")!.pendingMemoryCorrections).toEqual([]);
  });

  it("keeps only the latest waiting correction of the same note", () => {
    tell(notice("tools/a.md", "First fix"));
    tell(notice("tools/b.md", "Other note"));
    tell(notice("tools/a.md", "Second fix"));

    expect(bridge.getSession("worker")!.pendingMemoryCorrections!.map((waiting) => waiting.text)).toEqual([
      expect.stringContaining("Other note"),
      expect.stringContaining("Second fix"),
    ]);
  });

  it("does not ride inside Takode's own system messages, but reaches the turn one starts", async () => {
    tell(notice("tools/a.md", "The flag is --fast"));

    bridge.injectUserMessage("worker", "Context was compacted", { sessionId: "system:compaction-recovery" });
    expect(cli.promptTexts()[0]).not.toContain("[Memory correction]");
    await settle();

    expect(cli.promptTexts()).toHaveLength(2);
    expect(cli.promptTexts()[1]).toContain("[Memory correction] `tools/a.md`");
    expect(bridge.getSession("worker")!.pendingMemoryCorrections).toEqual([]);
  });

  it("reaches a turn Claude starts by itself, such as after a background command finished", async () => {
    // The worker waited on a background eval with nothing else coming: the eval's end starts a
    // turn with no input from Takode, and the worker may now act on the corrected note.
    tell(notice("tools/a.md", "The flag is --fast"));

    cli.message(
      JSON.stringify({
        type: "assistant",
        message: {
          id: "self-started",
          type: "message",
          role: "assistant",
          model: "claude-opus",
          content: [{ type: "text", text: "The eval finished; writing up the results." }],
          stop_reason: null,
          usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        },
        parent_tool_use_id: null,
        session_id: "cli",
      }),
    );
    expect(bridge.getSession("worker")!.isGenerating).toBe(true);
    await settle();

    expect(cli.promptTexts()).toEqual([expect.stringContaining("[Memory correction] `tools/a.md`")]);
    expect(bridge.getSession("worker")!.pendingMemoryCorrections).toEqual([]);
  });

  it("drops a waiting notice when a newer correction of the same note goes out at once", () => {
    tell(notice("tools/a.md", "First fix"));
    bridge.getSession("worker")!.isGenerating = true;

    expect(tell(notice("tools/a.md", "Second fix"))).toBe("now");

    expect(bridge.getSession("worker")!.pendingMemoryCorrections).toEqual([]);
  });

  it("tells a session running a turn at once, since it may be acting on the note now", () => {
    bridge.getSession("worker")!.isGenerating = true;

    expect(tell(notice("tools/a.md", "The flag is --fast"))).toBe("now");

    expect(cli.promptTexts().some((text) => text.includes("[Memory correction] `tools/a.md`"))).toBe(true);
    expect(bridge.getSession("worker")!.pendingMemoryCorrections ?? []).toEqual([]);
  });

  it("keeps waiting corrections across a restart", async () => {
    tell(notice("tools/a.md", "The flag is --fast"));
    bridge.persistSessionById("worker");
    await bridge.store!.flushAll();

    const restarted = new WsBridge();
    restarted.store = new SessionStore(tempDir);
    await restarted.restoreFromDisk();

    expect(restarted.getSession("worker")!.pendingMemoryCorrections).toEqual([
      notice("tools/a.md", "The flag is --fast"),
    ]);
  });
});
