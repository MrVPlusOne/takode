import { threadInteractionTimes } from "./topic-interaction.js";
import { topicIdOfViewKey } from "../shared/topic-thread-key.js";
import type { BrowserIncomingMessage } from "./session-types.js";
import type { QuestFeedbackEntry, QuestmasterTask } from "./quest-types.js";
import { leaderMessageThreadKey } from "../shared/leader-thread-response-routing.js";
import { isActualHumanUserMessage } from "./user-message-classification.js";
import { isRootAgentHistoryMessage } from "./root-agent-feed-message.js";
import { formatAnnotatedMessage } from "../shared/conversation-annotations.js";
import type { TopicEvent, TopicLeaderState } from "../shared/library-topics.js";
import type { TopicStore } from "./topic-store.js";
import type { LeaderThreadStatus } from "../shared/thread-status-marker.js";

/**
 * Library topics: the leaders' quests grouped by subject, with pages, and the leaders' threads.
 * Events (the leader's quests put under a topic or finished, the user's messages in those quests'
 * tabs, artifacts saved there) are recorded on their topics. Pages are no longer kept current: the
 * Scribes that wrote them were retired for the assistant (`assistant-service.ts`), so a page shows
 * what was last written.
 */

export interface TopicSessionLike {
  id: string;
  messageHistory: BrowserIncomingMessage[];
  state: {
    leaderThreadStatuses?: Record<string, LeaderThreadStatus>;
  };
}

export interface TopicLeaderInfo {
  sessionId: string;
  sessionNum: number | null;
  name: string;
  space: string;
  isOrchestrator: boolean;
  archived: boolean;
}

export interface TopicServiceDeps {
  getSession: (sessionId: string) => TopicSessionLike | undefined;
  getLeaderInfo: (sessionId: string) => TopicLeaderInfo | undefined;
  listLeaders: () => TopicLeaderInfo[];
  /** The leader whose herd a session is in, or the session itself when it is a leader. */
  leaderOf: (sessionId: string) => string | undefined;
  listQuests: () => Promise<QuestmasterTask[]>;
  /** Tells browsers the topics changed. */
  broadcastChanged: () => void;
  /** A file's modification time on the leader's machine (its pages' images load from there), or null when missing. */
  fileModifiedAt?: (leaderId: string, path: string) => Promise<number | null>;
  now?: () => number;
}

const EXCERPT_CHARS = 280;

/**
 * Local image files a page shows: `src` as the page writes it (a path, absolute or home-relative,
 * or the server's image URL for one, as plots often are) and the file's `path`.
 */
export function pageImages(page: string | null): Array<{ src: string; path: string }> {
  if (!page) return [];
  const images = new Map<string, string>();
  for (const match of page.matchAll(/!\[[^\]]*\]\(\s*<?([^)>\s]+)>?\s*\)/g)) {
    const src = match[1]!;
    const path = src.startsWith(FILE_LINK_IMAGE) ? fileLinkImagePath(src) : /^[~/]/.test(src) ? src : null;
    if (path && IMAGE_FILE.test(path)) images.set(src, path);
  }
  return [...images].map(([src, path]) => ({ src, path }));
}

const FILE_LINK_IMAGE = "/api/fs/file-link/image?";

/** The file an image URL of the server names, when it is an absolute or home-relative path. */
function fileLinkImagePath(src: string): string | null {
  const params = new URLSearchParams(src.slice(FILE_LINK_IMAGE.length).replace(/&amp;/g, "&"));
  const path = params.get("path");
  return path && params.get("isRelative") !== "1" && /^[~/]/.test(path) ? path : null;
}

const IMAGE_FILE = /\.(png|jpe?g|gif|webp|svg)$/i;

export class TopicService {
  private readonly now: () => number;
  /** Per leader: its threads' interaction times, as of a history length, extended as messages arrive. */
  private interactions = new Map<string, { length: number; times: Map<string, number> }>();

  constructor(
    readonly store: TopicStore,
    private readonly deps: TopicServiceDeps,
  ) {
    this.now = deps.now ?? Date.now;
  }

  /**
   * When the user and each of a leader's threads last dealt with each other (`threadInteractionTimes`),
   * read once and then only for new messages; a shorter history (a revert) is read again.
   */
  /** The leader's current thread statuses (Thread Waiting/Ready), by thread key. */
  threadStatuses(leaderId: string): Readonly<Record<string, LeaderThreadStatus>> | undefined {
    return this.deps.getSession(leaderId)?.state.leaderThreadStatuses;
  }

