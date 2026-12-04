import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockExecSync = vi.hoisted(() => vi.fn());
const mockExec = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execSync: mockExecSync, exec: mockExec }));
// The memory catalog a fresh conversation gets is not what these tests check.
vi.mock("./memory-catalog-injection.js", () => ({ buildMemoryCatalogInjectionBundle: async () => null }));

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClaudeSdkTestBackend } from "./claude-sdk-test-helpers.js";
import { questSources } from "./quest-source-index.js";
import { SessionStore } from "./session-store.js";
import { WsBridge } from "./ws-bridge.js";
import type { BoardRow } from "./session-types.js";

// A leader learns where a side quest's result goes from the messages it gets about that quest,
// such as its worker's events, instead of working it out from the rules each time. These tests
// drive the real bridge: q-43 is a side quest filed from the user's request u1 in q-42's thread.

const HERD = { sessionId: "herd-events", sessionLabel: "Herd Events" };
let bridge: WsBridge;
let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "side-quest-note-bridge-test-"));
  bridge = new WsBridge();
  bridge.store = new SessionStore(tempDir);
  bridge.onCLIRelaunchNeeded = vi.fn();
  bridge.launcher = {
    touchActivity: vi.fn(),
    touchUserMessage: vi.fn(),
    setCLISessionId: vi.fn(),
    getSession: vi.fn(() => ({
      sessionId: "leader",
      state: "connected",
      backendType: "claude-sdk",
      isOrchestrator: true,
    })),
    takeRecovery: vi.fn(),
  } as any;
  questSources.record([
    {
      questId: "q-43",
      relationships: { startedFrom: { sessionId: "leader", messageId: "raw-u1", threadKey: "q-42", timestamp: 10 } },
    },
  ]);
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function leaderWithSideQuest() {
  const session = bridge.getOrCreateSession("leader", "claude-sdk");
  session.messageHistory.push({
    type: "user_message",
    id: "raw-u1",
    leaderUserMessageId: "u1",
    content: "Is the run healthy, and are any branches unmerged?",
    timestamp: 10,
    threadKey: "q-42",
    questId: "q-42",
    leaderResponseCoverageVersion: 1,
  });
  session.board.set("q-43", { questId: "q-43", createdAt: 15, updatedAt: 15 } as BoardRow);
  return createClaudeSdkTestBackend("leader").attach(bridge);
}

describe("messages a leader gets in a side quest's thread", () => {
  it("say whose side quest it is and which request its result answers", () => {
    const backend = leaderWithSideQuest();
    bridge.injectUserMessage("leader", "1 event from 1 session  #9 | turn_end", HERD, undefined, {
      threadKey: "q-43",
      questId: "q-43",
    });
    expect(backend.promptTexts().at(-1)).toContain(
      "q-43 is a side quest of q-42: when its result is ready, post it in q-42 as an answer to u1.",
    );
  });

  it("add nothing in other threads", () => {
    const backend = leaderWithSideQuest();
    bridge.injectUserMessage("leader", "1 event from 1 session  #8 | turn_end", HERD, undefined, {
      threadKey: "q-42",
      questId: "q-42",
    });
    expect(backend.promptTexts().at(-1)).not.toContain("side quest");
  });
});

// A leader's Waiting thread whose quest finished: the ask to settle it rides along with the news
// the leader gets anyway (a worker's event, the landing notice), so it arrives in the same turn
// instead of as a separate wake. A person's own message and Takode's reminders are left as written.
describe("Waiting checks riding along with a leader's news", () => {
  const LANDING = { sessionId: "landing-queue", sessionLabel: "Landing Queue" };

  async function leaderWaitingOn(questId: string) {
    const session = bridge.getOrCreateSession("leader", "claude-sdk");
    session.state.leaderThreadStatuses = {
      "q-45": {
        kind: "waiting",
        label: "Thread Waiting",
        threadKey: "q-45",
        summary: `follow-up running in ${questId}`,
        messageId: "m-1",
        timestamp: 5,
        updatedAt: 5,
      },
    };
    // The quest store as the bridge last read it.
    (bridge.leaderWaits as unknown as { deps: { listQuests: () => Promise<unknown[]> } }).deps.listQuests =
      async () => [
        { questId: "q-45", status: "done", completedAt: 1 },
        { questId, status: "done", completedAt: 20 },
      ];
    await bridge.leaderWaits.refresh();
    return { session, backend: createClaudeSdkTestBackend("leader").attach(bridge) };
  }

  it("adds the ask for the thread waiting on a finished quest to that quest's worker event", async () => {
    const { session, backend } = await leaderWaitingOn("q-46");
    bridge.injectUserMessage(
      "leader",
      "1 event from 1 session  #9 | turn_end | q-46: in_progress → done",
      HERD,
      undefined,
      {
        threadKey: "q-46",
        questId: "q-46",
      },
    );
    const prompt = backend.promptTexts().at(-1)!;
    expect(prompt).toContain("[Waiting check]");
    expect(prompt).toContain("- q-45, Waiting since");
    expect(prompt).toContain("q-46 is done");
    // Asked once: the next delivery does not repeat it, and the status is still the leader's.
    bridge.injectUserMessage("leader", "1 event from 1 session  #9 | turn_end", HERD);
    expect(backend.promptTexts().at(-1)).not.toContain("[Waiting check]");
    expect(session.state.leaderThreadStatuses!["q-45"]!.kind).toBe("waiting");
  });

  it("leaves a person's message and Takode's own reminders as written", async () => {
    await leaderWaitingOn("q-46");
    // q-43 is also a side quest here, whose note goes on news in its thread but not on these.
    const backend = leaderWithSideQuest();
    bridge.injectUserMessage("leader", "Answer: B", undefined, undefined, { threadKey: "q-43", questId: "q-43" });
    expect(backend.promptTexts().at(-1)).toContain("Answer: B");
    expect(backend.promptTexts().at(-1)).not.toMatch(/is a side quest of|Waiting check/);
    const system = { sessionId: "system:restart-continuation:x", sessionLabel: "System" };
    bridge.injectUserMessage("leader", "Continue.", system, undefined, { threadKey: "q-43", questId: "q-43" });
    expect(backend.promptTexts().at(-1)).toContain("Continue.");
    expect(backend.promptTexts().at(-1)).not.toMatch(/is a side quest of|Waiting check/);
  });

  it("says once where a side quest's result goes in the landing notice", () => {
    const backend = leaderWithSideQuest();
    bridge.injectUserMessage("leader", "[Landing queue] q-43 landed on main.", LANDING, undefined, {
      threadKey: "q-43",
      questId: "q-43",
    });
    const prompt = backend.promptTexts().at(-1)!;
    expect(prompt.split("q-43 is a side quest of q-42").length - 1).toBe(1);
  });
});
