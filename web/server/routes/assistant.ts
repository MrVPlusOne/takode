import { Hono, type Context } from "hono";
import { setYourTurn, unsettledResult, yourTurnKey, YourTurnError } from "../bridge/your-turn.js";
import { labelArrivedAt, labelAttentionItems } from "../bridge/attention-triage.js";
import { recordLabelLatency } from "../assistant-label-latency.js";
import {
  ATTENTION_EFFORTS,
  ATTENTION_STEP_MAX_LENGTH,
  ATTENTION_WAITS,
  isAttentionTriageLine as isTriageLine,
} from "../../shared/attention-triage.js";
import { joinThread, unjoinThread } from "../thread-join.js";
import { normalizeTopicKey, threadAddress } from "../../shared/topic-thread-key.js";
import { assistantBrief } from "../assistant-brief.js";
import type { AssistantService } from "../assistant-service.js";
import { getSettings } from "../settings-manager.js";
import { TopicStoreError } from "../topic-store.js";
import { getTopicService } from "./topics.js";
import type { RouteContext } from "./context.js";

let activeService: AssistantService | null = null;

/** The server's assistant service, once started; null in tests and before startup. */
export function getAssistantService(): AssistantService | null {
  return activeService;
}

export function setAssistantService(service: AssistantService | null): void {
  activeService = service;
}

/**
 * Why a session can't be archived or deleted when it is the assistant; undefined for any other. There
 * is always one, so nothing but the assistant service retires it.
 */
export function assistantKeptReason(sessionId: string): string | undefined {
  if (!activeService || activeService.activity().sessionId !== sessionId) return undefined;
  return "Takode always keeps one assistant, so it can't be archived or deleted. Pause its updates, or start it fresh with a new conversation, from its menu in the sessions panel.";
}

class AssistantRouteError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 503 = 400,
  ) {
    super(message);
  }
}

/** A line of news is one plain line, at most this long. */
const LINE_MAX = 140;

/**
 * The assistant's API (`takode assistant`): the assistant writes the Threads list's rows (names,
 * lines, labels, Your turn marks), joins threads and reminds leaders; leaders and the user read its
 * status, set its instructions and pause it. Every write about a leader's items names the leader
 * (`leader`), since refs such as `n-12` or `main` belong to one leader.
 */
