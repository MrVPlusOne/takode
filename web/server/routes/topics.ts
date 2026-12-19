import { endYourMove, setYourMove, YourMoveError } from "../bridge/your-move.js";
import { labelArrivedAt, labelAttentionItems } from "../bridge/attention-triage.js";
import { recordLabelLatency } from "../scribe-label-latency.js";
import {
  ATTENTION_EFFORTS,
  ATTENTION_STEP_MAX_LENGTH,
  ATTENTION_WAITS,
  isAttentionTriageLine as isTriageLine,
} from "../../shared/attention-triage.js";
import { joinThread, unjoinThread } from "../thread-join.js";
import { questHomeLine, threadHomeLines, withNewerWaiting, type HomeLine } from "../home-lines.js";
import { normalizeTopicKey, threadAddress, topicHandle } from "../../shared/topic-thread-key.js";
import { topicInteractionAt } from "../topic-interaction.js";
import { Hono, type Context } from "hono";
import { getQuest, listQuests } from "../quest-store.js";
import type { QuestmasterTask } from "../quest-types.js";
import { getArtifactLibrary } from "../artifact-library.js";
import type { QuestTopicsResponse, TopicListResponse, TopicSummary } from "../../shared/library-topics.js";
import { TopicStoreError } from "../topic-store.js";
import type { TopicService } from "../topic-service.js";
import { scribeBrief } from "../scribe-brief.js";
import { getSettings } from "../settings-manager.js";
import { isRootAgentHistoryMessage } from "../root-agent-feed-message.js";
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
 * The Library's topics API, for the topic panel, leaders (`quest create --topic`, `takode topic`)
 * and their Scribes (`/scribe/...`, `takode scribe`). A caller that is a Scribe acts for its
 * leader: its changes count as automatic (a rename of a topic the user named becomes a
 * suggestion), and it reads its leader's events.
 */