  interactionTimes(leaderId: string): ReadonlyMap<string, number> {
    const history = this.deps.getSession(leaderId)?.messageHistory ?? [];
    const cached = this.interactions.get(leaderId);
    const fresh = !cached || history.length < cached.length;
    const times = threadInteractionTimes(history, fresh ? 0 : cached.length, fresh ? new Map() : cached.times);
    this.interactions.set(leaderId, { length: history.length, times });
    return times;
  }

  // ─── Events ───────────────────────────────────────────────────────────────

  /**
   * Reads new messages of a leader: the user's messages in a quest tab or a topic's
   * own thread (its conversation) are events of that topic.
   */
  sessionSaved(sessionId: string): void {
    if (!this.store.loaded) return;
    if (!this.store.isLeaderEnabled(sessionId)) {
      // A leader that never had topics, a new one included, gets them now.
      void this.startTopics(sessionId);
      return;
    }
    const session = this.deps.getSession(sessionId);
    if (!session) return;
    const history = session.messageHistory;
    const start = Math.min(this.store.cursorFor(sessionId) ?? history.length, history.length);
    for (let index = start; index < history.length; index += 1) {
      const message = history[index];
      if (!message || !isRootAgentHistoryMessage(message)) continue;
      if (!isActualHumanUserMessage(message)) {
        // The leader writing in a thread (one it opened itself, say) is that thread's activity.
        if (message.type === "assistant") this.noteLeaderWroteInThread(message, sessionId);
        continue;
      }
      const threadKey = leaderMessageThreadKey(message as Parameters<typeof leaderMessageThreadKey>[0]);
      const handle = topicIdOfViewKey(threadKey);
      const topic = threadKey.startsWith("q-")
        ? this.store.topicOfQuest(threadKey)
        : handle
          ? this.store.resolveHandle(handle)
          : undefined;
      // A quest's thread under no topic yet: its messages become events when it is filed (`questFiled`).
      if (!topic) continue;
      this.store.addEvent(topic.id, this.messageEvent(message, index, sessionId, handle ? null : threadKey));
    }
    this.store.setCursor(sessionId, history.length);
    void this.store.flush();
  }

  /** The user's message in a thread as an event of its topic (`questId` for a quest's thread). */
  private messageEvent(message: BrowserIncomingMessage, index: number, sessionId: string, questId: string | null) {
    // A comment-only message has its words in its comments.
    const text = formatAnnotatedMessage(
      "content" in message && typeof message.content === "string" ? message.content : "",
      "annotations" in message ? message.annotations : undefined,
    );
    const at = (message as { timestamp?: unknown }).timestamp;
    return {
      at: typeof at === "number" ? at : this.now(),
      kind: "message" as const,
      leaderId: sessionId,
      ...(questId ? { questId } : {}),
      sessionId,
      messageIndex: index,
      text: excerpt(text),
    };
  }

  /**
   * A quest was put under a topic: the user's messages in its thread since it was created, which
   * were no topic's events while it had none, become events of its topic now.
   */
  questFiled(quest: { questId: string; createdAt?: number }, leaderId: string | undefined): void {
    if (!leaderId || !this.store.loaded || !this.store.isLeaderEnabled(leaderId)) return;
    const topic = this.store.topicOfQuest(quest.questId);
    const history = this.deps.getSession(leaderId)?.messageHistory;
    if (!topic || !history) return;
    const recorded = new Set(
      this.store
        .detail(topic.id)
        .events.filter((event) => event.kind === "message" && event.sessionId === leaderId)
        .map((event) => event.messageIndex),
    );
    // Later messages are read as they come (`sessionSaved`), now that the quest has a topic.
    const end = Math.min(this.store.cursorFor(leaderId) ?? history.length, history.length);
    const found: Array<ReturnType<TopicService["messageEvent"]>> = [];
    for (let index = end - 1; index >= 0; index -= 1) {
      const message = history[index];
      const at = (message as { timestamp?: unknown } | undefined)?.timestamp;
      if (typeof at === "number" && at < (quest.createdAt ?? 0)) break;
      if (!message || recorded.has(index) || !isRootAgentHistoryMessage(message) || !isActualHumanUserMessage(message))
        continue;
      if (leaderMessageThreadKey(message as Parameters<typeof leaderMessageThreadKey>[0]) !== quest.questId) continue;
      found.push(this.messageEvent(message, index, leaderId, quest.questId));
    }
    for (const event of found.reverse()) this.store.addEvent(topic.id, event);
    if (found.length) void this.store.flush();
  }

