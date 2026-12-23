import { asksAnAgent } from "../../shared/session-audience.js";
import type { Context, Hono } from "hono";
import { refreshPutOffItems } from "../bridge/session-notification-controller.js";
import {
  bringAttentionItemToTop,
  markAttentionItemsSeen,
  putOffAttentionItem,
  RELABEL_AFTER_NOT_NOW,
  undoPutOff,
} from "../bridge/attention-triage.js";
import { putOffForUser } from "../attention-later.js";
import { parseDuration, parseWallClock } from "../timer-parse.js";
import { buildAttentionList, type AttentionListSession } from "../attention-list.js";
import type { RouteContext } from "./context.js";
import { getTopicService } from "./topics.js";
import { getAssistantService } from "./assistant.js";
import * as sessionNames from "../session-names.js";
import { getSettings } from "../settings-manager.js";

/** `--stale`: places waiting at least this long. */
const STALE_MS = 24 * 3_600_000;
/** How far away a timed Later may be, as for the user's own Remind me later. */
const MAX_LATER_MS = 30 * 24 * 3_600_000;
const ORDER_OFF = "The assistant order is off (Settings > Notifications > Assistant Order).";

/** When a timed Later `inMs` from now ends, or why it can't. */
function laterUntil(inMs: unknown): { at: number } | { error: string } {
  if (typeof inMs !== "number" || !Number.isFinite(inMs) || inMs < 60_000) {
    return { error: "Later must last at least a minute" };
  }
  if (inMs > MAX_LATER_MS) return { error: "Later can last at most 30 days" };
  return { at: Date.now() + inMs };
}

