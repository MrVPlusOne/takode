import { unjoinThread } from "../thread-join.js";
import { questHomeLine, threadHomeLines, withNewerWaiting, type HomeLine } from "../home-lines.js";
import { topicHandle } from "../../shared/topic-thread-key.js";
import { topicInteractionAt } from "../topic-interaction.js";
import { Hono, type Context } from "hono";
import { getQuest, listQuests } from "../quest-store.js";
import type { QuestmasterTask } from "../quest-types.js";
import type { QuestTopicsResponse, TopicListResponse, TopicSummary } from "../../shared/library-topics.js";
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
 * The Library's topics API and the leaders' threads, for the topic panel, the Threads lists and
 * leaders (`quest create --topic`, `takode topic`).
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
  const callerSpace = (_svc: TopicService, callerId: string | null): string | undefined =>
    callerId ? ctx.launcher.getSession(callerId)?.memorySessionSpaceSlug : undefined;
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
  const topicFor = (svc: TopicService, c: Context, ref: string) => {
    const topic = svc.store.resolve(decodeURIComponent(ref), callerSpace(svc, caller(c)) ?? c.req.query("space"));
    if (!topic) throw new TopicStoreError(`No topic "${decodeURIComponent(ref)}".`, 404);
    return topic;
  };
  const leaderQuestIds = async (leaderId: string) =>
    new Set(
      (await listQuests())
        .filter((quest) => (quest as { leaderSessionId?: string }).leaderSessionId === leaderId)
        .map((quest) => quest.questId),
    );

  api.get("/topics", (c) =>
    run(c, async (svc): Promise<TopicListResponse> => {
      const leaderId = c.req.query("leader") ? leaderFor(svc, c) : undefined;
      const leaderInfo = leaderId ? ctx.launcher.getSession(leaderId) : undefined;
      // A leader's panel shows the topics of its space that hold its quests.
      const space =
        (leaderId ? leaderInfo?.memorySessionSpaceSlug : undefined) ??
        c.req.query("space") ??
        callerSpace(svc, caller(c));
      const scoped = space && space !== "all" ? space : undefined;
      const leaders = await svc.leaderStates();
      let topics = svc.store.list(scoped);
      if (leaderId) {
        const own = await leaderQuestIds(leaderId);
        // Also topics holding its threads.
        const threadTopics = new Set(svc.store.threadsOf(leaderId).flatMap((thread) => thread.topic?.id ?? []));
        topics = topics.filter(
          (topic) => threadTopics.has(topic.id) || topic.questIds.some((questId) => own.has(questId)),
        );
      }
      const quests = await listQuests();
      topics = withQuestActivity(topics, quests);
      if (leaderId) {
        // For the sessions panel's Topics mode: ordered as Recent orders leaders.
        const times = svc.interactionTimes(leaderId);
        const byId = new Map(quests.map((quest) => [quest.questId, quest]));
        topics = topics.map((topic) => ({ ...topic, interactionAt: topicInteractionAt(topic, times, byId) }));
      }
      return {
        topics,
        changes: svc.store.changes(scoped),
        leaders: leaderId
          ? leaders.filter((leader) => leader.sessionId === leaderId)
          : scoped
            ? leaders.filter((leader) => leader.space === scoped)
            : leaders,
        spaces: [...new Set([...svc.store.spaces(), ...leaders.map((leader) => leader.space)])].sort(),
        suggestions: svc.store.suggestions(scoped),
      };
    }),
  );

  /**
   * For a leader's tab bar and quest tabs: whether its topics have started, the topic of each named quest,
   * and those topics in brief (name, quests, last activity), so a tab names its topic without
   * loading the page.
   */
  api.get("/topics/quest-map", (c) =>
    run(c, async (svc): Promise<QuestTopicsResponse> => {
      const leader = ctx.resolveId(c.req.query("leader") ?? "") ?? "";
      const quests = (c.req.query("quests") ?? "").split(",").filter(Boolean);
      const map = svc.store.questTopicMap(quests);
      const ids = [...new Set(Object.values(map).map((topic) => topic.id))];
      const summaries = ids.length
        ? withQuestActivity(
            ids.map((id) => svc.store.detail(id)),
            await listQuests(),
          )
        : [];
      const topics = Object.fromEntries(
        summaries.map((topic) => [
          topic.id,
          {
            name: topic.name,
            questIds: topic.questIds,
            activityAt: topic.activityAt,
            ...(topic.threads ? { threads: topic.threads } : {}),
          },
        ]),
      );
      return { enabled: svc.store.isLeaderEnabled(leader), map, topics };
    }),
  );

  /** For `quest create`: whether the caller files quests under topics, and the topics to choose from. */
  api.get("/topics/caller-status", (c) =>
    run(c, (svc) => {
      const callerId = caller(c);
      const space = callerSpace(svc, callerId);
      return {
        enabled: !!callerId && svc.store.isLeaderEnabled(callerId),
        space: space ?? null,
        topics: space ? svc.store.list(space).map((topic) => topic.name) : [],
      };
    }),
  );

  api.post("/topics/assign", (c) =>
    run(c, async (svc) => {
      const body = await c.req.json().catch(() => ({}));
      const quest = typeof body.questId === "string" ? await getQuest(body.questId) : null;
      if (!quest) throw new TopicStoreError("Quest not found.", 404);
      if (typeof body.topic !== "string") throw new TopicStoreError("Name the topic.");
      const callerId = caller(c);
      const space = quest.sessionSpaceSlug ?? callerSpace(svc, callerId);
      if (!space) throw new TopicStoreError("The quest has no session space.");
      // Filing is an event of the quest's leader. A quest a leader just created has no leader recorded
      // until it is dispatched: the leader filing it (or its worker's leader) is it.
      const callerInfo = callerId ? ctx.launcher.getSession(callerId) : undefined;
      const questLeader =
        (quest as { leaderSessionId?: string }).leaderSessionId ??
        (callerInfo?.isOrchestrator ? callerId! : callerInfo?.herdedBy);
      const result = svc.store.assign({
        questId: quest.questId,
        space,
        name: body.topic,
        by: callerId ? "agent" : "user",
        byAgent: false,
        ...(questLeader ? { leaderId: questLeader } : {}),
      });
      // A thread the quest was started from, under no topic yet, follows it there.
      svc.store.threadFollowsQuest(startedFromThread(quest), result.topic.id);
      svc.questFiled(quest, questLeader);
      return result;
    }),
  );

  /**
   * The user starts a new thread in a leader: a lightweight conversation (not a
   * topic) that takes the first message, named after its first words until the assistant names it.
   */
  api.post("/topics/threads", (c) =>
    run(c, async (svc) => {
      const body = await c.req.json().catch(() => ({}));
      const leaderId = typeof body.leader === "string" ? ctx.resolveId(body.leader) : null;
      if (!leaderId || !svc.store.isLeaderEnabled(leaderId)) {
        throw new TopicStoreError("New threads need a leader whose topics have started.", 404);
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
      if (typeof body.topic !== "string" || !body.topic.trim()) return { thread };
      try {
        return { thread: svc.store.fileThread(thread.id, body.topic, false) };
      } catch (error) {
        // An unknown topic: leave no thread behind, and say so.
        svc.store.removeThread(thread.id);
        throw error;
      }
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

  /** Removes a thread whose first message never arrived; the user's way out of a failed start. */
  api.delete("/topics/threads/:id", (c) =>
    run(c, async (svc) => {
      svc.store.removeThread(c.req.param("id"));
      return { ok: true };
    }),
  );

  /** Files a thread under an existing topic (the leader or the user). */
  api.post("/topics/threads/:id/file", (c) =>
    run(c, async (svc) => {
      const body = await c.req.json().catch(() => ({}));
      if (typeof body.topic !== "string") throw new TopicStoreError("Name the topic.");
      const thread = svc.store.fileThread(c.req.param("id"), body.topic, false);
      return { thread };
    }),
  );

  /** Files a quest, or several (`questIds`, one change with one Undo), under another topic. */
  api.post("/topics/move", (c) =>
    run(c, async (svc) => {
      const body = await c.req.json().catch(() => ({}));
      const ids: unknown[] = Array.isArray(body.questIds) ? body.questIds : [body.questId];
      const quests = await Promise.all(ids.map((id) => (typeof id === "string" ? getQuest(id) : null)));
      const missing = ids.filter((_, index) => !quests[index]);
      if (missing.length || !quests.length) throw new TopicStoreError(`Quest not found: ${missing.join(", ")}`, 404);
      const found = quests as QuestmasterTask[];
      const callerId = caller(c);
      const space = found[0]!.sessionSpaceSlug ?? callerSpace(svc, callerId) ?? "";
      const target =
        typeof body.topic === "string"
          ? { topicId: svc.store.resolve(body.topic, space)?.id, name: body.topic }
          : { topicId: undefined, name: undefined };
      const byAgent = false;
      const moved =
        found.length === 1
          ? svc.store.move(found[0]!.questId, target, space, byAgent)
          : svc.store.moveMany(
              found.map((quest) => quest.questId),
              target,
              space,
              byAgent,
            );
      for (const quest of found) {
        svc.store.threadFollowsQuest(startedFromThread(quest), moved.id);
        svc.questFiled(quest, (quest as { leaderSessionId?: string }).leaderSessionId);
      }
      return moved;
    }),
  );

  /** The user puts changes out of the panel without undoing them. */
  api.post("/topics/changes/dismiss", (c) =>
    run(c, async (svc) => {
      const body = await c.req.json().catch(() => ({}));
      const ids = Array.isArray(body.ids) ? body.ids.filter((id: unknown): id is string => typeof id === "string") : [];
      if (ids.length === 0) throw new TopicStoreError("Send ids: the changes to dismiss.");
      svc.store.dismissChanges(ids);
      return { dismissed: ids.length };
    }),
  );

  api.post("/topics/changes/:changeId/undo", (c) =>
    run(c, (svc) => {
      return svc.store.undo(c.req.param("changeId"));
    }),
  );

  /** The user's answer to a rename suggestion. */
  api.post("/topics/suggestions/:id", (c) =>
    run(c, async (svc) => {
      const body = await c.req.json().catch(() => ({}));
      if (typeof body.accept !== "boolean") throw new TopicStoreError("Send accept: true or false.");
      return { topic: svc.store.answerSuggestion(c.req.param("id"), body.accept) };
    }),
  );

  /**
   * For a quest's topic link: the message in the leader's conversation where the quest was last
   * discussed, so its topic conversation opens there (null when the leader never discussed it).
   */
  api.get("/topics/:id", (c) =>
    run(c, async (svc) => {
      const topicId = topicFor(svc, c, c.req.param("id")).id;
      // Opening a page checks its pictures, and the page shows when each was drawn.
      const pictures = await svc.checkPictures(topicId).catch((error: Error) => {
        console.warn("[library-topics] Could not check a page's pictures:", error.message);
        return {};
      });
      const detail = svc.store.detail(topicId);
      const quests = await Promise.all(detail.questIds.map((questId) => getQuest(questId)));
      const leaderId = c.req.query("leader") ? leaderFor(svc, c) : undefined;
      return {
        ...detail,
        pictures,
        picturesNewerThanText: svc.store.picturesNewerThanText(topicId),
        stands: svc.store
          .stands(detail.id, leaderId ?? leaderFor(svc, c))
          .map((stand) => ({ ...stand, leaderNum: ctx.launcher.getSessionNum(stand.leaderId) ?? null })),
        quests: quests.flatMap((quest) => (quest ? [questForPage(quest, svc)] : [])),
      };
    }),
  );

  /** Renames a topic or thread. */
  api.patch("/topics/:id", (c) =>
    run(c, async (svc) => {
      const topic = topicFor(svc, c, c.req.param("id"));
      const body = await c.req.json().catch(() => ({}));
      if (typeof body.name !== "string") throw new TopicStoreError("Send the new name.");
      return svc.store.rename(topic.id, body.name, "user", false);
    }),
  );

  api.post("/topics/:id/merge", (c) =>
    run(c, async (svc) => {
      const from = topicFor(svc, c, c.req.param("id"));
      const body = await c.req.json().catch(() => ({}));
      if (typeof body.into !== "string") throw new TopicStoreError("Name the topic to merge into.");
      const into = topicFor(svc, c, body.into);
      return svc.store.merge(from.id, into.id, false, body.fold === true ? "Folded" : "Merged");
    }),
  );

  /** The user's lasting requests for one topic's page; a leader may save them for the user. */
  api.post("/topics/:id/instructions", (c) =>
    run(c, async (svc) => {
      const topic = topicFor(svc, c, c.req.param("id"));
      const body = await c.req.json().catch(() => ({}));
      if (typeof body.text !== "string") throw new TopicStoreError("Send text.");
      const leaderId = leaderFor(svc, c, typeof body.leader === "string" ? body.leader : undefined);
      if (!leaderId) throw new TopicStoreError("Name the leader whose topic it is.");
      return { instructions: svc.setPageRequests(topic.id, leaderId, body.text) };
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

/**
 * Topics' recent activity also counts their quests' own changes, since events are recorded only
 * since topics were turned on; most recent first.
 */
/** A thread's current status for its row in a leader's thread list, when it has one. */
function withThreadStatus(
  statuses: Readonly<Record<string, LeaderThreadStatus>> | undefined,
  threadKey: string,
): { status?: LeaderThreadStatus } {
  const status = currentThreadStatusFor(statuses, threadKey);
  return status ? { status } : {};
}

function withQuestActivity(topics: TopicSummary[], quests: QuestmasterTask[]): TopicSummary[] {
  const byId = new Map(quests.map((quest) => [quest.questId, quest]));
  return topics
    .map((topic) => {
      const newest = topic.questIds
        .map((questId) => byId.get(questId))
        .reduce<QuestmasterTask | undefined>(
          (latest, quest) => (quest && (!latest || questChangedAt(quest) > questChangedAt(latest)) ? quest : latest),
          undefined,
        );
      if (!newest || questChangedAt(newest) <= topic.activityAt) {
        return topic.activityAt ? topic : { ...topic, activityAt: topic.createdAt };
      }
      const at = questChangedAt(newest);
      const text = `${newest.questId} ${newest.status === "done" ? "finished" : "updated"}`;
      return { ...topic, activityAt: at, latestActivity: { at, text, questId: newest.questId } };
    })
    .sort((a, b) => b.activityAt - a.activityAt);
}

function questChangedAt(quest: QuestmasterTask): number {
  return (quest as { statusChangedAt?: number }).statusChangedAt ?? quest.createdAt;
}

/**
 * A topic's quest as its page shows it: when it finished and, then, its one-line wrap-up (the
 * first line of its debrief TLDR), which the page's quest log lists.
 */
function questForPage(quest: QuestmasterTask, svc: TopicService) {
  const done = quest as QuestmasterTask & { completedAt?: number; debriefTldr?: string };
  const wrapUp =
    done.status === "done"
      ? done.debriefTldr
          ?.trim()
          .split("\n")[0]
          ?.replace(/^[-*]\s+/, "")
      : undefined;
  // An open quest's news, as Home shows it: the assistant's line, else the latest agent note's.
  const news =
    done.status === "done"
      ? undefined
      : (getAssistantService()?.store.newestHomeLine(quest.questId) ?? questHomeLine(quest))?.text;
  return {
    questId: quest.questId,
    title: quest.title,
    status: quest.status,
    ...(news ? { news } : {}),
    changedAt: questChangedAt(quest),
    ...(done.completedAt ? { completedAt: done.completedAt } : {}),
    ...(wrapUp ? { wrapUp: wrapUp.length > 220 ? `${wrapUp.slice(0, 219).trimEnd()}…` : wrapUp } : {}),
  };
}

/** The thread a quest was started from, when the message that started it was written in one. */
function startedFromThread(quest: QuestmasterTask): string | undefined {
  const key = (quest as { relationships?: { startedFrom?: { threadKey?: string } } }).relationships?.startedFrom
    ?.threadKey;
  return key?.startsWith("topic:") ? key : undefined;
}
