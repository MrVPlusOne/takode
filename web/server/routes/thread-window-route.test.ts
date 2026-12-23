/**
 * `GET /sessions/:id/thread-window`: what a browser loads of a leader's thread before the user opens
 * it. A thread it never showed comes as the few messages around what opening lands on; one it holds
 * comes as what changed since, so a preload never costs a whole conversation.
 */
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { BrowserIncomingMessage, SessionNotification } from "../session-types.js";
import { registerThreadWindowRoute } from "./thread-window-route.js";

const turn = (threadKey: string, index: number): BrowserIncomingMessage[] =>
  [
    { type: "user_message", id: `u${index}`, content: `ask ${index}`, timestamp: index * 10, threadKey },
    {
      type: "assistant",
      parent_tool_use_id: null,
      timestamp: index * 10 + 1,
      threadKey,
      message: { id: `a${index}`, role: "assistant", content: [{ type: "text", text: `answer ${index}` }] },
    },
    { type: "result", data: { is_error: false } },
  ] as unknown as BrowserIncomingMessage[];

const unread = (id: string, messageId: string, fields: Partial<SessionNotification> = {}) =>
  ({
    id,
    category: "review",
    unreadReason: "answer",
    done: false,
    messageId,
    threadKey: "q-1",
    timestamp: 1,
    ...fields,
  }) as unknown as SessionNotification;

function app(notifications: SessionNotification[] = [], options: { leader?: boolean } = {}) {
  const messageHistory = Array.from({ length: 12 }, (_, index) => turn("q-1", index)).flat();
  const session = { id: "lead", messageHistory, notifications, state: {} };
  const api = new Hono();
  registerThreadWindowRoute(api, {
    launcher: { getSession: () => ({ isOrchestrator: options.leader ?? true }) } as never,
    wsBridge: { getSession: (id: string) => (id === "lead" ? session : null) } as never,
    resolveId: (raw) => (raw === "lead" ? raw : null),
  });
  const get = async (query: string) => {
    const response = await api.request(`/sessions/lead/thread-window?${query}`);
    return { status: response.status, body: (await response.json()) as { message: any; error?: string } };
  };
  return { get, messageHistory };
}

const ids = (message: any) => message.entries.map((entry: any) => entry.message.id ?? entry.message.message?.id);

describe("GET /sessions/:id/thread-window", () => {
  it("gives only the messages around the one opening lands on, as a partial window", async () => {
    const { body } = await app().get("thread=q-1&message=a5");
    expect(body.message).toMatchObject({ type: "thread_window_sync", thread_key: "q-1", window: { partial: true } });
    expect(ids(body.message)).toContain("a5");
    expect(ids(body.message)).not.toContain("a0");
    expect(ids(body.message)).not.toContain("a11");
  });

  it("finds the thread's first unread result itself, an answer before a finished quest", async () => {
    const { body } = await app([
      unread("n1", "a2", { unreadReason: "quest-complete", timestamp: 1 }),
      unread("n2", "a8", { timestamp: 5 }),
      unread("n3", "a1", { threadKey: "q-2", timestamp: 0 }),
    ]).get("thread=q-1");
    expect(body.message.window.target_message_id).toBe("a8");
  });

  it("gives what changed since the window the browser holds", async () => {
    const { get, messageHistory } = app();
    const held = (await get("thread=q-1&held=none")).body.message;
    expect(held.window.partial).toBeUndefined();
    messageHistory.push(...turn("q-1", 12));
    const { message } = (await get(`thread=q-1&held=${held.window.window_hash}`)).body;
    expect(message.entries_delta.base).toBe(held.window.window_hash);
    expect(ids(message)).toContain("a12");
    expect(ids(message)).not.toContain("a5");
  });

  it("has nothing for a thread with no unread result, and refuses Main and other sessions", async () => {
    expect((await app().get("thread=q-1")).body).toEqual({ message: null });
    expect((await app().get("thread=main&message=a1")).status).toBe(400);
    expect((await app([], { leader: false }).get("thread=q-1&message=a1")).status).toBe(409);
  });
});