  private noteLeaderWroteInThread(message: unknown, sessionId: string): void {
    const handle = topicIdOfViewKey(leaderMessageThreadKey(message as Parameters<typeof leaderMessageThreadKey>[0]));
    const thread = handle ? this.store.resolveHandle(handle) : undefined;
    if (!thread?.thread || thread.thread.leaderId !== sessionId) return;
    const at = (message as { timestamp?: unknown }).timestamp;
    this.store.threadWritten(thread.id, typeof at === "number" ? at : this.now());
  }

  /** A quest of a leader changed: finishing one is an event; a new one may need a topic. */
  questChanged(quest: QuestmasterTask): void {
    if (!this.store.loaded) return;
    const leaderId = (quest as { leaderSessionId?: string }).leaderSessionId;
    if (!leaderId || !this.store.isLeaderEnabled(leaderId)) return;
    const topic = this.store.topicOfQuest(quest.questId);
    if (!topic) return;
    this.noteResolutions(topic.id, leaderId, quest);
    if (quest.status !== "done") return;
    // A reopened quest finishes again (each landing completes it): every completion is news, so
    // only an event recorded since this completion counts as already told.
    const completedAt = (quest as { completedAt?: number }).completedAt ?? 0;
    const already = topic.events.some(
      (event) => event.kind === "quest_done" && event.questId === quest.questId && event.at >= completedAt,
    );
    if (already) return;
    const wrapUp = (quest as { debriefTldr?: string }).debriefTldr?.trim();
    this.event(topic.id, leaderId, {
      at: this.now(),
      kind: "quest_done",
      questId: quest.questId,
      // The wrap-up says what changed and whether it is live.
      text: excerpt([quest.title, wrapUp].filter(Boolean).join(" · "), 900),
    });
  }

  /**
   * A note the user or the leader added to the quest is news for where the topic stands: it is how
   * a page hears that something was resolved wherever the user said so. Phase write-ups by
   * workers are not (finishing the quest reports its wrap-up), and neither are ticked review
   * checks, which stay with the quest. The first look at a quest only records where it stands.
   */
  private noteResolutions(topicId: string, leaderId: string, quest: QuestmasterTask): void {
    const checks = (quest as { verificationItems?: Array<{ text: string; checked: boolean }> }).verificationItems ?? [];
    const feedback = (quest as { feedback?: QuestFeedbackEntry[] }).feedback ?? [];
    const checked = checks.filter((item) => item.checked).map((item) => item.text);
    const mark = this.store.questMark(quest.questId);
    this.store.setQuestMark(quest.questId, { checked, feedback: feedback.length });
    if (!mark) return;
    for (const entry of feedback.slice(mark.feedback)) {
      const byLeader = entry.author === "human" || entry.authorSessionId === leaderId;
      const plainNote = !entry.kind || entry.kind === "comment";
      if (!byLeader || !plainNote || entry.deletedAt) continue;
      // The leader often records the user's words on the quest: the topic has them as a message.
      if (this.repeatsMessage(topicId, entry.text)) continue;
      this.event(topicId, leaderId, {
        at: entry.ts ?? this.now(),
        kind: "note",
        questId: quest.questId,
        text: excerpt(entry.text),
      });
    }
  }

  /** A note that quotes a message of the user's the topic already has as an event (its start, in a recent message). */
  private repeatsMessage(topicId: string, note: string): boolean {
    const since = this.now() - 24 * 60 * 60_000;
    const text = normalizeQuote(note);
    return this.store
      .detail(topicId)
      .events.some(
        (event) =>
          event.kind === "message" &&
          event.at >= since &&
          !!event.text &&
          normalizeQuote(event.text).length >= 20 &&
          text.includes(normalizeQuote(event.text).slice(0, 80)),
      );
  }