export function createAssistantRoutes(ctx: RouteContext, service: () => AssistantService | null = getAssistantService) {
  const api = new Hono();

  const caller = (c: Context): string | null => {
    const auth = ctx.authenticateCompanionCallerOptional(c);
    return auth && "callerId" in auth ? auth.callerId : null;
  };
  const run = async <T>(c: Context, body: (svc: AssistantService) => Promise<T> | T) => {
    const svc = service();
    if (!svc) return c.json({ error: "The assistant is not available on this server." }, 503);
    try {
      const result = await body(svc);
      await svc.store.flush();
      return c.json(result as object);
    } catch (error) {
      if (error instanceof AssistantRouteError || error instanceof TopicStoreError) {
        return c.json({ error: error.message }, error.status);
      }
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
    }
  };
  /** The leader a write is about: `leader` in the body or query, by number or ID. */
  const leaderOf = async (c: Context, body: Record<string, unknown>) => {
    const named = typeof body.leader === "string" || typeof body.leader === "number" ? String(body.leader) : "";
    const raw = named || c.req.query("leader") || "";
    const leaderId = raw ? ctx.resolveId(raw.replace(/^#/, "")) : null;
    const leader = leaderId ? ctx.wsBridge.getSession(leaderId) : undefined;
    if (!leader || !ctx.launcher.getSession(leader.id)?.isOrchestrator) {
      throw new AssistantRouteError(raw ? `No leader "${raw}".` : "Name the leader (--leader <N>).", 404);
    }
    return leader;
  };
  const instructionsChanged = (svc: AssistantService) => {
    svc.instructionsChanged().catch((error) => console.warn("[assistant] Passing on new instructions failed:", error));
  };
  const threads = () => {
    const topics = getTopicService();
    if (!topics?.store.loaded) throw new AssistantRouteError("Threads are not available yet.", 503);
    return topics.store;
  };

  api.get("/assistant/brief", (c) => c.json({ brief: assistantBrief(getSettings().assistantOrderEnabled === true) }));

  /** What the assistant is doing, the user's instructions for it and whether it is paused. */
  api.get("/assistant/status", (c) =>
    run(c, (svc) => ({
      activity: svc.activity(),
      paused: svc.isPaused(),
      status: svc.status(),
      instructions: svc.store.instructions()?.text ?? "",
      leaderInstructions: svc.store.allLeaderInstructions().map(({ leaderId, text }) => ({
        leaderNum: ctx.launcher.getSessionNum?.(leaderId) ?? null,
        text,
      })),
    })),
  );

  /**
   * The user's lasting instructions for the assistant, or with `leader` for that leader's items only
   * (replaces them; "" clears them).
   */
  api.post("/assistant/instructions", (c) =>
    run(c, async (svc) => {
      const body = await c.req.json().catch(() => ({}));
      if (typeof body.text !== "string") throw new AssistantRouteError("Send the instructions as text.");
      // The assistant saving them itself already knows them.
      const byAssistant = caller(c) === svc.store.sessionId();
      if (body.leader !== undefined) {
        const leader = await leaderOf(c, body);
        svc.store.setLeaderInstructions(leader.id, body.text);
        if (byAssistant) svc.store.markLeaderInstructionsSent(leader.id);
        instructionsChanged(svc);
        return { instructions: svc.store.leaderInstructions(leader.id)?.text ?? "" };
      }
      svc.store.setInstructions(body.text);
      if (byAssistant) svc.store.markInstructionsSent();
      instructionsChanged(svc);
      return { instructions: svc.store.instructions()?.text ?? "" };
    }),
  );

  /** Pauses or resumes the assistant; resumed, it gets what changed meanwhile. */
  api.post("/assistant/pause", (c) =>
    run(c, async (svc) => {
      const body = await c.req.json().catch(() => ({}));
      await svc.setPaused(body.paused === true);
      return { paused: svc.isPaused() };
    }),
  );

  /** Replaces its conversation with a new one; everything it keeps stays (`AssistantService.startFresh`). */
  api.post("/assistant/start-fresh", (c) => run(c, async (svc) => ({ sessionId: (await svc.startFresh()) ?? null })));

  /** Names a thread the user started (`{ thread, name }`); a name the user gave it stays. */
  api.post("/assistant/name", (c) =>
    run(c, async () => {
      const body = await c.req.json().catch(() => ({}));
      if (typeof body.thread !== "string" || typeof body.name !== "string") {
        throw new AssistantRouteError("Name the thread (t-N) and give its name.");
      }
      const store = threads();
      const thread = store.thread(body.thread);
      if (!thread?.thread) throw new AssistantRouteError(`No thread "${body.thread}".`, 404);
      if (thread.nameSource === "user") {
        return {
          skipped: `The user named ${threadAddress(body.thread)} "${thread.name}" themselves, so it keeps that name.`,
        };
      }
      return store.rename(thread.id, body.name, "agent", true);
    }),
  );

  /** Lines of news for a leader's threads: `{ leader, lines: [{ key, text }] }`, each replacing the last. */
  api.post("/assistant/lines", (c) =>
    run(c, async (svc) => {
      const body = await c.req.json().catch(() => ({}));
      const leader = await leaderOf(c, body);
      const lines = parseLines(body.lines);
      svc.store.setHomeLines(leader.id, lines);
      return { saved: lines.length };
    }),
  );

  /** Marks one of a leader's threads as the user's turn: `{ leader, thread, note }`. */
  api.post("/assistant/your-turn", (c) =>
    run(c, async () => {
      const body = await c.req.json().catch(() => ({}));
      const leader = await leaderOf(c, body);
      if (typeof body.thread !== "string") throw new AssistantRouteError("Name the thread.");
      if (typeof body.note !== "string") throw new AssistantRouteError("Say what the user wanted to come back for.");
      try {
        const mark = setYourTurn(
          leader,
          { threadKey: body.thread, note: body.note },
          { persistSession: () => ctx.wsBridge.persistSessionById(leader.id) },
        );
        return { thread: body.thread, note: mark.note };
      } catch (error) {
        if (error instanceof YourTurnError) throw new AssistantRouteError(error.message);
        throw error;
      }
    }),
  );

  /**
   * A thread's newest result asks the user for one reply only in its text: `{ leader, thread, ask }`.
   * Its leader is told soon to ask it as a question. Refused, as a mark is, when the user already
   * settled it or a question there asks it.
   */
  api.post("/assistant/unasked", (c) =>
    run(c, async (svc) => {
      const body = await c.req.json().catch(() => ({}));
      const leader = await leaderOf(c, body);
      const key = typeof body.thread === "string" ? yourTurnKey(body.thread) : null;
      if (!key) throw new AssistantRouteError("Name the thread.");
      if (typeof body.ask !== "string") throw new AssistantRouteError("Say what it asks.");
      try {
        const result = unsettledResult(leader, key);
        const resultId = result?.messageId ?? String(result?.timestamp ?? "");
        return { told: svc.remindUnasked(leader.id, { thread: threadAddress(key), ask: body.ask, resultId }) };
      } catch (error) {
        throw new AssistantRouteError(error instanceof Error ? error.message : String(error));
      }
    }),
  );

  /**
   * Labels what a leader's questions and threads need from the user (`takode assistant triage`):
   * `{ leader, lines: [{ ref, effort, waits, by?, from?, step }] }`. Lines about an item that changed are
   * skipped with the reason.
   */
  api.post("/assistant/triage", (c) =>
    run(c, async (svc) => {
      const body = await c.req.json().catch(() => ({}));
      const leader = await leaderOf(c, body);
      if (getSettings().assistantOrderEnabled !== true) {
        throw new AssistantRouteError("The assistant order is off in Settings, so nothing needs labels.", 409);
      }
      const lines = Array.isArray(body.lines) ? body.lines : null;
      if (!lines?.length || !lines.every(isTriageLine)) {
        throw new AssistantRouteError(
          `Each line is <ref> | <${ATTENTION_EFFORTS.join("|")}> | <${ATTENTION_WAITS.join("|").replace("person", "person: <name>")}> | <- | by-time | from <time> [by <time>]> | <step, ${ATTENTION_STEP_MAX_LENGTH} characters at most>.`,
        );
      }
      const deps = { persistSession: () => ctx.wsBridge.persistSessionById(leader.id) };
      const sentAt = svc.messageSentAt();
      const now = Date.now();
      const arrivals = new Map<string, number | undefined>(
        lines.map((line: { ref: string }) => [line.ref, labelArrivedAt(leader, line.ref)]),
      );
      const result = labelAttentionItems(leader, lines, { through: sentAt ?? now, now }, deps);
      void recordLabelLatency(
        result.saved.map((ref) => {
          const arrivedAt = arrivals.get(ref) ?? null;
          const asked = sentAt !== undefined && (arrivedAt === null || arrivedAt <= sentAt);
          return { leaderId: leader.id, ref, arrivedAt, sentAt: asked ? sentAt : null, savedAt: now };
        }),
      );
      return result;
    }),
  );

  /** Joins a thread onto the earlier conversation of its leader it continues: `{ thread, into }`. */
  api.post("/assistant/join", (c) =>
    run(c, async (svc) => {
      const body = await c.req.json().catch(() => ({}));
      if (typeof body.thread !== "string" || typeof body.into !== "string") {
        throw new AssistantRouteError("Name the thread and the conversation it continues.");
      }
      const store = threads();
      const leaderId = store.thread(body.thread)?.thread?.leaderId;
      if (!leaderId) throw new AssistantRouteError(`No thread "${body.thread}".`, 404);
      const joined = joinThread(ctx.wsBridge, store, {
        leaderId,
        threadKey: body.thread,
        intoKey: body.into,
        by: caller(c) ?? leaderId,
      });
      svc.noteThreadJoined(leaderId, joined);
      return { thread: threadAddress(joined.thread), into: threadAddress(joined.into), messages: joined.messages };
    }),
  );

  /** Undoes a join the assistant made by mistake: `{ thread, reason }`. Its leader hears why. */
  api.post("/assistant/unjoin", (c) =>
    run(c, async (svc) => {
      const body = await c.req.json().catch(() => ({}));
      if (typeof body.thread !== "string") throw new AssistantRouteError("Name the thread.");
      const reason = typeof body.reason === "string" ? body.reason.trim() : "";
      if (!reason) throw new AssistantRouteError("Say why the join was wrong (--reason).");
      const store = threads();
      const leaderId = store.thread(body.thread)?.thread?.leaderId;
      if (!leaderId) throw new AssistantRouteError(`No thread "${body.thread}".`, 404);
      const { thread, from } = unjoinThread(ctx.wsBridge, store, {
        leaderId,
        threadKey: body.thread,
        byAssistant: true,
      });
      svc.noteThreadUnjoined(leaderId, { ...thread, from }, reason);
      return { thread: threadAddress(thread.key), from: threadAddress(from) };
    }),
  );

  /**
   * Reminds a leader of what slips: `{ leader, lines }`, a few times a day at most.
   */
  api.post("/assistant/remind", (c) =>
    run(c, async (svc) => {
      const body = await c.req.json().catch(() => ({}));
      const leader = await leaderOf(c, body);
      if (!Array.isArray(body.lines) || body.lines.some((line: unknown) => typeof line !== "string")) {
        throw new AssistantRouteError("Send the lines.");
      }
      try {
        return { sent: svc.remind(leader.id, body.lines as string[]) };
      } catch (error) {
        throw new AssistantRouteError(error instanceof Error ? error.message : String(error));
      }
    }),
  );

  return api;
}

/** The lines the assistant sends: `q-N` or thread (`t-N`) keys, each a short single line. */
function parseLines(value: unknown): Array<{ key: string; text: string }> {
  if (!Array.isArray(value) || value.length === 0) throw new AssistantRouteError("Send the lines.");
  return value.map((line) => {
    const written = typeof line?.key === "string" ? line.key.trim().toLowerCase() : "";
    // A thread is kept by its handle, whichever way it was written (`t-17`, `topic:<handle>`).
    const key = /^q-\d+$/.test(written) ? written : (normalizeTopicKey(written) ?? "");
    const text = typeof line?.text === "string" ? line.text.trim() : "";
    if (!/^(q-\d+|topic:[0-9a-f]{8})$/.test(key)) {
      throw new AssistantRouteError(`"${written}" is not a quest (q-N) or thread (t-N).`);
    }
    if (!text || text.includes("\n"))
      throw new AssistantRouteError(`The line for ${written} must be one line of text.`);
    if (text.length > LINE_MAX) {
      throw new AssistantRouteError(`Keep the line for ${written} to ${LINE_MAX} characters (it has ${text.length}).`);
    }
    return { key, text };
  });
}
