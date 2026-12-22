import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lastReply, trimmedHistory, lastWrittenToAt } from "./batch-item-history.js";
import { SessionStore, type PersistedSession } from "./session-store.js";
import type { BrowserIncomingMessage } from "./session-types.js";

/**
 * How a batch item's conversation is read (its report) and what is kept of it
 * when it is archived, including that the shortened history is what a restarted
 * server loads from a real session store.
 */

function user(content: string, extra: Record<string, unknown> = {}): BrowserIncomingMessage {
  return { type: "user_message", content, timestamp: 1, ...extra } as BrowserIncomingMessage;
}

function assistant(text: string, extra: Record<string, unknown> = {}): BrowserIncomingMessage {
  return {
    type: "assistant",
    message: { id: `m-${text}`, role: "assistant", content: [{ type: "text", text }] },
    parent_tool_use_id: null,
    timestamp: 2,
    ...extra,
  } as unknown as BrowserIncomingMessage;
}

function toolCall(): BrowserIncomingMessage {
  return {
    type: "assistant",
    message: { id: "m-tool", role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }] },
    parent_tool_use_id: null,
    timestamp: 2,
  } as unknown as BrowserIncomingMessage;
}

describe("lastReply", () => {
  it("is the last top-level answer after the latest message, skipping tool calls and sub-agent text", () => {
    const history = [
      user("brief"),
      assistant("Working on it"),
      toolCall(),
      assistant("Done: drew the figure"),
      assistant("sub-agent chatter", { parent_tool_use_id: "agent-1" }),
    ];
    expect(lastReply(history)).toBe("Done: drew the figure");
  });

  it("is null while the latest message waits for its answer", () => {
    expect(lastReply([user("brief"), assistant("Done: first"), user("Use blue instead.")])).toBeNull();
    expect(lastReply([user("brief"), toolCall()])).toBeNull();
  });
});

describe("trimmedHistory", () => {
  it("keeps the brief, the final report and a note, and drops everything between", () => {
    const history = [user("brief"), assistant("Looking"), toolCall(), user("more"), assistant("Done: final")];
    const kept = trimmedHistory(history, "[Batch] full transcript in /t.jsonl");
    expect(kept.map((message) => (message.type === "user_message" ? message.content : message.type))).toEqual([
      "brief",
      "assistant",
      "[Batch] full transcript in /t.jsonl",
    ]);
    expect(lastReply(kept.slice(0, 2))).toBe("Done: final");
  });
});

describe("a trimmed item's stored history", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "batch-trim-"));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("is what a fresh store loads after the long history was saved and frozen", async () => {
    const long: BrowserIncomingMessage[] = [user("brief")];
    for (let index = 0; index < 60; index += 1) long.push(assistant(`step ${index}`), toolCall());
    long.push(assistant("Done: all steps"));
    const base = {
      id: "item-1",
      state: { session_id: "item-1", cwd: "/tmp" },
      pendingMessages: [],
      pendingPermissions: [],
    } as unknown as PersistedSession;
    const store = new SessionStore(root);
    store.saveSync({
      ...base,
      messageHistory: long,
      toolResults: [["t1", { content: "x".repeat(5000), is_error: false, timestamp: 1 }]],
    });
    await store.flushAll();

    const kept = trimmedHistory(long, "[Batch] kept only the report");
    store.saveSync({ ...base, messageHistory: kept, toolResults: [] });
    await store.flushAll();

    const loaded = await new SessionStore(root).load("item-1");
    expect(loaded?.messageHistory).toHaveLength(3);
    expect(lastReply(loaded!.messageHistory.slice(0, 2))).toBe("Done: all steps");
    expect(loaded?.toolResults ?? []).toEqual([]);
  });
});

describe("lastWrittenToAt", () => {
  it("counts the user and other sessions, not Takode's timers and notices", () => {
    const from = (timestamp: number, sessionId?: string) =>
      ({
        type: "user_message",
        content: "x",
        timestamp,
        ...(sessionId ? { agentSource: { sessionId } } : {}),
      }) as BrowserIncomingMessage;
    const isSession = (id: string) => id === "leader";
    const history = [from(1, "leader"), from(2), from(3, "timer:t1"), from(4, "ai-council")];
    expect(lastWrittenToAt(history, isSession)).toBe(2);
    expect(lastWrittenToAt([...history, from(5, "leader")], isSession)).toBe(5);
    expect(lastWrittenToAt([], isSession)).toBe(0);
  });
});
