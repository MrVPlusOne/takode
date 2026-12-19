import { describe, expect, it } from "vitest";
import type { AttentionTriage } from "../../shared/attention-triage.js";
import type { SessionNotification } from "../types.js";
import { assistantAttentionOrder, type AttentionLeaders } from "./assistant-attention.js";
import type { GlobalNeedsInputEntry } from "./global-needs-input.js";
import { attentionCursorFor, buildNextAttentionQueue, pickAttentionAfter } from "./next-attention.js";

const NOW = Date.parse("2026-12-18T13:00:00-08:00");
const HOUR = 3_600_000;

function question(id: string, threadKey: string, timestamp: number): GlobalNeedsInputEntry {
  const notification = {
    id,
    category: "needs-input",
    timestamp,
    threadKey,
    summary: `ask ${id}`,
  } as SessionNotification;
  return { sessionId: "leader", sessionName: "Leader", sessionNum: 7, notification };
}

function answer(id: string, threadKey: string, timestamp: number, unreadReason?: "quest-complete") {
  const notification = {
    id,
    category: "review",
    timestamp,
    threadKey,
    done: false,
    ...(unreadReason ? { unreadReason } : {}),
  } as SessionNotification;
  return { sessionId: "leader", threadKey, label: threadKey, timestamp, notification };
}

function leaders(triage: Record<string, AttentionTriage>): AttentionLeaders {
  return { has: (sessionId) => sessionId === "leader", triage: (_sessionId, ref) => triage[ref] };
}

const quick = (at: number): AttentionTriage => ({
  label: { effort: "quick", waits: "next", step: "Say go", at, through: at },
});

describe("assistantAttentionOrder", () => {
  // The same items as today's queue, moved by the Scribes' labels and the user's looks: a question
  // the user looked at and left drops into its effort group below what is new, an FYI result goes to
  // the bottom, and a thread's unread answers stay together in reading order.
  it("moves places into their groups and keeps a thread's answers together", () => {
    const byType = buildNextAttentionQueue({
      needsInput: [question("n-1", "q-1", NOW - HOUR)],
      notifyMe: [],
      unread: [
        answer("n-2", "q-2", NOW - 2 * HOUR),
        answer("n-3", "q-2", NOW - 3 * HOUR),
        answer("n-4", "q-3", NOW - HOUR),
      ],
    });
    const assistant = assistantAttentionOrder(
      byType,
      leaders({
        "n-1": {
          label: { effort: "think", waits: "agent", step: "Read the report first", at: NOW },
          seenAt: NOW - 30 * 60_000,
        },
        "q-2": quick(NOW - 30 * 60_000),
        "q-3": { label: { effort: "fyi", waits: "none", step: "Plan posted", at: NOW, through: NOW } },
      }),
      NOW,
    );
    expect(assistant.queue.map((item) => item.key)).toEqual([
      "unread:leader:n-3",
      "unread:leader:n-2",
      "needs-input:leader:n-1",
      "unread:leader:n-4",
    ]);
    expect([...assistant.places.values()].map((place) => place.lane)).toEqual(["new", "think", "fyi"]);
    expect(assistant.places.get("thread:leader:q-2")).toMatchObject({
      lane: "new",
      ref: { sessionId: "leader", ref: "q-2" },
      since: NOW - 3 * HOUR,
    });
    expect(assistant.places.get("needs-input:leader:n-1")).toMatchObject({ ref: { sessionId: "leader", ref: "n-1" } });
  });

  // Next walks the assistant order: its cursor holds places in that order, not today's.
  it("places items so Next walks the assistant order", () => {
    const byType = buildNextAttentionQueue({
      needsInput: [question("n-1", "q-1", NOW - HOUR)],
      notifyMe: [],
      unread: [answer("n-2", "q-2", NOW - 2 * HOUR)],
    });
    const assistant = assistantAttentionOrder(
      byType,
      leaders({ "n-1": { label: { effort: "think", waits: "next", step: "Read", at: NOW } }, "q-2": quick(NOW) }),
      NOW,
    );
    const first = pickAttentionAfter(assistant.queue, null)!.item;
    expect(first.key).toBe("unread:leader:n-2");
    expect(pickAttentionAfter(assistant.queue, attentionCursorFor(first))!.item.key).toBe("needs-input:leader:n-1");
  });

  // Outside leaders (an ordinary session's question) nothing is labelled or put off: it holds that
  // session up, so it is new and paused.
  it("gives no ref to items outside leaders", () => {
    const entry = { ...question("n-9", "main", NOW), sessionId: "worker" };
    const assistant = assistantAttentionOrder(
      buildNextAttentionQueue({ needsInput: [entry], notifyMe: [], unread: [] }),
      leaders({}),
      NOW,
    );
    expect([...assistant.places.values()]).toEqual([{ lane: "new", since: NOW, paused: true }]);
  });

  // A finished quest's notice comes a minute or two after the answer holding the decision: the
  // answer's fresh label keeps its lane and step instead of the thread sorting as new again.
  it("keeps a thread's label through a finished quest's notice after its answer", () => {
    const byType = buildNextAttentionQueue({
      needsInput: [],
      notifyMe: [],
      unread: [answer("n-2", "q-2", NOW - 3 * 60_000), answer("n-3", "q-2", NOW - 60_000, "quest-complete")],
    });
    const label = { effort: "think" as const, waits: "next" as const, step: "Read the report", at: NOW - 2 * 60_000 };
    const assistant = assistantAttentionOrder(
      byType,
      leaders({ "q-2": { label: { ...label, through: NOW - 2 * 60_000 } } }),
      NOW,
    );
    expect(assistant.places.get("thread:leader:q-2")).toMatchObject({
      lane: "new",
      label: { step: "Read the report" },
    });
  });
});
