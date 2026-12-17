import type { Hono } from "hono";
import { threadStatusMessageIdHash } from "../../shared/thread-status-marker.js";
import { threadAddress } from "../../shared/topic-thread-key.js";
import type { YourMoveListEntry } from "../../shared/your-move.js";
import { endYourMove, openYourMoveMarks, snoozeYourMove, yourMoveKey } from "../bridge/your-move.js";
import type { RouteContext } from "./context.js";
import { getTopicService } from "./topics.js";
import * as sessionNames from "../session-names.js";

const MAX_SNOOZE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The user's side of "Your move" marks (`shared/your-move.ts`): Done and Remind me later from a
 * browser, and the list of open marks across leaders (`takode your-move`, read by the daily
 * briefing). The Scribe sets and clears marks through `/scribe/your-move` in the topic routes.
 */
export function registerYourMoveRoutes(api: Hono, ctx: RouteContext) {
  const { wsBridge, resolveId } = ctx;
  const deps = { persistSession: (session: { id: string }) => wsBridge.persistSessionById(session.id) };
  const leaderSession = (raw: string) => {
    const id = resolveId(raw);
    const session = id ? wsBridge.getSession(id) : undefined;
    return session?.state.isOrchestrator ? session : null;
  };

  /**
   * The result an open mark is about, from the fingerprint the tab projection carries when the ID is
   * too long for it (`projectedYourMoveMark`); 404 once the mark ended or moved to another result.
   */
  api.get("/sessions/:id/your-move/target", (c) => {
    const session = leaderSession(c.req.param("id"));
    if (!session) return c.json({ error: "Leader session not found" }, 404);
    const key = yourMoveKey(c.req.query("threadKey") ?? "");
    const messageId = key ? openYourMoveMarks(session)[key]?.messageId : undefined;
    if (!messageId || threadStatusMessageIdHash(messageId) !== c.req.query("messageIdHash")) {
      return c.json({ error: "That result is no longer marked as your move" }, 404);
    }
    return c.json({ messageId });
  });

  /** Done: the user read it and has nothing more to do there. */
  api.post("/sessions/:id/your-move/done", async (c) => {
    const session = leaderSession(c.req.param("id"));
    if (!session) return c.json({ error: "Leader session not found" }, 404);
    const body = await c.req.json().catch(() => ({}));
    if (typeof body.threadKey !== "string" || !yourMoveKey(body.threadKey)) {
      return c.json({ error: "threadKey must be main, a quest ID or a thread" }, 400);
    }
    return c.json({ ok: true, ended: endYourMove(session, body.threadKey, "done", deps) });
  });

  /** Remind me later: hidden for `durationMs`, then it shows again by itself, without an alert. */
  api.post("/sessions/:id/your-move/snooze", async (c) => {
    const session = leaderSession(c.req.param("id"));
    if (!session) return c.json({ error: "Leader session not found" }, 404);
    const body = await c.req.json().catch(() => ({}));
    const { threadKey, durationMs } = body as Record<string, unknown>;
    if (typeof threadKey !== "string" || !yourMoveKey(threadKey)) {
      return c.json({ error: "threadKey must be main, a quest ID or a thread" }, 400);
    }
    if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 60_000) {
      return c.json({ error: "durationMs must be at least one minute" }, 400);
    }
    if (durationMs > MAX_SNOOZE_MS) return c.json({ error: "It can come back at most 30 days later" }, 400);
    const snoozed = snoozeYourMove(session, threadKey, Date.now() + durationMs, deps);
    return snoozed ? c.json({ ok: true }) : c.json({ error: "That thread is not marked as your move" }, 404);
  });

  /** Every open mark across leaders, oldest first. */
  api.get("/your-move", (c) => {
    const entries: YourMoveListEntry[] = [];
    const store = getTopicService()?.store;
    for (const info of ctx.launcher.listSessions()) {
      if (info.archived || !info.isOrchestrator) continue;
      const session = wsBridge.getSession(info.sessionId);
      if (!session) continue;
      for (const [key, mark] of Object.entries(openYourMoveMarks(session))) {
        const row = session.board?.get(key) ?? session.completedBoard?.get(key);
        const index = mark.messageId ? historyIndexOf(session.messageHistory, mark.messageId) : -1;
        entries.push({
          leaderSessionId: info.sessionId,
          leaderNum: info.sessionNum ?? null,
          leaderName: sessionNames.getName(info.sessionId) ?? info.name ?? "",
          thread: threadAddress(key),
          title: row?.title ?? store?.thread(key)?.name ?? "",
          note: mark.note,
          setAt: mark.setAt,
          ...(mark.snoozedUntil ? { snoozedUntil: mark.snoozedUntil } : {}),
          ...(index >= 0 ? { messageIndex: index } : {}),
        });
      }
    }
    entries.sort((a, b) => a.setAt - b.setAt);
    return c.json({ entries });
  });
}

function historyIndexOf(history: ReadonlyArray<unknown>, messageId: string): number {
  for (let index = history.length - 1; index >= 0; index--) {
    const entry = history[index] as { id?: unknown; message?: { id?: unknown } };
    if (entry.id === messageId || entry.message?.id === messageId) return index;
  }
  return -1;
}
