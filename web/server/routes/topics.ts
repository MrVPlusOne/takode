import { unjoinThread } from "../thread-join.js";
import { questHomeLine, threadHomeLines, withNewerWaiting, type HomeLine } from "../home-lines.js";
import { topicHandle, topicIdOfViewKey } from "../../shared/topic-thread-key.js";
import { leaderMessageThreadKey } from "../../shared/leader-thread-response-routing.js";
import { Hono, type Context } from "hono";
import { listQuests } from "../quest-store.js";
import { TopicStoreError } from "../topic-store.js";
import type { TopicService } from "../topic-service.js";
import { getAssistantService } from "./assistant.js";
import type { RouteContext } from "./context.js";
import { currentThreadStatusFor, type LeaderThreadStatus } from "../../shared/thread-status-marker.js";

let activeService: TopicService | null = null;

/** The server's topic service, once started; null in tests and before startup. */
export function getTopicService(): TopicService | null {
  return activeService;
}

export function setTopicService(service: TopicService | null): void {
  activeService = service;
}

/**
 * The leaders' threads (New thread, `takode thread new`) for the Threads lists and Home. They are kept
 * in the store that also holds the Library topics quests were once filed under; topics are no longer
 * kept or shown, and their records stay on disk.
 */
export function createTopicRoutes(ctx: RouteContext, service: () => TopicService | null = getTopicService) {
  const api = new Hono();

  const caller = (c: Context): string | null => {
    const auth = ctx.authenticateCompanionCallerOptional(c);
    return auth && "callerId" in auth ? auth.callerId : null;
  };
  /** The leader a request is about: `leader` in the query, else the caller when it is a leader. */
  const leaderFor = (svc: TopicService, c: Context, explicit?: string): string | undefined => {
    const named = explicit ?? c.req.query("leader");
    if (named) return ctx.resolveId(named) ?? undefined;
    const callerId = caller(c);
    if (!callerId) return undefined;
    return ctx.launcher.getSession(callerId)?.isOrchestrator ? callerId : undefined;
  };
  const run = async <T>(c: Context, body: (svc: TopicService) => Promise<T> | T) => {
    const svc = service();
    if (!svc) return c.json({ error: "Topics are not available on this server." }, 503);
    try {
      const result = await body(svc);
      await svc.store.flush();
      return c.json(result as object);
    } catch (error) {
      if (error instanceof TopicStoreError) return c.json({ error: error.message }, error.status);
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
    }
  };

  /**
   * The user starts a new thread in a leader: a lightweight conversation (not a
   * topic) that takes the first message, named after its first words until the assistant names it.
   */
  api.post("/topics/threads", (c) =>
    run(c, async (svc) => {
      const body = await c.req.json().catch(() => ({}));
      const leaderId = typeof body.leader === "string" ? ctx.resolveId(body.leader) : null;
      if (!leaderId || !ctx.launcher.getSession(leaderId)?.isOrchestrator) {
        throw new TopicStoreError("New threads need a leader.", 404);
      }
      const space = ctx.launcher.getSession(leaderId)?.memorySessionSpaceSlug;
      if (!space) throw new TopicStoreError("The leader has no session space.");
      if (typeof body.name !== "string") throw new TopicStoreError("Name the thread.");
      const startedFrom = typeof body.startedFrom === "string" ? body.startedFrom.trim().toLowerCase() : "";
      // The leader opening one itself, for a proposal or question that has no thread yet.
      const byLeader = caller(c) === leaderId;
      // Started from an artifact's view: the thread is about that artifact.
      const artifact =
        body.artifact && typeof body.artifact.id === "string" && typeof body.artifact.title === "string"
          ? { id: body.artifact.id, title: body.artifact.title }
          : undefined;
      const thread = svc.store.startThread({
        space,
        name: body.name,
        leaderId,
        ...(byLeader ? { startedBy: "leader" as const } : {}),
        ...(startedFrom ? { startedFrom } : {}),
        ...(artifact ? { artifact } : {}),
        ...(typeof body.firstMessage === "string" ? { firstMessage: body.firstMessage } : {}),
      });
      return { thread };
    }),
  );

  /** A leader's threads (New thread), newest activity first, for the Threads menu. */
  api.get("/topics/threads", (c) =>
    run(c, (svc) => {
      const leaderId = leaderFor(svc, c);
      if (!leaderId) throw new TopicStoreError("Name the leader.", 404);
      // For the sessions panel's Threads view, which orders idle threads as Recent orders leaders.
      const times = svc.interactionTimes(leaderId);
      const statuses = svc.threadStatuses(leaderId);
      const threads = svc.store.threadsOf(leaderId).map((thread) => ({
        ...thread,
        ...withThreadStatus(statuses, thread.key),
        interactionAt: Math.max(
          thread.createdAt,
          times.get(thread.key) ?? 0,
          ...svc.store.threadsJoinedInto(thread.id).map((joined) => times.get(`topic:${topicHandle(joined.id)}`) ?? 0),
        ),
      }));
      return { threads };
    }),
  );

  /**
   * A line of news per thread for a leader's Home: its quests' (`quests`, the ones its status row
   * lists) and its own threads', from what agents already wrote (`server/home-lines.ts`), or the
   * leader's newer Waiting words for the thread.
   */
  api.get("/topics/home-lines", (c) =>
    run(c, async (svc) => {
      const leaderId = leaderFor(svc, c);
      if (!leaderId) throw new TopicStoreError("Name the leader.", 404);
      const questIds = new Set((c.req.query("quests") ?? "").split(",").filter((id) => /^q-\d+$/.test(id)));
      const lines: Record<string, HomeLine> = {};
      if (questIds.size) {
        for (const quest of await listQuests()) {
          if (!questIds.has(quest.questId)) continue;
          const line = questHomeLine(quest);
          if (line) lines[quest.questId] = line;
        }
      }
      const history = ctx.wsBridge.getSession(leaderId)?.messageHistory ?? [];
      const threadKeys = svc.store.threadsOf(leaderId).map((thread) => thread.key);
      Object.assign(lines, threadHomeLines(history, threadKeys));
      // The assistant's line, once written, reads better than an agent's note: it is written for the user.
      for (const [key, line] of Object.entries(getAssistantService()?.store.homeLines(leaderId) ?? {})) {
        lines[key] = { text: line.text, at: line.about ?? line.at, source: "assistant" };
      }
      const statuses = svc.threadStatuses(leaderId);
      for (const key of [...questIds, ...threadKeys]) {
        const line = withNewerWaiting(lines[key], currentThreadStatusFor(statuses, key));
        if (line) lines[key] = line;
      }
      return { lines };
    }),
  );

  /**
   * A retired Library topic an old address names (`key`, `topic:<handle>`): its name, and whether the
   * leader's conversation holds messages written in it, which the browser shows read-only. 404 for a
   * thread or an unknown key.
   */
  api.get("/topics/retired", (c) =>
    run(c, (svc) => {
      const leaderId = leaderFor(svc, c);
      const handle = topicIdOfViewKey(c.req.query("key") ?? "");
      const topic = handle ? svc.store.resolveHandle(handle) : undefined;
      if (!leaderId || !topic || topic.thread) throw new TopicStoreError("Not a retired topic.", 404);
      const handles = new Set(svc.store.handlesOf(topic.id));
      const history = ctx.wsBridge.getSession(leaderId)?.messageHistory ?? [];
      const messages = history.some((message) => {
        const written = topicIdOfViewKey(
          leaderMessageThreadKey(message as Parameters<typeof leaderMessageThreadKey>[0]),
        );
        return !!written && handles.has(topicHandle(written));
      });
      return { name: topic.name, messages };
    }),
  );

  /** Removes a thread whose first message never arrived; the user's way out of a failed start. */
  api.delete("/topics/threads/:id", (c) =>
    run(c, async (svc) => {
      svc.store.removeThread(c.req.param("id"));
      return { ok: true };
    }),
  );

  /** The user undoes a join (the marker's Undo): the thread is a conversation of its own again. */
  api.post("/topics/threads/unjoin", (c) =>
    run(c, async (svc) => {
      const body = await c.req.json().catch(() => ({}));
      const leaderId = typeof body.leader === "string" ? ctx.resolveId(body.leader) : null;
      if (!leaderId || typeof body.thread !== "string") throw new TopicStoreError("Name the leader and the thread.");
      const { thread, from } = unjoinThread(ctx.wsBridge, svc.store, { leaderId, threadKey: body.thread });
      getAssistantService()?.noteThreadUnjoined(leaderId, { ...thread, from });
      return { thread };
    }),
  );

  return api;
}

/** A thread's current status for its row in a leader's thread list, when it has one. */
function withThreadStatus(
  statuses: Readonly<Record<string, LeaderThreadStatus>> | undefined,
  threadKey: string,
): { status?: LeaderThreadStatus } {
  const status = currentThreadStatusFor(statuses, threadKey);
  return status ? { status } : {};
}
