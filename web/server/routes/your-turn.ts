import type { Context, Hono } from "hono";
import { threadStatusMessageIdHash } from "../../shared/thread-status-marker.js";
import { threadAddress } from "../../shared/topic-thread-key.js";
import type { YourTurnClearedEntry, YourTurnListEntry } from "../../shared/your-turn.js";
import {
  clearYourTurnByAgent,
  endYourTurn,
  hasEndedYourTurn,
  hasOpenYourTurn,
  noteYourTurnLooksDone,
  openYourTurnMarks,
  restoreYourTurn,
  snoozeYourTurn,
  YourTurnError,
  yourTurnKey,
  type LeaderYourTurn,
} from "../bridge/your-turn.js";
import type { RouteContext } from "./context.js";
import { getTopicService } from "./topics.js";
import { getAssistantService } from "./assistant.js";
import * as sessionNames from "../session-names.js";

const MAX_SNOOZE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The user's side of "Your turn" marks (`shared/your-turn.ts`): Dismiss and Remind me later from a
 * browser; agents clearing a mark (on the user's word or clear evidence), noting that one looks done,
 * or restoring one; and the list of open marks across leaders (`takode your-turn`, read by the daily
 * briefing). The assistant sets and clears marks through
 * `/scribe/your-turn` in the topic routes.
 */
export function registerYourTurnRoutes(api: Hono, ctx: RouteContext) {
  const { wsBridge, resolveId } = ctx;
  const deps = { persistSession: (session: { id: string }) => wsBridge.persistSessionById(session.id) };
  const leaderSession = (raw: string) => {
    const id = resolveId(raw);
    const session = id ? wsBridge.getSession(id) : undefined;
    return session?.state.isOrchestrator ? session : null;
  };
  const leaders = () =>
    ctx.launcher
      .listSessions()
      .filter((info) => !info.archived && info.isOrchestrator)
      .flatMap((info) => {
        const session = wsBridge.getSession(info.sessionId);
        return session ? [{ info, session }] : [];
      });
  const sessionLabel = (sessionId: string) => {
    const num = ctx.launcher.getSessionNum(sessionId);
    const name = sessionNames.getName(sessionId) ?? ctx.launcher.getSession(sessionId)?.name ?? "";
    return [num == null ? "" : `#${num}`, name].filter(Boolean).join(" ") || "An agent";
  };

  /**
   * The result an open mark is about, from the fingerprint the tab projection carries when the ID is
   * too long for it (`projectedYourTurnMark`); 404 once the mark ended or moved to another result.
   */
  api.get("/sessions/:id/your-turn/target", (c) => {
    const session = leaderSession(c.req.param("id"));
    if (!session) return c.json({ error: "Leader session not found" }, 404);
    const key = yourTurnKey(c.req.query("threadKey") ?? "");
    const messageId = key ? openYourTurnMarks(session)[key]?.messageId : undefined;
    if (!messageId || threadStatusMessageIdHash(messageId) !== c.req.query("messageIdHash")) {
      return c.json({ error: "That result is no longer marked as your turn" }, 404);
    }
    return c.json({ messageId });
  });

  /** Dismiss: the user is done with it, or decided not to take the step. */
  api.post("/sessions/:id/your-turn/done", async (c) => {
    const session = leaderSession(c.req.param("id"));
    if (!session) return c.json({ error: "Leader session not found" }, 404);
    const body = await c.req.json().catch(() => ({}));
    if (typeof body.threadKey !== "string" || !yourTurnKey(body.threadKey)) {
      return c.json({ error: "threadKey must be main, a quest ID or a thread" }, 400);
    }
    return c.json({ ok: true, ended: endYourTurn(session, body.threadKey, "done", deps) });
  });

  /** Remind me later: hidden for `durationMs`, then it shows again by itself, without an alert. */
  api.post("/sessions/:id/your-turn/snooze", async (c) => {
    const session = leaderSession(c.req.param("id"));
    if (!session) return c.json({ error: "Leader session not found" }, 404);
    const body = await c.req.json().catch(() => ({}));
    const { threadKey, durationMs } = body as Record<string, unknown>;
    if (typeof threadKey !== "string" || !yourTurnKey(threadKey)) {
      return c.json({ error: "threadKey must be main, a quest ID or a thread" }, 400);
    }
    if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 60_000) {
      return c.json({ error: "durationMs must be at least one minute" }, 400);
    }
    if (durationMs > MAX_SNOOZE_MS) return c.json({ error: "It can come back at most 30 days later" }, 400);
    const snoozed = snoozeYourTurn(session, threadKey, Date.now() + durationMs, deps);
    return snoozed ? c.json({ ok: true }) : c.json({ error: "That thread is not marked as your turn" }, 404);
  });

  /**
   * The leader whose mark on `thread` an agent acts on, on any leader's thread: the one whose mark
   * `has` picks (`leader` only settles two leaders' `main`). A Response when the thread is unknown
   * or two leaders match; null when none does.
   */
  const markOwner = (c: Context, body: Record<string, unknown>, has: (session: any, key: string) => boolean) => {
    const { thread, leader } = body;
    const key = typeof thread === "string" ? yourTurnKey(thread) : null;
    if (!key) return { response: c.json({ error: "Name the thread: main, a quest ID or a thread (t-N)" }, 400) };
    let owners = leaders().map(({ session }) => session);
    if (typeof leader === "string") {
      const named = leaderSession(leader);
      if (!named) return { response: c.json({ error: `No leader session "${leader}"` }, 404) };
      owners = [named];
    }
    owners = owners.filter((session) => has(session, key));
    const address = threadAddress(key);
    if (owners.length > 1) {
      const names = owners.map((session) => sessionLabel(session.id)).join(", ");
      return {
        response: c.json(
          { error: `More than one leader has ${address} marked (${names}): name one with --leader` },
          409,
        ),
      };
    }
    return { key, address, owner: owners[0] ?? null };
  };
  const whyOf = (body: Record<string, unknown>) => (typeof body.why === "string" ? body.why : "");
  const missingWhy = (c: Context) =>
    c.json({ error: "Say why (--why): the user's words, or the evidence and where you saw it" }, 400);

  /**
   * An agent clears a thread's mark (`takode your-turn clear`): `{ thread, why, leader? }`, on any
   * leader's thread, because the user told it the thread is done or needs no more reading, or it saw
   * clear evidence outside Takode that the step was taken. The mark keeps who cleared it and why, and
   * its leader hears of it.
   */
  api.post("/your-turn/clear", async (c) => {
    const auth = ctx.authenticateTakodeCaller(c);
    if ("response" in auth) return auth.response;
    const body = await c.req.json().catch(() => ({}));
    if (!whyOf(body).trim()) return missingWhy(c);
    const found = markOwner(c, body, hasOpenYourTurn);
    if ("response" in found) return found.response;
    const { key, address, owner } = found;
    if (!owner) return c.json({ ok: true, cleared: false, thread: address });
    let mark: LeaderYourTurn | null;
    try {
      mark = clearYourTurnByAgent(owner, key, { sessionId: auth.callerId, why: whyOf(body) }, deps);
    } catch (error) {
      if (error instanceof YourTurnError) return c.json({ error: error.message }, 400);
      throw error;
    }
    // The leader hears of another agent's clear; the assistant's clears are routine and cost it nothing.
    const assistant = getAssistantService();
    if (mark && auth.callerId !== owner.id && !assistant?.isAssistant(auth.callerId)) {
      assistant?.noteYourTurnCleared(owner.id, {
        thread: address,
        title: threadTitle(owner, key),
        note: mark.note,
        by: sessionLabel(auth.callerId),
        why: mark.clearedBy!.why,
      });
    }
    return c.json({ ok: true, cleared: !!mark, thread: address, leader: sessionLabel(owner.id) });
  });

  /**
   * An agent saw evidence that suggests the user may already have taken the step
   * (`takode your-turn looks-done`): `{ thread, why, leader? }`. It shows on the open mark beside Dismiss.
   */
  api.post("/your-turn/looks-done", async (c) => {
    const auth = ctx.authenticateTakodeCaller(c);
    if ("response" in auth) return auth.response;
    const body = await c.req.json().catch(() => ({}));
    if (!whyOf(body).trim()) return missingWhy(c);
    const found = markOwner(c, body, hasOpenYourTurn);
    if ("response" in found) return found.response;
    const { key, address, owner } = found;
    if (!owner) return c.json({ ok: true, noted: false, thread: address });
    try {
      noteYourTurnLooksDone(owner, key, { sessionId: auth.callerId, why: whyOf(body) }, deps);
    } catch (error) {
      if (error instanceof YourTurnError) return c.json({ error: error.message }, 400);
      throw error;
    }
    return c.json({ ok: true, noted: true, thread: address, leader: sessionLabel(owner.id) });
  });

  /** Undo (`takode your-turn restore`): `{ thread, leader? }` reopens the thread's ended mark. */
  api.post("/your-turn/restore", async (c) => {
    const auth = ctx.authenticateTakodeCaller(c);
    if ("response" in auth) return auth.response;
    const body = await c.req.json().catch(() => ({}));
    const found = markOwner(c, body, hasEndedYourTurn);
    if ("response" in found) return found.response;
    const { key, address, owner } = found;
    const mark = owner ? restoreYourTurn(owner, key, deps) : null;
    return c.json({ ok: true, restored: !!mark, thread: address, ...(mark ? { note: mark.note } : {}) });
  });

  /**
   * Marks agents cleared since `since` (ms), oldest first, with who cleared each and why: the daily
   * briefing reports them so the user can have one restored (`takode your-turn cleared`).
   */
  api.get("/your-turn/cleared", (c) => {
    const since = Number(c.req.query("since") ?? 0);
    const entries: YourTurnClearedEntry[] = [];
    for (const { info, session } of leaders()) {
      const marks: Record<string, LeaderYourTurn> = session.state.leaderYourTurn ?? {};
      for (const [key, mark] of Object.entries(marks)) {
        if (mark.endedBy !== "agent" || !mark.clearedBy || !mark.endedAt || mark.endedAt < since) continue;
        entries.push({
          leaderNum: info.sessionNum ?? null,
          leaderName: sessionNames.getName(info.sessionId) ?? info.name ?? "",
          thread: threadAddress(key),
          title: threadTitle(session, key),
          note: mark.note,
          clearedAt: mark.endedAt,
          clearedBy: sessionLabel(mark.clearedBy.sessionId),
          why: mark.clearedBy.why,
        });
      }
    }
    entries.sort((a, b) => a.clearedAt - b.clearedAt);
    return c.json({ entries });
  });

  /** Every open mark across leaders, oldest first. */
  api.get("/your-turn", (c) => {
    const entries: YourTurnListEntry[] = [];
    for (const { info, session } of leaders()) {
      for (const [key, mark] of Object.entries(openYourTurnMarks(session))) {
        const index = mark.messageId ? historyIndexOf(session.messageHistory, mark.messageId) : -1;
        entries.push({
          leaderSessionId: info.sessionId,
          leaderNum: info.sessionNum ?? null,
          leaderName: sessionNames.getName(info.sessionId) ?? info.name ?? "",
          thread: threadAddress(key),
          title: threadTitle(session, key),
          note: mark.note,
          setAt: mark.setAt,
          ...(mark.snoozedUntil ? { snoozedUntil: mark.snoozedUntil } : {}),
          ...(mark.looksDone ? { looksDone: mark.looksDone } : {}),
          ...(index >= 0 ? { messageIndex: index } : {}),
        });
      }
    }
    entries.sort((a, b) => a.setAt - b.setAt);
    return c.json({ entries });
  });
}

/** The quest's title or the thread's name, when known. */
function threadTitle(session: any, key: string): string {
  const row = session.board?.get(key) ?? session.completedBoard?.get(key);
  return row?.title ?? getTopicService()?.store?.thread(key)?.name ?? "";
}

function historyIndexOf(history: ReadonlyArray<unknown>, messageId: string): number {
  for (let index = history.length - 1; index >= 0; index--) {
    const entry = history[index] as { id?: unknown; message?: { id?: unknown } };
    if (entry.id === messageId || entry.message?.id === messageId) return index;
  }
  return -1;
}