export function createTopicRoutes(ctx: RouteContext, service: () => TopicService | null = getTopicService) {
  const api = new Hono();
  /** Per topic and caller: the page revision and event time last read through `changes`. */
  const served = new Map<string, { revision: number; through: number }>();

  const caller = (c: Context): string | null => {
    const auth = ctx.authenticateCompanionCallerOptional(c);
    return auth && "callerId" in auth ? auth.callerId : null;
  };
  /** The leader a Scribe works for, when the caller is one. */
  const scribeLeader = (svc: TopicService, callerId: string | null) =>
    callerId ? svc.store.leaderOfScribe(callerId) : undefined;
  /** The leader a request is about: `leader` in the query, else the caller's leader or the caller. */
  const leaderFor = (svc: TopicService, c: Context, explicit?: string): string | undefined => {
    const named = explicit ?? c.req.query("leader");
    if (named) return ctx.resolveId(named) ?? undefined;
    const callerId = caller(c);
    if (!callerId) return undefined;
    return scribeLeader(svc, callerId) ?? (ctx.launcher.getSession(callerId)?.isOrchestrator ? callerId : undefined);
  };
  const callerSpace = (svc: TopicService, callerId: string | null): string | undefined => {
    if (!callerId) return undefined;
    const sessionId = scribeLeader(svc, callerId) ?? callerId;
    return ctx.launcher.getSession(sessionId)?.memorySessionSpaceSlug;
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
        ...(leaderId ? { scribe: await svc.overview(leaderId) } : {}),
      };
    }),
  );

  // ─── Scribes ──────────────────────────────────────────────────────────────

  api.get("/scribe/brief", (c) => c.json({ brief: scribeBrief(getSettings().assistantOrderEnabled === true) }));

  /** For a leader or its Scribe: the Scribe's activity and settings, and renames waiting for the user. */
  api.get("/scribe/status", (c) =>
    run(c, async (svc) => {
      const leaderId = leaderFor(svc, c);
      if (!leaderId) throw new TopicStoreError("Name the leader (--leader).", 404);
      const space = ctx.launcher.getSession(leaderId)?.memorySessionSpaceSlug;
      const own = await leaderQuestIds(leaderId);
      const topics = space ? svc.store.list(space).filter((topic) => topic.questIds.some((id) => own.has(id))) : [];
      return {
        leader: { sessionId: leaderId, sessionNum: ctx.launcher.getSessionNum(leaderId) ?? null, space: space ?? null },
        enabled: svc.store.isLeaderEnabled(leaderId),
        topics: topics.length,
        scribe: await svc.overview(leaderId),
        suggestions: svc.store
          .suggestions(space)
          .filter((suggestion) => topics.some((topic) => topic.id === suggestion.topicId)),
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

  /** A leader's quests from a recent window, for sorting them into topics; a Scribe gets its leader's. */
  api.get("/scribe/quests", (c) =>
    run(c, async (svc) => {
      const leader = leaderFor(svc, c);
      if (!leader) throw new TopicStoreError("Name the leader.", 404);
      const since = Number(c.req.query("since")) || Date.now() - 30 * 24 * 3600_000;
      const unsorted = c.req.query("unsorted") === "1";
      const quests = (await listQuests())
        .filter((quest) => (quest as { leaderSessionId?: string }).leaderSessionId === leader)
        .filter((quest) => quest.createdAt >= since)
        .filter((quest) => !unsorted || !svc.store.topicOfQuest(quest.questId))
        .sort((a, b) => a.createdAt - b.createdAt);
      return {
        quests: quests.map((quest) => ({
          questId: quest.questId,
          title: quest.title,
          status: quest.status,
          createdAt: quest.createdAt,
          tldr: (quest.tldr ?? "").slice(0, 200),
          topic: svc.store.topicOfQuest(quest.questId)?.name ?? null,
        })),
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
      // Filing is an event for the Scribe of the quest's leader. A quest a leader just created has no
      // leader recorded until it is dispatched: the leader filing it (or its worker's leader) is it.
      const callerInfo = callerId ? ctx.launcher.getSession(callerId) : undefined;
      const questLeader =
        (quest as { leaderSessionId?: string }).leaderSessionId ??
        (callerInfo?.isOrchestrator ? callerId! : callerInfo?.herdedBy);
      const result = svc.store.assign({
        questId: quest.questId,
        space,
        name: body.topic,
        by: callerId ? "agent" : "user",
        byAgent: !!scribeLeader(svc, callerId),
        ...(questLeader ? { leaderId: questLeader } : {}),
      });
      // A thread the quest was started from, under no topic yet, follows it there.
      svc.store.threadFollowsQuest(startedFromThread(quest), result.topic.id);
      svc.questFiled(quest, questLeader);
      if (questLeader) svc.leaderActivity(questLeader);
      // A leader (or its worker) starting a topic: the leader's Scribe checks it is distinct enough.
      if (result.created && callerId && !scribeLeader(svc, callerId) && questLeader) {
        svc.topicCreated(result.topic.id, questLeader);
      }
      return result;
    }),
  );

  /**
   * The user starts a new thread in a leader: a lightweight conversation (not a
   * topic) that takes the first message, named after its first words until the Scribe names it.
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
      // The Scribe's line, once written, reads better than an agent's note: it is written for the user.
      for (const [key, line] of Object.entries(svc.store.homeLines(leaderId))) {
        lines[key] = { text: line.text, at: line.about ?? line.at, source: "scribe" };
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

  /** Files a thread under an existing topic (the leader, its Scribe or the user). */
  api.post("/topics/threads/:id/file", (c) =>
    run(c, async (svc) => {
      const body = await c.req.json().catch(() => ({}));
      if (typeof body.topic !== "string") throw new TopicStoreError("Name the topic.");
      const thread = svc.store.fileThread(c.req.param("id"), body.topic, !!scribeLeader(svc, caller(c)));
      svc.leaderActivity(thread.leaderId);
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
      const byAgent = !!scribeLeader(svc, callerId);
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
      const change = svc.store.undo(c.req.param("changeId"));
      svc.undone(change.space);
      return change;
    }),
  );

  /** The user's answer to a Scribe's rename suggestion. */
  api.post("/topics/suggestions/:id", (c) =>
    run(c, async (svc) => {
      const body = await c.req.json().catch(() => ({}));
      if (typeof body.accept !== "boolean") throw new TopicStoreError("Send accept: true or false.");
      return { topic: svc.store.answerSuggestion(c.req.param("id"), body.accept) };
    }),
  );

  /** The user's lasting instructions for a leader's Scribe (grouping, what pages show); the leader may set them for the user. */
  api.post("/scribe/:leader/instructions", (c) =>
    run(c, async (svc) => {
      const body = await c.req.json().catch(() => ({}));
      const sessionId = ctx.resolveId(c.req.param("leader"));
      if (!sessionId || typeof body.text !== "string") throw new TopicStoreError("Name a leader and send text.");
      svc.store.setScribeInstructions(sessionId, body.text);
      svc.changed(sessionId);
      return { instructions: svc.store.scribeInstructions(sessionId)?.text ?? "" };
    }),
  );

  /** Pauses or resumes a leader's Scribe ("Keep pages up to date"); resuming asks it for what waited. */
  api.post("/scribe/:leader/pause", (c) =>
    run(c, async (svc) => {
      const body = await c.req.json().catch(() => ({}));
      const sessionId = ctx.resolveId(c.req.param("leader"));
      if (!sessionId) throw new TopicStoreError("Leader not found.", 404);
      svc.store.setScribePaused(sessionId, body.paused === true);
      if (body.paused !== true) svc.changed(sessionId);
      return { paused: svc.store.isScribePaused(sessionId) };
    }),
  );

  /**
   * For a quest's topic link: the message in the leader's conversation where the quest was last
   * discussed, so its topic conversation opens there (null when the leader never discussed it).
   */
  api.get("/topics/:id", (c) =>
    run(c, async (svc) => {
      const topicId = topicFor(svc, c, c.req.param("id")).id;
      // Opening a page checks its pictures: redrawn ones go to the Scribe, and the page shows when.
      const pictures = await svc.checkPictures(topicId, { schedule: true }).catch((error: Error) => {
        console.warn("[library-topics] Could not check a page's pictures:", error.message);
        return {};
      });
      const detail = svc.store.detail(topicId);
      const quests = await Promise.all(detail.questIds.map((questId) => getQuest(questId)));
      // In a leader's panel (the page asks every 20 seconds while it shows), the page counts what
      // that leader's Scribe has yet to put on it and says when it comes; having it open hurries it.
      const leaderId = c.req.query("leader") ? leaderFor(svc, c) : undefined;
      if (leaderId) svc.pageViewed(leaderId, topicId);
      return {
        ...detail,
        ...(leaderId
          ? {
              pendingEvents: svc.waitingEvents(topicId, leaderId).length,
              scribeUpdate: svc.pageUpdate(leaderId, topicId),
            }
          : {}),
        pictures,
        picturesNewerThanText: svc.store.picturesNewerThanText(topicId),
        stands: svc.store
          .stands(detail.id, leaderId ?? leaderFor(svc, c))
          .map((stand) => ({ ...stand, leaderNum: ctx.launcher.getSessionNum(stand.leaderId) ?? null })),
        quests: quests.flatMap((quest) => (quest ? [questForPage(quest, svc)] : [])),
      };
    }),
  );

  /** For a Scribe: the page as it is and its leader's events since its last write, with what to link. */
  api.get("/scribe/topics/:id/changes", (c) =>
    run(c, async (svc) => {
      const topic = topicFor(svc, c, c.req.param("id"));
      const callerId = caller(c);
      const leaderId = scribeLeader(svc, callerId);
      const detail = svc.store.detail(topic.id);
      const pending = svc.store.pendingEvents(topic.id, leaderId);
      const through = Math.max(detail.upToDateAt ?? 0, ...pending.map((event) => event.at));
      served.set(`${topic.id}|${callerId ?? ""}`, {
        revision: svc.store.pageRevision(topic.id),
        through: through || Date.now(),
      });
      const quests = await Promise.all(detail.questIds.map((questId) => getQuest(questId)));
      const threads = new Set(detail.questIds);
      const artifacts = (getArtifactLibrary()?.store.list({ limit: 500 }).artifacts ?? [])
        .filter((artifact) => threads.has(artifact.threadKey))
        .slice(0, 30);
      return {
        topic: {
          id: detail.id,
          name: detail.name,
          space: detail.space,
          nameSource: detail.nameSource,
          tentative: detail.tentative,
        },
        page: detail.page,
        upToDateAt: detail.upToDateAt,
        // Shown with every page so the user's lasting requests hold after compaction or a restart.
        instructions: (leaderId && svc.store.scribeInstructions(leaderId)?.text) || undefined,
        pageRequests: detail.instructions || undefined,
        stands: svc.store.stands(detail.id, leaderId).map((stand) => ({
          lines: stand.lines,
          at: stand.at,
          leaderNum: ctx.launcher.getSessionNum(stand.leaderId) ?? null,
          yours: stand.leaderId === leaderId,
        })),
        // The retired Now entries of this Scribe's leader, folded into its first "where it stands".
        oldNow: leaderId ? svc.store.legacyNow(detail.id, leaderId) : [],
        events: pending.map(({ leaderId: _leaderId, ...event }) => ({
          ...event,
          ...(event.sessionId ? { sessionNum: ctx.launcher.getSessionNum(event.sessionId) ?? null } : {}),
        })),
        quests: quests.filter((quest) => !!quest).map((quest) => questForScribe(quest!)),
        artifacts: artifacts.map((artifact) => ({
          id: artifact.id.slice(0, 8),
          kind: artifact.kind,
          title: artifact.title,
          versions: artifact.versionCount,
          questId: artifact.threadKey,
          updatedAt: artifact.updatedAt,
        })),
      };
    }),
  );

  /**
   * Saves a page, or with `unchanged` marks what the Scribe read through `changes` as needing no
   * change. A Scribe's write covers what it read and is refused when another Scribe saved the page
   * since, so no Scribe's work is lost. A quote that isn't in the message it links to is saved
   * anyway and reported back as a warning.
   */
  api.post("/scribe/topics/:id/page", (c) =>
    run(c, async (svc) => {
      const topic = topicFor(svc, c, c.req.param("id"));
      const body = await c.req.json().catch(() => ({}));
      const callerId = caller(c);
      const leaderId = scribeLeader(svc, callerId);
      const key = `${topic.id}|${callerId ?? ""}`;
      const read = served.get(key);
      if (body.unchanged === true) {
        if (!leaderId || !read) throw new TopicStoreError("Read the topic with `takode scribe changes` first.");
        svc.store.markCovered(topic.id, read.through, leaderId);
        served.delete(key);
        svc.pageSaved();
        return { ...svc.store.detail(topic.id), warnings: [] };
      }
      if (typeof body.markdown !== "string") throw new TopicStoreError("Send the page as markdown.");
      // Where it stands is kept apart from the page (and Now is retired): such a section would show twice.
      const { page: markdown, removed } = withoutSections(body.markdown, /^(now|where it stands)$/i);
      const detail = svc.store.writePage(topic.id, markdown, read?.through ?? Date.now(), {
        ...(leaderId ? { leaderId } : {}),
        ...(read ? { revision: read.revision } : {}),
      });
      served.delete(key);
      svc.pageSaved();
      return {
        ...detail,
        warnings: [
          ...removed.map(
            (title) =>
              `The page's "${title}" section was left out: write where the topic stands with \`takode scribe stands\`.`,
          ),
          ...svc.checkQuotes(markdown).map((problem) => `${problem}: fix the quote or its link`),
        ],
      };
    }),
  );

  /** Renames a topic; a Scribe's rename of a topic the user named becomes a suggestion for the user. */
  api.patch("/topics/:id", (c) =>
    run(c, async (svc) => {
      const topic = topicFor(svc, c, c.req.param("id"));
      const body = await c.req.json().catch(() => ({}));
      if (typeof body.name !== "string") throw new TopicStoreError("Send the new name.");
      const scribe = scribeLeader(svc, caller(c));
      if (scribe && topic.nameSource === "user") {
        const reason = typeof body.reason === "string" ? body.reason : undefined;
        const suggested = svc.store.suggestRename(topic.id, body.name, scribe, reason);
        return "skipped" in suggested ? suggested : { suggested };
      }
      return svc.store.rename(topic.id, body.name, scribe ? "agent" : "user", !!scribe);
    }),
  );

  api.post("/topics/:id/merge", (c) =>
    run(c, async (svc) => {
      const from = topicFor(svc, c, c.req.param("id"));
      const body = await c.req.json().catch(() => ({}));
      if (typeof body.into !== "string") throw new TopicStoreError("Name the topic to merge into.");
      const into = topicFor(svc, c, body.into);
      const byScribe = !!scribeLeader(svc, caller(c));
      // A Scribe isn't stopped by an error here: it is told the user undid this before, and nothing changes.
      if (byScribe && svc.store.userUndidMerge(from.id)) {
        return { skipped: `The user undid merging "${from.name}" before, so it stays its own topic.` };
      }
      return svc.store.merge(from.id, into.id, byScribe, body.fold === true ? "Folded" : "Merged");
    }),
  );

  /** Update now: ask the Scribe of the panel's leader for this topic even while paused. */
  api.post("/topics/:id/update", (c) =>
    run(c, async (svc) => {
      const topic = topicFor(svc, c, c.req.param("id"));
      const body = await c.req.json().catch(() => ({}));
      const leaderId = leaderFor(svc, c, typeof body.leader === "string" ? body.leader : undefined);
      if (!leaderId) throw new TopicStoreError("Name the leader whose Scribe should update it.");
      return { result: await svc.requestUpdate(leaderId, topic.id) };
    }),
  );

  /** The user's lasting requests for one topic's page; a leader or Scribe may save them for the user. */
  api.post("/topics/:id/instructions", (c) =>
    run(c, async (svc) => {
      const topic = topicFor(svc, c, c.req.param("id"));
      const body = await c.req.json().catch(() => ({}));
      if (typeof body.text !== "string") throw new TopicStoreError("Send text.");
      const leaderId = leaderFor(svc, c, typeof body.leader === "string" ? body.leader : undefined);
      if (!leaderId) throw new TopicStoreError("Name the leader whose Scribe should hear about it.");
      const byScribe = !!scribeLeader(svc, caller(c));
      return { instructions: svc.setPageRequests(topic.id, leaderId, body.text, byScribe) };
    }),
  );

  /**
   * A Scribe writes where a topic stands for its leader's work: one to three short lines, replacing
   * what it wrote before. Like a page save, it covers the events the Scribe read through `changes`.
   */
  api.post("/scribe/topics/:id/stands", (c) =>
    run(c, async (svc) => {
      const topic = topicFor(svc, c, c.req.param("id"));
      const body = await c.req.json().catch(() => ({}));
      const leaderId = leaderFor(svc, c);
      if (!leaderId) throw new TopicStoreError("Only a leader's Scribe writes where a topic stands.");
      if (!Array.isArray(body.lines) || body.lines.some((line: unknown) => typeof line !== "string")) {
        throw new TopicStoreError("Send the lines.");
      }
      const lines = svc.store.setStands(topic.id, leaderId, body.lines as string[]);
      const key = `${topic.id}|${caller(c) ?? ""}`;
      const read = served.get(key);
      if (read) svc.store.markCovered(topic.id, read.through, leaderId);
      svc.pageSaved();
      return { lines };
    }),
  );

  /** A Scribe tells its leader about loose ends, a few times a day at most. */
  api.post("/scribe/loose-ends", (c) =>
    run(c, async (svc) => {
      const leaderId = leaderFor(svc, c);
      if (!leaderId) throw new TopicStoreError("Name the leader (--leader).", 404);
      const body = await c.req.json().catch(() => ({}));
      if (!Array.isArray(body.lines) || body.lines.some((line: unknown) => typeof line !== "string")) {
        throw new TopicStoreError("Send the lines.");
      }
      try {
        return { sent: svc.tellLeader(leaderId, body.lines as string[]) };
      } catch (error) {
        throw new TopicStoreError(error instanceof Error ? error.message : String(error));
      }
    }),
  );

  /**
   * A Scribe's lines of news for its leader's Home (`takode scribe lines`): one plain line per quest
   * or thread, `{ key, text }`, replacing each one's earlier line.
   */
  api.post("/scribe/lines", (c) =>
    run(c, async (svc) => {
      const leaderId = leaderFor(svc, c);
      if (!leaderId) throw new TopicStoreError("Name the leader (--leader).", 404);
      const body = await c.req.json().catch(() => ({}));
      const lines = parseHomeLines(body.lines);
      svc.store.setHomeLines(leaderId, lines);
      void svc.store.flush();
      return { saved: lines.length };
    }),
  );

  /**
   * A Scribe marks one of its leader's threads as the user's move (`{ thread, note }`), or clears the
   * mark when it sees the user dealt with it elsewhere (`{ thread, clear: true }`).
   */
  api.post("/scribe/your-move", (c) =>
    run(c, async (svc) => {
      const leaderId = leaderFor(svc, c);
      const leader = leaderId ? ctx.wsBridge.getSession(leaderId) : undefined;
      if (!leader) throw new TopicStoreError("Name the leader (--leader).", 404);
      const body = await c.req.json().catch(() => ({}));
      if (typeof body.thread !== "string") throw new TopicStoreError("Name the thread.");
      const deps = { persistSession: () => ctx.wsBridge.persistSessionById(leader.id) };
      if (body.clear === true) {
        return { thread: body.thread, cleared: endYourMove(leader, body.thread, "scribe", deps) };
      }
      if (typeof body.note !== "string") throw new TopicStoreError("Say what the user wanted to come back for.");
      try {
        const mark = setYourMove(leader, { threadKey: body.thread, note: body.note }, deps);
        return { thread: body.thread, note: mark.note };
      } catch (error) {
        if (error instanceof YourMoveError) throw new TopicStoreError(error.message);
        throw error;
      }
    }),
  );

  /**
   * A Scribe labels what its leader's questions and threads need from the user (`takode scribe
   * triage`): `{ lines: [{ ref, effort, waits, by?, step }] }`. Lines about an item that changed are
   * skipped with the reason.
   */
  api.post("/scribe/triage", (c) =>
    run(c, async (svc) => {
      const leaderId = leaderFor(svc, c);
      const leader = leaderId ? ctx.wsBridge.getSession(leaderId) : undefined;
      if (!leader) throw new TopicStoreError("Name the leader (--leader).", 404);
      if (getSettings().assistantOrderEnabled !== true) {
        throw new TopicStoreError("The assistant order is off in Settings, so nothing needs labels.", 409);
      }
      const body = await c.req.json().catch(() => ({}));
      const lines = Array.isArray(body.lines) ? body.lines : null;
      if (!lines?.length || !lines.every(isTriageLine)) {
        throw new TopicStoreError(
          `Each line is <ref> | <${ATTENTION_EFFORTS.join("|")}> | <${ATTENTION_WAITS.join("|")}> | <by or -> | <step, ${ATTENTION_STEP_MAX_LENGTH} characters at most>.`,
        );
      }
      const deps = { persistSession: () => ctx.wsBridge.persistSessionById(leader.id) };
      const sentAt = svc.scribeMessageSentAt(leader.id);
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

  /**
   * A Scribe joins a thread of its leader onto the earlier conversation it continues (another
   * thread, or a quest's thread); its leader hears of it with its next delivery.
   */
  api.post("/scribe/join", (c) =>
    run(c, async (svc) => {
      const leaderId = leaderFor(svc, c);
      if (!leaderId) throw new TopicStoreError("Name the leader (--leader).", 404);
      const body = await c.req.json().catch(() => ({}));
      if (typeof body.thread !== "string" || typeof body.into !== "string") {
        throw new TopicStoreError("Name the thread and the conversation it continues.");
      }
      const joined = joinThread(ctx.wsBridge, svc.store, {
        leaderId,
        threadKey: body.thread,
        intoKey: body.into,
        by: caller(c) ?? leaderId,
      });
      svc.noteThreadJoined(leaderId, joined);
      return { thread: threadAddress(joined.thread), into: threadAddress(joined.into), messages: joined.messages };
    }),
  );

  /**
   * A Scribe undoes a join it made by mistake (the user can't be relied on to notice); it may then
   * join the thread where it belongs. Its leader hears of it, with the reason.
   */
  api.post("/scribe/unjoin", (c) =>
    run(c, async (svc) => {
      const leaderId = leaderFor(svc, c);
      if (!leaderId) throw new TopicStoreError("Name the leader (--leader).", 404);
      const body = await c.req.json().catch(() => ({}));
      if (typeof body.thread !== "string") throw new TopicStoreError("Name the thread.");
      const reason = typeof body.reason === "string" ? body.reason.trim() : "";
      if (!reason) throw new TopicStoreError("Say why the join was wrong (--reason).");
      const { thread, from } = unjoinThread(ctx.wsBridge, svc.store, {
        leaderId,
        threadKey: body.thread,
        byScribe: true,
      });
      svc.noteThreadUnjoined(leaderId, { ...thread, from }, { reason });
      return { thread: threadAddress(thread.key), from: threadAddress(from) };
    }),
  );

  /** The user undoes a join (the marker's Undo): the thread is a conversation of its own again. */
  api.post("/topics/threads/unjoin", (c) =>
    run(c, async (svc) => {
      const body = await c.req.json().catch(() => ({}));
      const leaderId = typeof body.leader === "string" ? ctx.resolveId(body.leader) : null;
      if (!leaderId || typeof body.thread !== "string") throw new TopicStoreError("Name the leader and the thread.");
      const { thread, from } = unjoinThread(ctx.wsBridge, svc.store, { leaderId, threadKey: body.thread });
      svc.noteThreadUnjoined(leaderId, { ...thread, from });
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

/** Markdown without its `## ` sections whose titles match, and the titles it left out. */
export function withoutSections(markdown: string, title: RegExp): { page: string; removed: string[] } {
  const removed: string[] = [];
  const kept: string[] = [];
  let skipping = false;
  for (const line of markdown.split("\n")) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading) {
      skipping = title.test(heading[1]!);
      if (skipping) {
        removed.push(heading[1]!);
        continue;
      }
    } else if (/^#\s/.test(line)) skipping = false;
    if (!skipping) kept.push(line);
  }
  return {
    page: kept
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
    removed,
  };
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
  // An open quest's news, as Home shows it: the Scribe's line, else the latest agent note's.
  const news =
    done.status === "done" ? undefined : (svc.store.newestHomeLine(quest.questId) ?? questHomeLine(quest))?.text;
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

/** A wrap-up older than this is history, not a source of where a topic stands. */
const RECENT_WRAP_UP_MS = 14 * 24 * 3600_000;

/**
 * A topic's quest as its Scribe needs it: status, when it finished, and for a quest finished in the
 * last two weeks its wrap-up summary. The checks it left for the user stay with the quest.
 */
function questForScribe(quest: QuestmasterTask) {
  const done = quest as QuestmasterTask & { completedAt?: number; debriefTldr?: string };
  const recent = !!done.completedAt && Date.now() - done.completedAt < RECENT_WRAP_UP_MS;
  return {
    questId: quest.questId,
    title: quest.title,
    status: quest.status,
    ...(done.completedAt ? { completedAt: done.completedAt } : {}),
    ...(recent && done.debriefTldr ? { wrapUp: done.debriefTldr.slice(0, 800) } : {}),
  };
}

/** The thread a quest was started from, when the message that started it was written in one. */
function startedFromThread(quest: QuestmasterTask): string | undefined {
  const key = (quest as { relationships?: { startedFrom?: { threadKey?: string } } }).relationships?.startedFrom
    ?.threadKey;
  return key?.startsWith("topic:") ? key : undefined;
}

/** A Home line is one plain line, at most this long. */
const HOME_LINE_MAX = 140;

/** The lines a Scribe sends: `q-N` or thread (`t-N`) keys, each a short single line. */
function parseHomeLines(value: unknown): Array<{ key: string; text: string }> {
  if (!Array.isArray(value) || value.length === 0) throw new TopicStoreError("Send the lines.");
  return value.map((line) => {
    const written = typeof line?.key === "string" ? line.key.trim().toLowerCase() : "";
    // A thread is kept by its handle, whichever way it was written (`t-17`, `topic:<handle>`).
    const key = /^q-\d+$/.test(written) ? written : (normalizeTopicKey(written) ?? "");
    const text = typeof line?.text === "string" ? line.text.trim() : "";
    if (!/^(q-\d+|topic:[0-9a-f]{8})$/.test(key)) {
      throw new TopicStoreError(`"${written}" is not a quest (q-N) or thread (t-N).`);
    }
    if (!text || text.includes("\n")) throw new TopicStoreError(`The line for ${written} must be one line of text.`);
    if (text.length > HOME_LINE_MAX) {
      throw new TopicStoreError(`Keep the line for ${written} to ${HOME_LINE_MAX} characters (it has ${text.length}).`);
    }
    return { key, text };
  });
}
