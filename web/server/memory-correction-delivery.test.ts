/**
 * Which inputs carry waiting memory corrections. A Codex herd batch never does: pruning a stale
 * batch replaces its text or drops it, which would lose a correction already counted as told;
 * the turn the batch starts gets the corrections instead.
 */
import { describe, expect, it } from "vitest";
import { attachMemoryCorrections, type MemoryCorrectionSession } from "./memory-correction-delivery.js";

const notice = { text: "[Memory correction] `tools/a.md` was corrected after you read it.", notes: ["tools/a.md"] };
const session = (backendType: string): MemoryCorrectionSession => ({
  id: "leader",
  backendType,
  isGenerating: false,
  pendingMemoryCorrections: [notice],
});
const herdBatch = {
  type: "user_message" as const,
  content: "1 event from 1 session",
  agentSource: { sessionId: "herd-events" },
};

describe("attachMemoryCorrections", () => {
  it("leaves a Codex herd batch alone and keeps the corrections waiting", () => {
    const codex = session("codex");
    expect(attachMemoryCorrections(codex, herdBatch)).toBeNull();
    expect(codex.pendingMemoryCorrections).toEqual([notice]);
  });

  it("carries them on a Claude herd batch and puts them back if it is not accepted", () => {
    const claude = session("claude-sdk");
    const attached = attachMemoryCorrections(claude, herdBatch);
    expect(attached?.message.deliveryContent).toContain(notice.text);
    expect(claude.pendingMemoryCorrections).toEqual([]);

    attached!.restore();
    expect(claude.pendingMemoryCorrections).toEqual([notice]);
  });
});
