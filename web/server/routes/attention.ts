import type { Context, Hono } from "hono";
import {
  bringAttentionItemToTop,
  markAttentionItemsSeen,
  putOffAttentionItem,
  RELABEL_AFTER_NOT_NOW,
  undoPutOff,
} from "../bridge/attention-triage.js";
import { buildAttentionList, type AttentionListSession } from "../attention-list.js";
import type { RouteContext } from "./context.js";
import { getTopicService } from "./topics.js";
import * as sessionNames from "../session-names.js";
import { getSettings } from "../settings-manager.js";

/** `--stale`: places waiting at least this long. */
const STALE_MS = 24 * 3_600_000;
const ORDER_OFF = "The assistant order is off (Settings > Notifications > Assistant Order).";

/**
 * The Needs attention list's assistant order (`shared/attention-order.ts`) beyond the Scribes'
 * labels: what the user does in a browser (Not now and its Undo, Bring to top, looking at an ask and
 * leaving it), and the list in that order for agents (`takode attention list`). How the user moves
 * through the list goes to the UI log (`shared/ui-log.ts`).
 */
export function registerAttentionRoutes(api: Hono, ctx: RouteContext) {
  const { wsBridge, resolveId } = ctx;

  /** The leader session and the body of a request on its items, or the response refusing it. */
  const leaderRequest = async (c: Context) => {
    const id = resolveId(c.req.param("id") ?? "");
    const session = id ? wsBridge.getSession(id) : undefined;
    if (!session?.state.isOrchestrator) return { refused: c.json({ error: "Leader session not found" }, 404) };
    if (getSettings().assistantOrderEnabled !== true) return { refused: c.json({ error: ORDER_OFF }, 409) };
    const body = await c.req.json().catch(() => ({}));
    const deps = { persistSession: () => wsBridge.persistSessionById(session.id) };
    return { session, body, deps };
  };

  /** Not now: `{ ref }`, a question's notification ID or a thread of this leader; `{ ref, undo: true }` takes it back. */
  api.post("/sessions/:id/attention/not-now", async (c) => {
    const request = await leaderRequest(c);
    if (request.refused) return request.refused;
    const { session, body, deps } = request;
    if (typeof body.ref !== "string") return c.json({ error: "ref must name a question or a thread" }, 400);
    if (body.undo === true) {
      return undoPutOff(session, body.ref, deps) ? c.json({ ok: true }) : c.json({ error: "Nothing waits there" }, 404);
    }
    const triage = putOffAttentionItem(session, body.ref, deps);
    if (!triage) return c.json({ error: "Nothing waits there" }, 404);
    // Put off again and again: the Scribe hears it, since its label may be wrong.
    if ((triage.notNowCount ?? 0) >= RELABEL_AFTER_NOT_NOW) getTopicService()?.labelNow(session.id);
    return c.json({ ok: true, notNowCount: triage.notNowCount ?? 1 });
  });

  /** Bring to top: `{ ref }` goes back to New for one more look, out of Later. */
  api.post("/sessions/:id/attention/bring-to-top", async (c) => {
    const request = await leaderRequest(c);
    if (request.refused) return request.refused;
    const { session, body, deps } = request;
    if (typeof body.ref !== "string") return c.json({ error: "ref must name a question or a thread" }, 400);
    return bringAttentionItemToTop(session, body.ref, deps)
      ? c.json({ ok: true })
      : c.json({ error: "Nothing waits there" }, 404);
  });

  /**
   * The user looked at asks and left them: `{ refs, since }`, sent when they leave the thread, with
   * when the look began. Each drops from New into its effort group.
   */
  api.post("/sessions/:id/attention/seen", async (c) => {
    const request = await leaderRequest(c);
    if (request.refused) return request.refused;
    const { session, body, deps } = request;
    const refs = Array.isArray(body.refs) ? body.refs.filter((ref: unknown) => typeof ref === "string") : [];
    if (!refs.length || typeof body.since !== "number") return c.json({ error: "refs and since are required" }, 400);
    return c.json({ seen: markAttentionItemsSeen(session, refs, body.since, deps) });
  });

  /**
   * Every place waiting on the user, in the assistant order: `?leader=<session>` for one leader's,
   * `?stale=1` for places waiting a day or more.
   */
  api.get("/attention", (c) => {
    if (getSettings().assistantOrderEnabled !== true) return c.json({ error: ORDER_OFF }, 409);
    const leader = c.req.query("leader");
    const leaderId = leader ? resolveId(leader) : null;
    if (leader && !leaderId) return c.json({ error: `No session "${leader}"` }, 404);
    const sessions: AttentionListSession[] = ctx.launcher
      .listSessions()
      .filter((info) => !info.archived && !info.hidden && (!leaderId || info.sessionId === leaderId))
      .flatMap((info) => {
        const session = wsBridge.getSession(info.sessionId);
        if (!session) return [];
        return [
          {
            sessionId: info.sessionId,
            sessionNum: info.sessionNum ?? null,
            name: sessionNames.getName(info.sessionId) ?? info.name ?? "",
            isLeader: session.state.isOrchestrator === true || info.isOrchestrator === true,
            herded: !!info.herdedBy,
            session,
            titleOf: (threadKey: string) =>
              session.board?.get(threadKey)?.title ??
              session.completedBoard?.get(threadKey)?.title ??
              getTopicService()?.store?.thread(threadKey)?.name ??
              "",
          },
        ];
      });
    const now = Date.now();
    const entries = buildAttentionList(sessions, now).filter(
      (entry) => c.req.query("stale") !== "1" || now - entry.since >= STALE_MS,
    );
    return c.json({ entries });
  });
}