/** A timed Later from `in` (a duration: 2h, 1d) or `at` (a time, on a day or not, in the server's time zone). */
function laterUntilFrom(body: Record<string, unknown>): { at: number } | { error: string } {
  if (body.in !== undefined && body.at !== undefined) return { error: "Give in or at, not both" };
  const spec = body.in ?? body.at;
  if (typeof spec !== "string")
    return { error: "in takes a duration (2h, 1d) and at a time (9am, sat 10am, 2026-12-26 10am)" };
  try {
    return laterUntil(body.in !== undefined ? parseDuration(spec) : parseWallClock(spec) - Date.now());
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The Needs attention list's assistant order (`shared/attention-order.ts`) beyond the assistants'
 * labels: what the user does in a browser (Not now and its Undo, Bring back, looking at an ask and
 * leaving it), what a leader does for them (`takode attention later`), and the list in that order for
 * agents (`takode attention list`). How the user moves through the list goes to the UI log
 * (`shared/ui-log.ts`).
 */
export function registerAttentionRoutes(api: Hono, ctx: RouteContext) {
  const { wsBridge, resolveId } = ctx;
  const sessionLabel = (sessionId: string) => {
    const num = ctx.launcher.getSessionNum(sessionId);
    const name = sessionNames.getName(sessionId) ?? ctx.launcher.getSession(sessionId)?.name ?? "";
    return [num == null ? "" : `#${num}`, name].filter(Boolean).join(" ") || "A leader";
  };

  /** Saves a leader's triage, first updating the items its Later quiets. */
  const triageDeps = (session: { id: string }) => ({
    persistSession: () => {
      refreshPutOffItems(session, {
        broadcastToBrowsers: (_s, message) => wsBridge.broadcastToSession(session.id, message),
      });
      wsBridge.persistSessionById(session.id);
    },
  });

  /** The leader session and the body of a request on its items, or the response refusing it. */
  const leaderRequest = async (c: Context) => {
    const id = resolveId(c.req.param("id") ?? "");
    const session = id ? wsBridge.getSession(id) : undefined;
    if (!session?.state.isOrchestrator) return { refused: c.json({ error: "Leader session not found" }, 404) };
    if (getSettings().assistantOrderEnabled !== true) return { refused: c.json({ error: ORDER_OFF }, 409) };
    const body = await c.req.json().catch(() => ({}));
    return { session, body, deps: triageDeps(session) };
  };

  /** Not now on `ref`: to Later until something new arrives there, or until `until`. */
  const putOff = (
    c: Context,
    session: { id: string },
    ref: string,
    deps: Parameters<typeof putOffAttentionItem>[2],
    until?: number,
  ) => {
    const triage = putOffAttentionItem(session, ref, deps, Date.now(), until !== undefined ? { until } : {});
    if (!triage) return c.json({ error: "Nothing waits there" }, 404);
    relabelIfPutOffAgain(session.id, triage);
    return c.json({ ok: true, notNowCount: triage.notNowCount ?? 1 });
  };
  // Put off again and again: the assistant hears it, since its label may be wrong.
  const relabelIfPutOffAgain = (leaderId: string, triage: { notNowCount?: number }) => {
    if ((triage.notNowCount ?? 0) >= RELABEL_AFTER_NOT_NOW) getAssistantService()?.labelNow(leaderId);
  };

  /**
   * Not now: `{ ref, until? }`, a question's notification ID or a thread of this leader, to Later until
   * something new arrives there, or until `until` (ms); `{ ref, undo: true }` takes it back.
   */
  api.post("/sessions/:id/attention/not-now", async (c) => {
    const request = await leaderRequest(c);
    if (request.refused) return request.refused;
    const { session, body, deps } = request;
    if (typeof body.ref !== "string") return c.json({ error: "ref must name a question or a thread" }, 400);
    if (body.undo === true) {
      return undoPutOff(session, body.ref, deps) ? c.json({ ok: true }) : c.json({ error: "Nothing waits there" }, 404);
    }
    if (body.until === undefined) return putOff(c, session, body.ref, deps);
    const until = laterUntil(body.until - Date.now());
    return "error" in until ? c.json({ error: until.error }, 400) : putOff(c, session, body.ref, deps, until.at);
  });

  /**
   * A leader puts something off for the user who asked it to (`takode attention later`): `{ ref, why,
   * leader?, in?, at? }`. Only leaders, only on the user's word (`why` quotes it). A thread goes whole
   * (its questions, results and Your turn) to Later, until something new arrives there, or with `in`
   * (a duration) or `at` (a time, on a day or not, read in the server's time zone) until then, when it goes back
   * to its place and the phone is told. Nothing is read or answered. The triage keeps who did it and
   * why, and another leader's item tells that leader. `leader` defaults to the calling leader.
   */
  api.post("/attention/later", async (c) => {
    const auth = ctx.authenticateTakodeCaller(c, { requireOrchestrator: true });
    if ("response" in auth) return auth.response;
    if (getSettings().assistantOrderEnabled !== true) return c.json({ error: ORDER_OFF }, 409);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const { ref, leader, why } = body;
    if (typeof ref !== "string" || !ref.trim()) return c.json({ error: "ref must name a question or a thread" }, 400);
    if (typeof why !== "string" || !why.trim()) {
      return c.json({ error: "Say why (--why): the user's words asking to put it off" }, 400);
    }
    const id = typeof leader === "string" ? resolveId(leader) : auth.callerId;
    const session = id ? wsBridge.getSession(id) : undefined;
    if (!session?.state.isOrchestrator) return c.json({ error: `No leader session "${leader}"` }, 404);
    let until: number | undefined;
    if (body.in !== undefined || body.at !== undefined) {
      const parsed = laterUntilFrom(body);
      if ("error" in parsed) return c.json({ error: parsed.error }, 400);
      until = parsed.at;
    }
    const deps = triageDeps(session);
    const by = { sessionId: auth.callerId, why: why.trim() };
    // Takode lists a leader's questions by number alone in its reminders.
    const place = ref.trim().replace(/^(?=\d+$)/, "n-");
    const triage = putOffForUser(session, place, { ...(until !== undefined ? { until } : {}), by }, deps);
    if (!triage) {
      const other = typeof leader === "string" ? "" : " For another leader's, add --leader <session>.";
      return c.json({ error: `Nothing of ${sessionLabel(session.id)} waits at ${place}.${other}` }, 404);
    }
    relabelIfPutOffAgain(session.id, triage);
    if (auth.callerId !== session.id) {
      getAssistantService()?.notePutOffForUser(session.id, {
        thread: place,
        by: sessionLabel(auth.callerId),
        why: by.why,
        ...(until !== undefined ? { until } : {}),
      });
    }
    // Times in the server's time zone, the user's, as the leader will tell them.
    const timeText = (at: number) =>
      new Date(at).toLocaleString("en-US", {
        weekday: "short",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
    // The chosen time keeps it out of Urgent even past its deadline, so the leader says so.
    const deadline = triage.label?.by;
    const pastDeadline = until !== undefined && deadline !== undefined && until > deadline;
    return c.json({
      ok: true,
      notNowCount: triage.notNowCount ?? 1,
      ...(until !== undefined ? { until, untilText: timeText(until) } : {}),
      ...(pastDeadline ? { deadline, deadlineText: timeText(deadline) } : {}),
    });
  });

  /** Bring back: `{ ref }` goes out of Later, back to its place. */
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
   * when the look began. Their rows show Later from then on; the look never moves them.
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
   * `?stale=1` for places waiting a day or more, `?stalled=1` for those stalled on the user (oldest first).
   */
  api.get("/attention", (c) => {
    const stalledOnly = c.req.query("stalled") === "1";
    // Stalled items are nudged whatever the order setting; only the ordered list needs it.
    if (!stalledOnly && getSettings().assistantOrderEnabled !== true) return c.json({ error: ORDER_OFF }, 409);
    const leader = c.req.query("leader");
    const leaderId = leader ? resolveId(leader) : null;
    if (leader && !leaderId) return c.json({ error: `No session "${leader}"` }, 404);
    const now = Date.now();
    if (stalledOnly) {
      // What waits on the user through hours of their online time, or put off twice (`attention-nudges.ts`).
      const nudges = ctx.options?.userAttention?.attentionNudges;
      if (!nudges) return c.json({ error: "Stalled items are not tracked on this server" }, 409);
      const stalled = nudges.stalledEntries(now).filter(({ entry }) => !leaderId || entry.sessionId === leaderId);
      return c.json({ entries: stalled.map(({ entry, onlineMs }) => ({ ...entry, onlineWaitedMs: onlineMs })) });
    }
    const entries = buildAttentionList(attentionListSessions(ctx, leaderId), now).filter(
      (entry) => c.req.query("stale") !== "1" || now - entry.since >= STALE_MS,
    );
    return c.json({ entries });
  });
}

/** Every live, visible session as the Needs attention list reads it; `leaderId` keeps one leader's. */
export function attentionListSessions(
  ctx: Pick<RouteContext, "launcher" | "wsBridge">,
  leaderId?: string | null,
): AttentionListSession[] {
  return ctx.launcher
    .listSessions()
    .filter((info) => !info.archived && !info.hidden && (!leaderId || info.sessionId === leaderId))
    .flatMap((info) => {
      const session = ctx.wsBridge.getSession(info.sessionId);
      if (!session) return [];
      return [
        {
          sessionId: info.sessionId,
          sessionNum: info.sessionNum ?? null,
          name: sessionNames.getName(info.sessionId) ?? info.name ?? "",
          isLeader: session.state.isOrchestrator === true || info.isOrchestrator === true,
          herded: asksAnAgent(info),
          session,
          titleOf: (threadKey: string) =>
            session.board?.get(threadKey)?.title ??
            session.completedBoard?.get(threadKey)?.title ??
            getTopicService()?.store?.thread(threadKey)?.name ??
            "",
        },
      ];
    });
}
