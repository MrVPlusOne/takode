import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { projectBrowserSessionState, type SeenMessages, type SessionState } from "../session-types.js";
import { MAX_SEEN_MESSAGES, registerSessionMessagesSeenRoute } from "./session-messages-seen-route.js";

// The feed marks each of a leader's messages the user hasn't had on screen on any device. Browsers
// ask which of the messages they show are new and report the ones that came on screen; the state
// lives with the session, so it survives reloads and restarts.

const STARTED = 1_000_000;

beforeEach(() => vi.useFakeTimers({ now: STARTED }));
afterEach(() => vi.useRealTimers());

function makeRoute({ isOrchestrator = true, seenMessages }: { isOrchestrator?: boolean; seenMessages?: SeenMessages }) {
  const session = { id: "leader-abc", state: { seenMessages } as Partial<SessionState> };
  const persistSessionById = vi.fn();
  const api = new Hono();
  registerSessionMessagesSeenRoute(api, {
    launcher: { getSession: () => ({ isOrchestrator }) } as any,
    wsBridge: { getSession: () => session, persistSessionById } as any,
    resolveId: (raw) => (raw === "7" ? session.id : null),
  });
  const post = (route: string, body: unknown, id = "7") =>
    api.request(`/sessions/${id}/${route}`, { method: "POST", body: JSON.stringify(body) });
  const unseen = async (messages: Record<string, number>) =>
    ((await (await post("messages-unseen", { messages })).json()) as { unseen: string[] }).unseen;
  return { session, persistSessionById, post, unseen };
}

describe("session messages seen route", () => {
  it("calls a message new until a browser reports it seen", async () => {
    const { post, unseen, session, persistSessionById } = makeRoute({});
    const messages = { a: STARTED + 10, b: STARTED + 20 };
    expect(await unseen(messages)).toEqual(["a", "b"]);
    expect((await post("messages-seen", { messages: { a: messages.a } })).status).toBe(200);
    expect(await unseen(messages)).toEqual(["b"]);
    expect(persistSessionById).toHaveBeenCalledWith("leader-abc");
    // Kept off the session state browsers get: it can hold thousands of IDs.
    expect(projectBrowserSessionState(session.state)).toEqual({});
  });

  it("counts everything from before the server first kept this as seen", async () => {
    // A leader's whole history would otherwise turn new at once.
    const { unseen, session } = makeRoute({});
    expect(await unseen({ old: STARTED - 1, fresh: STARTED + 1 })).toEqual(["fresh"]);
    // The start is kept, so a message still unseen after a later restart stays new.
    vi.setSystemTime(STARTED + 1_000);
    const restarted = makeRoute({ seenMessages: session.state.seenMessages });
    expect(await restarted.unseen({ old: STARTED - 1, fresh: STARTED + 1 })).toEqual(["fresh"]);
  });

  it("keeps the newest seen messages, and calls nothing older than those it forgot new", async () => {
    const timestamps = Object.fromEntries(
      Array.from({ length: MAX_SEEN_MESSAGES }, (_, index) => [`m${index}`, STARTED + index + 1]),
    );
    const { post, unseen, session } = makeRoute({ seenMessages: { since: STARTED, timestamps } });
    await post("messages-seen", { messages: { latest: STARTED + 9_000 } });
    expect(Object.keys(session.state.seenMessages!.timestamps)).toHaveLength(MAX_SEEN_MESSAGES);
    expect(await unseen({ m0: STARTED + 1, m1: STARTED + 2, latest: STARTED + 9_000 })).toEqual([]);
    expect(await unseen({ other: STARTED + 5_000 })).toEqual(["other"]);
  });

  it("answers only for a leader, and only for messages with timestamps", async () => {
    expect((await makeRoute({ isOrchestrator: false }).post("messages-unseen", { messages: {} })).status).toBe(404);
    const { post } = makeRoute({});
    expect((await post("messages-seen", { messages: {} }, "99")).status).toBe(404);
    expect((await post("messages-unseen", { messages: ["a"] })).status).toBe(400);
    expect((await post("messages-seen", { messages: { a: "soon" } })).status).toBe(400);
  });
});
