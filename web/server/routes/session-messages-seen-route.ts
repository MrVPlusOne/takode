import type { Hono } from "hono";
import type { CliLauncher } from "../cli-launcher.js";
import type { SeenMessages } from "../session-types.js";
import type { WsBridge } from "../ws-bridge.js";

/** Seen messages kept per session; beyond this the oldest are forgotten, and nothing that old is new. */
export const MAX_SEEN_MESSAGES = 2_000;

export interface SessionMessagesSeenRouteDeps {
  launcher: Pick<CliLauncher, "getSession">;
  wsBridge: Pick<WsBridge, "getSession" | "persistSessionById">;
  resolveId: (idOrNum: string) => string | null;
}

/**
 * Which of a leader's messages the user has had on screen, on any device, so the feed can mark each
 * one that is new to them, commentary and a question's explanation included. It is separate from what
 * counts as unread: it never changes a count, a dot or a list.
 *
 * A browser asks about the messages its feed shows (`messages-unseen`) and reports each one whose
 * beginning came on screen (`messages-seen`). Both name messages with their timestamps, so the
 * server never searches the history. Messages from before the server first kept this for the session
 * count as seen, or a leader's whole history would be new.
 */
export function registerSessionMessagesSeenRoute(api: Hono, deps: SessionMessagesSeenRouteDeps): void {
  const { launcher, wsBridge, resolveId } = deps;
  const startedAt = Date.now();

  const leaderSession = (idOrNum: string) => {
    const sessionId = resolveId(idOrNum);
    if (!sessionId || launcher.getSession(sessionId)?.isOrchestrator !== true) return null;
    return wsBridge.getSession(sessionId);
  };

  api.post("/sessions/:id/messages-unseen", async (c) => {
    const session = leaderSession(c.req.param("id"));
    if (!session) return c.json({ error: "Leader session not found" }, 404);
    const messages = parseMessages(await c.req.json().catch(() => null));
    if (!messages) return c.json({ error: "messages must map message IDs to timestamps" }, 400);
    if (!session.state.seenMessages) {
      session.state.seenMessages = { since: startedAt, timestamps: {} };
      wsBridge.persistSessionById(session.id);
    }
    const { since, timestamps } = session.state.seenMessages;
    const unseen = messages.filter(([id, timestamp]) => timestamp > since && !Object.hasOwn(timestamps, id));
    return c.json({ unseen: unseen.map(([id]) => id) });
  });

  api.post("/sessions/:id/messages-seen", async (c) => {
    const session = leaderSession(c.req.param("id"));
    if (!session) return c.json({ error: "Leader session not found" }, 404);
    const messages = parseMessages(await c.req.json().catch(() => null));
    if (!messages) return c.json({ error: "messages must map message IDs to timestamps" }, 400);
    session.state.seenMessages = withSeen(session.state.seenMessages ?? { since: startedAt, timestamps: {} }, messages);
    wsBridge.persistSessionById(session.id);
    return c.json({ ok: true });
  });
}

function withSeen(seen: SeenMessages, messages: Array<[string, number]>): SeenMessages {
  const timestamps = { ...seen.timestamps, ...Object.fromEntries(messages.filter(([, at]) => at > seen.since)) };
  const entries = Object.entries(timestamps);
  if (entries.length <= MAX_SEEN_MESSAGES) return { since: seen.since, timestamps };
  entries.sort((a, b) => b[1] - a[1]);
  return { since: entries[MAX_SEEN_MESSAGES]![1], timestamps: Object.fromEntries(entries.slice(0, MAX_SEEN_MESSAGES)) };
}

function parseMessages(body: unknown): Array<[string, number]> | null {
  const messages = (body as { messages?: unknown } | null)?.messages;
  if (!messages || typeof messages !== "object" || Array.isArray(messages)) return null;
  const entries = Object.entries(messages);
  return entries.every(([, timestamp]) => Number.isFinite(timestamp)) ? (entries as Array<[string, number]>) : null;
}