  /** A new artifact version saved in a quest's tab or a topic's thread is an event for that topic. */
  artifactSaved(input: { sessionId: string; threadKey: string; title: string; kind: string; version: number }): void {
    if (!this.store.loaded) return;
    const handle = topicIdOfViewKey(input.threadKey);
    const topic = input.threadKey.startsWith("q-")
      ? this.store.topicOfQuest(input.threadKey)
      : handle
        ? this.store.resolveHandle(handle)
        : undefined;
    const leaderId = this.deps.leaderOf(input.sessionId);
    if (!topic || !leaderId || !this.store.isLeaderEnabled(leaderId)) return;
    this.event(topic.id, leaderId, {
      at: this.now(),
      kind: "artifact",
      ...(handle ? {} : { questId: input.threadKey }),
      sessionId: input.sessionId,
      text: `${input.kind} "${input.title}"${input.version > 1 ? ` v${input.version}` : ""}`,
    });
  }

  /**
   * The user's requests for a topic's page changed: recorded as an event of the topic.
   */
  setPageRequests(topicId: string, leaderId: string, text: string, byScribe = false): string {
    const saved = this.store.setTopicInstructions(topicId, text);
    this.event(topicId, leaderId, {
      at: this.now(),
      kind: "page_request",
      ...(byScribe ? { byScribe: true } : {}),
      text: saved
        ? `the user's requests for this page are now: "${excerpt(saved, 900)}"`
        : "the user cleared their requests for this page",
    });
    return saved;
  }

  /** The quest or thread a thread became part of (it became a quest's thread or joined another), or null. */
  threadPartOf(threadKey: string): string | null {
    const thread = this.store.thread(threadKey)?.thread;
    return thread?.quest ?? thread?.joinedInto ?? null;
  }

  /** Records an event of a leader's work on a topic. */
  event(topicId: string, leaderId: string, event: TopicEvent): void {
    this.store.addEvent(topicId, { ...event, leaderId });
    void this.store.flush();
    this.deps.broadcastChanged();
  }

  /**
   * Every leader has topics. At startup, each leader that hasn't started them yet (a new leader,
   * or one from an install that had topics off) starts them now.
   */
  async startLeaderTopics(): Promise<void> {
    if (!this.store.loaded) return;
    for (const leader of this.deps.listLeaders()) await this.startTopics(leader.sessionId);
    await this.store.flush();
    this.deps.broadcastChanged();
  }

  /**
   * Starts topics for a leader that hasn't got them. From its next message on, its work becomes
   * events.
   */
  private async startTopics(sessionId: string): Promise<void> {
    if (this.store.isLeaderEnabled(sessionId)) return;
    const leader = this.deps.getLeaderInfo(sessionId);
    if (!leader?.isOrchestrator || leader.archived) return;
    this.store.enableLeader(sessionId);
    const session = this.deps.getSession(sessionId);
    if (session) this.store.setCursor(sessionId, session.messageHistory.length);
    await this.store.flush();
    this.deps.broadcastChanged();
  }

  /** Each image a topic's page shows, by the page's own `src`, with its file's modification time. */
  async checkPictures(topicId: string): Promise<Record<string, number>> {
    const images = pageImages(this.store.detail(topicId).page);
    const paths = [...new Set(images.map((image) => image.path))];
    const leaderId = this.store.pageWriter(topicId);
    const { fileModifiedAt } = this.deps;
    if (!paths.length || !leaderId || !fileModifiedAt) return {};
    const stats: Record<string, number | null> = {};
    for (const path of paths) stats[path] = await fileModifiedAt(leaderId, path).catch(() => null);
    return Object.fromEntries(
      images.flatMap(({ src, path }) => (stats[path] == null ? [] : [[src, stats[path]] as [string, number]])),
    );
  }

  async leaderStates(): Promise<TopicLeaderState[]> {
    const quests = await this.deps.listQuests();
    const counts = new Map<string, number>();
    for (const quest of quests) {
      const leaderId = (quest as { leaderSessionId?: string }).leaderSessionId;
      if (leaderId) counts.set(leaderId, (counts.get(leaderId) ?? 0) + 1);
    }
    return this.deps
      .listLeaders()
      .filter((leader) => !leader.archived)
      .map((leader) => {
        const enabled = this.store.isLeaderEnabled(leader.sessionId);
        const questCount = counts.get(leader.sessionId) ?? 0;
        return {
          sessionId: leader.sessionId,
          sessionNum: leader.sessionNum,
          name: leader.name,
          space: leader.space,
          enabled,
          questCount,
        };
      });
  }
}

/** Text compared for the quote check: no markdown, quotes or dashes of different shapes, or spacing. */
function normalizeQuote(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function excerpt(text: string, limit = EXCERPT_CHARS): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > limit ? `${clean.slice(0, limit - 1).trimEnd()}…` : clean;
}
