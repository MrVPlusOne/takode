import { threadInteractionTimes } from "./topic-interaction.js";
import { questsOfThread } from "./thread-requests.js";
import { threadAddress, topicIdOfViewKey } from "../shared/topic-thread-key.js";
import type { BoardRow, BrowserIncomingMessage, SessionNotification } from "./session-types.js";
import type { LeaderYourMove } from "./bridge/your-move.js";
import type { AttentionTriage } from "../shared/attention-triage.js";
import { headAndTail, historyMessageText } from "./history-text.js";
import { scribeLabelAsks } from "./scribe-attention.js";
import { labelsLeft } from "./bridge/attention-triage.js";
import type { QuestFeedbackEntry, QuestmasterTask } from "./quest-types.js";
import { leaderMessageThreadKey } from "../shared/leader-thread-response-routing.js";
import { isActualHumanUserMessage } from "./user-message-classification.js";
import { isRootAgentHistoryMessage } from "./root-agent-feed-message.js";
import { formatAnnotatedMessage } from "../shared/conversation-annotations.js";
import {
  TOPIC_COUNT_TARGET,
  type TopicEvent,
  type TopicLeaderState,
  type ScribeActivity,
  type ScribeOverview,
  type ThreadSummary,
} from "../shared/library-topics.js";
import type { PendingResult, TopicStore } from "./topic-store.js";
import type { LeaderThreadStatus } from "../shared/thread-status-marker.js";
import type { RideAlongNotes } from "./herd-event-dispatcher.js";
import {
  initializationMessage,
  leaderNotice,
  reminderMessage,
  retryMessage,
  failureNotice,
  looseEndsNotice,
  yourMoveClearedNotice,
  putOffForUserNotice,
  threadJoinedNotice,
  threadUnjoinedNotice,
  updateMessage,
  type UpdateContent,
} from "./scribe-messages.js";

/**
 * Keeps topic pages current with one Scribe per leader: a worker in that
 * leader's herd, running continuously like any worker. Events (the leader's quests put under a
 * topic or finished, the user's messages in those quests' tabs, artifacts saved there, changes
 * the user undid) are recorded on their topics. Whenever its Scribe is
 * idle, Takode sends it one message with everything that changed for its leader since the last
 * one; while it works, new events wait for its turn to end. If it stops with work of a message
 * left, it gets one reminder, and then its leader is told. Topics stay shared across the session
 * space, so pages can hold several leaders' work. The user can pause a Scribe.
 */

export interface TopicSessionLike {
  id: string;
  messageHistory: BrowserIncomingMessage[];
  notifications?: SessionNotification[];
  state: {
    treeGroupId?: string | null;
    isGenerating?: boolean;
    leaderThreadStatuses?: Record<string, LeaderThreadStatus>;
    leaderYourMove?: Record<string, LeaderYourMove>;
    leaderTriage?: Record<string, AttentionTriage>;
  };
  /** The leader's work board, by quest. */
  board?: Map<string, BoardRow>;
}

export interface TopicLeaderInfo {
  sessionId: string;
  sessionNum: number | null;
  name: string;
  space: string;
  isOrchestrator: boolean;
  archived: boolean;
  /** The leader's backend; its Scribe uses the same one unless Settings name another. */
  backendType?: string;
  /** The remote host the leader runs on; its Scribe runs there too. Unset: the coordinator's machine. */
  hostId?: string;
}

export interface TopicServiceDeps {
  getSession: (sessionId: string) => TopicSessionLike | undefined;
  getLeaderInfo: (sessionId: string) => TopicLeaderInfo | undefined;
  listLeaders: () => TopicLeaderInfo[];
  sessionNum: (sessionId: string) => number | null;
  /** The leader whose herd a session is in, or the session itself when it is a leader. */
  leaderOf: (sessionId: string) => string | undefined;
  listQuests: () => Promise<QuestmasterTask[]>;
  /** Sends text to a session as an injected message; false when it could not be delivered. */
  inject: (sessionId: string, text: string) => boolean;
  /** Starts a leader's Scribe as a worker in its herd; returns its session ID. */
  createScribe: (leader: TopicLeaderInfo) => Promise<string>;
  isScribeAlive: (sessionId: string) => boolean;
  /** The remote host a session runs on, or undefined on the coordinator's machine. */
  hostOf: (sessionId: string) => string | undefined;
  /** Whether the Scribe is working on a turn now. */
  isScribeBusy: (sessionId: string) => boolean;
  /** Whether the Scribe's backend process is running (not stopped, exited or still starting). */
  isScribeRunning: (sessionId: string) => boolean;
  /** Restarts a Scribe's process; its conversation continues. */
  relaunchScribe: (sessionId: string) => Promise<unknown>;
  /** Archives a Scribe (replaced, or of a retired design). */
  retireScribe: (sessionId: string) => Promise<void>;
  /** Tells a leader something about its Scribe that needs it. */
  notifyLeader: (leaderId: string, text: string) => void;
  /** The text of a message by session number and history index, or null when it can't be read. */
  messageText: (sessionNum: number, index: number) => string | null;
  /** Tells browsers the topics changed. */
  broadcastChanged: () => void;
  /** A file's modification time on the leader's machine (its pages' images load from there), or null when missing. */
  fileModifiedAt?: (leaderId: string, path: string) => Promise<number | null>;
  /** The images in a folder on the leader's machine, with paths written the way the folder was. */
  listImages?: (leaderId: string, folder: string) => Promise<Array<{ path: string; mtimeMs: number }>>;
  /** Whether the assistant order setting is on: Scribes then label what waits on the user. Off when absent. */
  assistantOrder?: () => boolean;
  now?: () => number;
}

/** A message whose turn never ended stops blocking the next one after this long. */
const STALE_DELIVERY_MS = 15 * 60_000;
/** Initialization sorts the leader's quests of this window. */
const RECENT_WINDOW_MS = 30 * 24 * 60 * 60_000;
/** Quiet topics listed for the Scribe to consider merging. */
const MAX_CONSOLIDATION_CANDIDATES = 12;
/** A new thread may continue one of the leader's threads active this recently (or one of its quests). */
const JOIN_CANDIDATE_WINDOW_MS = 14 * 24 * 60 * 60_000;
const MAX_JOIN_CANDIDATES = 15;
const EXCERPT_CHARS = 280;
/** How much of the user's request a new result lists, for judging whether it is the user's move. */
const REQUEST_CHARS = 240;

/** The page format the brief describes; Scribes whose pages are older are asked once to rewrite them. */
export const PAGE_FORMAT = 9;

export type DeliveryResult = "sent" | "nothing" | "waiting" | "paused" | "busy" | "off";

/**
 * How urgent an event kind is for its Scribe (see `TopicService.schedule`): "label" (a new question
 * or a second Not now) and "result" (a new answer, report or finished quest) differ from "leader"
 * only while the assistant order is on.
 */
type EventTiming = "ride" | "user" | "leader" | "result" | "label" | "now";

/** The user's own page actions ride along; their other actions and the leader's activity are scheduled. */
/**
 * Local image files a page shows: `src` as the page writes it (a path, absolute or home-relative,
 * or the server's image URL for one, as Scribes often write plots) and the file's `path`.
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

function clockOf(ms: number): string {
  return new Date(ms).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function eventTiming(kind: TopicEvent["kind"]): EventTiming {
  // A saved artifact or a note on a quest rarely changes a page by itself: they go with the next
  // message rather than waking the Scribe (a note often repeats a message of the user's anyway).
  if (kind === "now_done" || kind === "artifact" || kind === "note") return "ride";
  // New requests for a page are the user asking for that page now: it shouldn't wait for a pause.
  if (kind === "page_request") return "now";
  if (kind === "message" || kind === "undone") return "user";
  return "leader";
}

/** A burst of events waits for a pause this long before it goes, so a burst is one message. */
const DEBOUNCE_MS = 3 * 60_000;
/**
 * How much of a new result's text goes to the Scribe: its beginning says what was found, and its
 * end is where leaders hand the next step to the user ("Scaling it up is your call"). The end is
 * longer because a draft for the user often follows that step (one sat 870 characters from the end).
 */
const RESULT_HEAD_CHARS = 400;
const RESULT_TAIL_CHARS = 1000;
/** No waiting event waits longer than this. */
const MAX_WAIT_MS = 10 * 60_000;
/**
 * With the assistant order on, a new result goes this long after the first result waiting, so a
 * report and the answer that points at it are judged together; later ones never push it back.
 */
const RESULT_WINDOW_MS = 30_000;
/** The user's messages to other leaders go to a Scribe from this far back, the first time. */
const ELSEWHERE_FIRST_MS = 24 * 60 * 60_000;
/** At most this many of them go with one message, newest kept. */
const ELSEWHERE_MAX = 12;
/** A Scribe's loose-ends messages to its leader: messages a day, lines each, characters a line. */
const LOOSE_ENDS_PER_DAY = 3;
const LOOSE_ENDS_LINES_MAX = 5;
const LOOSE_END_MAX = 160;
/**
 * A Scribe's notes for its leader (loose ends, joins) wait for the leader's next herd delivery; when
 * none comes this long, they go on their own.
 */
const NOTES_WAIT_MAX_MS = 2 * 60 * 60_000;

/** After a Scribe's turn fails, its next message waits this long, doubling with each failure in a row. */
const FAILURE_BACKOFF_MS = 30_000;
/** The longest wait: while its turns keep failing, a Scribe is tried this often. */
const MAX_FAILURE_BACKOFF_MS = 30 * 60_000;
/** Failed turns in a row after which the leader is told, once until a turn finishes. */
const FAILURES_BEFORE_NOTICE = 3;

/** A message the Scribe got and has not finished a turn on yet. */
interface Delivery {
  /** When it, or its reminder or resend, last went: a turn that never ends stops blocking after a while. */
  sentAt: number;
  /** When the message first went. Work done since counts toward it, also work done before a reminder. */
  askedAt: number;
  purpose: "initialize" | "update";
  /** The message, sent again when the turn that took it was interrupted or failed. */
  text: string;
  /** It asked the Scribe to rewrite every page in the current format. */
  rewrite: boolean;
  /** Events up to this sequence number were in it. */
  throughSeq: number;
  topics: string[];
  reminded: boolean;
  /** New threads it asked the Scribe to name. */
  unnamed?: string[];
  /** What it asked the Scribe to label (refs), with the assistant order on. */
  labels?: string[];
}

/** How a Scribe's turn ended: an interrupted or failed turn did not do what it was asked. */
export interface ScribeTurnOutcome {
  unfinished: boolean;
}

export class TopicService {
  /** Per leader: the message its Scribe is working on, until a turn of the Scribe ends. */
  private awaiting = new Map<string, Delivery>();
  /** Notes waiting for each leader's next herd delivery, and the timer that sends them anyway. */
  private notes = new Map<string, { blocks: string[]; timer: ReturnType<typeof setTimeout> }>();
  /** Per leader: topics the user asked to have updated now, sent with the next message. */
  private forced = new Map<string, Set<string>>();
  /** Per leader: topics whose page the user has open, whose events go with the next message even if they only ride. */
  private viewed = new Map<string, Set<string>>();
  /** Per leader: when each item waiting on the user was last listed for a label (`scribeLabelAsks`). */
  private labelAsked = new Map<string, Map<string, number>>();
  /** Leaders whose waiting items wake their Scribe once, unlabelled threads too (`labelBacklog`). */
  private backlog = new Set<string>();
  /**
   * Per leader: the message its Scribe stopped on again after a reminder (shown in its status), until
   * a later finished turn leaves nothing of it or a new message goes.
   */
  private stalled = new Map<string, Delivery>();
  /**
   * Per leader whose Scribe's last turns failed: how many in a row, when it is tried again, the
   * message to send again then, and whether the leader was told. Without a wait, a Scribe whose
   * backend fails at once would be sent its message again and again.
   */
  private failing = new Map<string, { count: number; retryAt: number; resend?: Delivery; told: boolean }>();
  private retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Scribes to restart when their turn ends, so a changed context limit applies (`restartScribes`). */
  private restartWhenIdle = new Set<string>();
  /** Per leader: when its waiting events are due to go, and when the first of them came. */
  private dueAt = new Map<string, number>();
  private firstPendingAt = new Map<string, number>();
  /** Per leader, with the assistant order on: its work as last seen (`workChanged`). */
  private boardLinks = new Map<string, string>();
  /** Per leader, with the assistant order on: when the first result waiting came (`RESULT_WINDOW_MS`). */
  private firstResultAt = new Map<string, number>();
  private dueTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Per leader: deliveries run one at a time, so two events never send two messages. */
  private chains = new Map<string, Promise<unknown>>();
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
    let recorded = false;
    // With the assistant order on, the user's message may change an open question's next step, and
    // changed work what a label depends on: either has the Scribe look again with its next message.
    let relabel = this.workChanged(sessionId, session);
    for (let index = start; index < history.length; index += 1) {
      const message = history[index];
      if (!message || !isRootAgentHistoryMessage(message)) continue;
      if (!isActualHumanUserMessage(message)) {
        // The leader writing in a thread (one it opened itself, say) is that thread's activity.
        if (message.type === "assistant") this.noteLeaderWroteInThread(message, sessionId);
        continue;
      }
      relabel = true;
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
      recorded = true;
    }
    this.store.setCursor(sessionId, history.length);
    void this.store.flush();
    if (!recorded) {
      if (relabel && this.deps.assistantOrder?.()) this.schedule(sessionId, "user");
      return;
    }
    // A thread the user just started goes to the Scribe at once, to be named while the leader
    // answers (Jiayi, Nov 1), instead of waiting out the usual pause; other news waits for it.
    if (this.store.threadsToName(sessionId).length) this.changed(sessionId);
    else this.schedule(sessionId, "user");
  }

  /**
   * Whether the leader's work changed since its last save seen here, with the assistant order on:
   * its board's links (what each row waits for, its questions to the user, its phase) or which
   * threads it marked Waiting. A label can depend on them (a paused quest, a not-yet that waits on
   * work). The first look only records them.
   */
  private workChanged(leaderId: string, session: TopicSessionLike): boolean {
    if (!this.deps.assistantOrder?.()) return false;
    const rows = session.board;
    const board = rows?.values
      ? [...rows.values()].map((row) =>
          [
            row.questId,
            row.status,
            row.waitFor?.join(","),
            row.waitForInput?.join(","),
            row.openQuestions?.join(","),
          ].join("|"),
        )
      : [];
    const waiting = Object.entries(session.state.leaderThreadStatuses ?? {})
      .filter(([, status]) => status.kind === "waiting")
      .map(([key]) => `waiting ${key}`);
    const links = [...board, ...waiting].sort().join("\n");
    const before = this.boardLinks.get(leaderId);
    this.boardLinks.set(leaderId, links);
    return before !== undefined && before !== links;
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
   * were no topic's events while it had none, become events of its topic now. Filing can wait for
   * the Scribe's next message, so without this a decision made meanwhile would never reach the page.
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
    if (!topic) {
      // Finished or not, a quest under no topic is filed with the Scribe's next message.
      this.changed(leaderId);
      return;
    }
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
      // The wrap-up says what changed and whether it is live. The page's quest log lists it by
      // itself; what it settles or leaves open is the Scribe's.
      text: excerpt([quest.title, wrapUp].filter(Boolean).join(" · "), 900),
    });
  }

  /**
   * A note the user or the leader added to the quest is news for where the topic stands: it is how
   * the Scribe hears that something was resolved wherever the user said so. Phase write-ups by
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
      // The leader often records the user's words on the quest: the Scribe has them as a message.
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
   * The user's requests for a topic's page changed: the leader's Scribe hears about it, unless it
   * saved them itself.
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

  /** Update now: the topic goes to the leader's Scribe with its next message, paused or not. */
  requestUpdate(leaderId: string, topicId: string): Promise<DeliveryResult> {
    const forced = this.forced.get(leaderId) ?? new Set<string>();
    forced.add(topicId);
    this.forced.set(leaderId, forced);
    return this.deliver(leaderId);
  }

  /**
   * The Scribe tells its leader about loose ends it noticed: requests with no answer or quest,
   * promises not followed through, the same ask sent to two leaders. One short line each, a few
   * messages a day at most; the leader decides what to do. Returns false when today's are used up.
   */
  tellLeader(leaderId: string, lines: readonly string[]): boolean {
    const clean = lines
      .map((line) =>
        line
          .replace(/^\s*[-*]\s+/, "")
          .replace(/\s+/g, " ")
          .trim(),
      )
      .filter(Boolean);
    if (!clean.length) throw new Error("Say what the loose ends are, one per line.");
    if (clean.length > LOOSE_ENDS_LINES_MAX)
      throw new Error(`At most ${LOOSE_ENDS_LINES_MAX} loose ends at a time: send the ones that matter most.`);
    const long = clean.find((line) => line.length > LOOSE_END_MAX);
    if (long) throw new Error(`Keep each to one line (${LOOSE_END_MAX} characters at most): "${long.slice(0, 60)}…"`);
    if (!this.store.countLooseEnds(leaderId, LOOSE_ENDS_PER_DAY)) return false;
    this.noteForLeader(
      leaderId,
      looseEndsNotice(this.deps.sessionNum(this.store.scribeSession(leaderId) ?? ""), clean),
    );
    return true;
  }

  /**
   * Another agent cleared one of the leader's Your move marks (on the user's word or clear evidence):
   * the leader hears with its next delivery.
   */
  noteYourMoveCleared(leaderId: string, cleared: Parameters<typeof yourMoveClearedNotice>[0]): void {
    this.noteForLeader(leaderId, yourMoveClearedNotice(cleared));
  }

  /** Another leader put one of this leader's items off for the user: the leader hears with its next delivery. */
  notePutOffForUser(leaderId: string, putOff: Parameters<typeof putOffForUserNotice>[0]): void {
    this.noteForLeader(leaderId, putOffForUserNotice(putOff));
  }

  /**
   * When the message the leader's Scribe is working from was first sent: its labels judge the results
   * it listed, not ones that arrived since, also when a reminder or the same message again follows.
   * Undefined while it works from none.
   */
  scribeMessageSentAt(leaderId: string): number | undefined {
    return this.awaiting.get(leaderId)?.askedAt;
  }

  /** The leader's Scribe joined a thread onto an earlier conversation: the leader hears with its next delivery. */
  noteThreadJoined(
    leaderId: string,
    joined: { thread: string; into: string; summary: ThreadSummary; movedFrom?: string },
  ): void {
    const intoName = joined.into.startsWith("q-") ? undefined : this.store.thread(joined.into)?.name;
    this.noteForLeader(
      leaderId,
      threadJoinedNotice(
        this.deps.sessionNum(this.store.scribeSession(leaderId) ?? ""),
        { key: joined.thread, name: joined.summary.name },
        { key: joined.into, name: intoName },
        joined.movedFrom,
      ),
    );
  }

  /**
   * A join was undone, by the user (the marker's Undo) or by the Scribe that made it (`reason`):
   * the leader hears with its next delivery.
   */
  noteThreadUnjoined(leaderId: string, thread: ThreadSummary & { from?: string }, scribe?: { reason: string }): void {
    this.noteForLeader(
      leaderId,
      threadUnjoinedNotice(
        { key: thread.key, name: thread.name },
        thread.from ? threadAddress(thread.from) : "it",
        scribe
          ? { scribeNum: this.deps.sessionNum(this.store.scribeSession(leaderId) ?? ""), reason: scribe.reason }
          : undefined,
      ),
    );
  }

  /**
   * What a Scribe has for its leader that isn't urgent waits for the leader's next herd delivery and
   * rides along with it (`rideAlongNotes`), like a worker's quiet turn; when none comes within
   * NOTES_WAIT_MAX_MS, it goes on its own. Kept in memory: a restart drops notes still waiting.
   */
  private noteForLeader(leaderId: string, text: string): void {
    const waiting = this.notes.get(leaderId);
    if (waiting) {
      waiting.blocks.push(text);
      return;
    }
    const timer = setTimeout(() => {
      const blocks = this.notes.get(leaderId)?.blocks;
      this.notes.delete(leaderId);
      if (blocks?.length) this.deps.notifyLeader(leaderId, blocks.join("\n\n"));
    }, NOTES_WAIT_MAX_MS);
    timer.unref?.();
    this.notes.set(leaderId, { blocks: [text], timer });
  }

  /** The leaders' waiting notes, for the herd dispatcher to add to their next delivery. */
  rideAlongNotes(): RideAlongNotes {
    return {
      take: (leaderId) => {
        const waiting = this.notes.get(leaderId);
        if (!waiting) return null;
        clearTimeout(waiting.timer);
        this.notes.delete(leaderId);
        return waiting.blocks.join("\n\n");
      },
      restore: (leaderId, text) => this.noteForLeader(leaderId, text),
    };
  }

  /** The quest or thread a thread became part of (it became a quest's thread or joined another), or null. */
  threadPartOf(threadKey: string): string | null {
    const thread = this.store.thread(threadKey)?.thread;
    return thread?.quest ?? thread?.joinedInto ?? null;
  }

  /** The user undid a tidying change: the Scribes of the space hear about it, after a short pause. */
  undone(space: string): void {
    for (const leader of this.enabledLeadersIn(space)) this.schedule(leader, "user");
  }

  /**
   * A new unread result (answer, report, finished quest) in one of a leader's threads: its Scribe
   * rewrites that thread's news line to say what the result is about (Jiayi, Nov 3), with its next
   * message, as promptly as other news from the leader.
   */
  resultArrived(result: {
    leaderId: string;
    threadKey: string;
    kind: string;
    text: string;
    answerTo?: string[];
  }): void {
    if (!this.store.loaded || !this.store.isLeaderEnabled(result.leaderId)) return;
    const key = result.threadKey.trim().toLowerCase();
    if (!/^q-\d+$/.test(key) && !topicIdOfViewKey(key)) return;
    const request = this.requestText(result.leaderId, result.answerTo ?? []);
    this.store.noteResult(result.leaderId, key, {
      kind: result.kind,
      text: headAndTail(result.text, RESULT_HEAD_CHARS, RESULT_TAIL_CHARS),
      ...(request ? { request } : {}),
    });
    void this.store.flush();
    this.schedule(result.leaderId, "result");
  }

  /**
   * The user's request an answer answers, with its link, so the Scribe can tell whether the result
   * leaves the next step to the user ("research first, then we brainstorm"). Undefined when unknown.
   */
  private requestText(leaderId: string, answerTo: readonly string[]): string | undefined {
    if (answerTo.length === 0) return undefined;
    const wanted = new Set(answerTo);
    const history = this.deps.getSession(leaderId)?.messageHistory ?? [];
    const num = this.deps.sessionNum(leaderId);
    for (let index = history.length - 1; index >= 0; index -= 1) {
      const message = history[index] as BrowserIncomingMessage & { leaderUserMessageId?: string };
      if (message?.type !== "user_message" || !message.leaderUserMessageId || !wanted.has(message.leaderUserMessageId))
        continue;
      const link = num !== null ? ` ([message](session:${num}:${index}))` : "";
      return `"${excerpt(historyMessageText(message), REQUEST_CHARS)}"${link}`;
    }
    return undefined;
  }

  /**
   * The leader asked the user a question, or the user put an item off a second time: its Scribe
   * labels what answering takes, or whether the step can be made smaller, at once, for the order of
   * the Needs attention list.
   */
  labelNow(leaderId: string): void {
    if (!this.deps.assistantOrder?.()) return;
    if (this.store.loaded && this.store.isLeaderEnabled(leaderId)) this.schedule(leaderId, "label");
  }

  /**
   * The assistant order was turned on, or the server started with it on: every leader's Scribe is
   * woken once with everything of its leader that waits on the user without a label. Otherwise only
   * new questions wake a Scribe and unlabelled threads ride along with its next message, so a quiet
   * leader's backlog would stay unsorted until that leader has news. Paced like a new result, which
   * also leaves Scribes restarting for the new brief time to come back.
   */
  labelBacklog(): void {
    if (!this.deps.assistantOrder?.() || !this.store.loaded) return;
    for (const leader of this.deps.listLeaders()) {
      if (leader.archived || !this.store.isLeaderEnabled(leader.sessionId)) continue;
      this.backlog.add(leader.sessionId);
      this.schedule(leader.sessionId, "result");
    }
  }

  /** The leader filed a quest under a topic: its Scribe hears about it promptly. */
  leaderActivity(leaderId: string): void {
    this.schedule(leaderId, "leader");
  }

  /**
   * The user read the last unread answer in one of a leader's threads: it settles. The leader's
   * Scribe then checks whether it continues an earlier conversation (where its request went is known
   * now), and files one under no topic where it plainly belongs.
   */
  threadRead(leaderId: string, threadKey: string): void {
    if (!this.store.thread(threadKey)) return;
    const settled = this.store.settleThread(threadKey);
    void this.store.flush();
    this.deps.broadcastChanged();
    if (!this.store.isLeaderEnabled(leaderId)) return;
    if (settled || this.store.threadsToCheckForJoin(leaderId).length) void this.deliver(leaderId);
  }

  /** Something the leader's Scribe should hear about changed (instructions, a resume, a filing). */
  changed(leaderId: string): void {
    if (this.store.isLeaderEnabled(leaderId)) void this.deliver(leaderId);
  }

  /** Records an event for a leader's Scribe and schedules it by how urgent its kind is. */
  event(topicId: string, leaderId: string, event: TopicEvent): void {
    this.store.addEvent(topicId, { ...event, leaderId });
    void this.store.flush();
    this.deps.broadcastChanged();
    // The Scribe's own doing is no news to it (`deliverNow` leaves it out): nothing to wake it for.
    if (!event.byScribe) this.schedule(leaderId, eventTiming(event.kind));
  }

  /**
   * The events of a topic its leader's Scribe gets and hasn't put on the page yet: what the page
   * counts as new. Events of other leaders are their Scribes' (those of another space, none's),
   * and a Scribe's own filing or tidying is never sent to it.
   */
  waitingEvents(topicId: string, leaderId: string): TopicEvent[] {
    const space = this.deps.getLeaderInfo(leaderId)?.space;
    if (space && this.store.resolve(topicId)?.space !== space) return [];
    return this.store
      .pendingEvents(topicId, leaderId)
      .filter((event) => event.leaderId === leaderId && !event.byScribe && event.kind !== "now_done");
  }

  /**
   * The user has a topic's page open in the leader's panel (it asks for the page every 20 seconds
   * while shown): its events not sent yet go at most DEBOUNCE_MS after the oldest of them, rather
   * than waiting for a burst to pause or, for events that only ride along, for the next message.
   * Still at most one message every few minutes, so an open page costs little more.
   */
  pageViewed(leaderId: string, topicId: string): void {
    if (!this.store.isLeaderEnabled(leaderId)) return;
    const since = this.store.deliveredSeq(leaderId);
    const unsent = this.waitingEvents(topicId, leaderId).filter((event) => (event.seq ?? 0) > since);
    if (!unsent.length) return;
    const viewed = this.viewed.get(leaderId) ?? new Set<string>();
    viewed.add(topicId);
    this.viewed.set(leaderId, viewed);
    const oldest = Math.min(...unsent.map((event) => event.at));
    this.setDue(leaderId, Math.max(this.now(), oldest + DEBOUNCE_MS), false);
  }

  /**
   * Where the leader's Scribe is with a topic's page, for the page: working on it now, or when its
   * waiting events go (null when none wait, or the Scribe is paused).
   */
  pageUpdate(leaderId: string, topicId: string): { updating: boolean; dueAt: number | null } {
    const scribe = this.store.scribeSession(leaderId);
    const delivery = this.awaiting.get(leaderId);
    const name = this.store.resolve(topicId)?.name;
    const updating =
      !!scribe &&
      !!delivery &&
      this.isWorking(leaderId, scribe) &&
      (delivery.rewrite || (!!name && delivery.topics.includes(name)));
    const due = this.dueAt.get(leaderId);
    const waiting = due !== undefined && !this.store.isScribePaused(leaderId);
    // After failed turns, nothing goes before the retry.
    const at = Math.max(due ?? 0, this.failing.get(leaderId)?.retryAt ?? 0);
    return { updating, dueAt: waiting && this.waitingEvents(topicId, leaderId).length ? at : null };
  }

  /**
   * When new events go to the Scribe. Events that rarely change a page ("ride") wait for the next
   * message, and new requests for a page go at once. The others, the user's and the leader's alike,
   * wait for a pause of DEBOUNCE_MS, so a burst becomes one message; none waits longer than MAX_WAIT_MS.
   *
   * With the assistant order on, the user may be looking at the list the labels sort, so each kind
   * has its own deadline and the earliest wins; a later event never pushes it back: a new question or
   * a second Not now goes at once, a new result RESULT_WINDOW_MS after the first result waiting, and
   * everything else with the next message, MAX_WAIT_MS after the first of it at most. A Scribe's turn
   * takes seconds; the wait was what made labels slow.
   */
  private schedule(leaderId: string, timing: EventTiming): void {
    if (timing === "ride" || !this.store.isLeaderEnabled(leaderId)) return;
    const now = this.now();
    if (timing === "now") return this.setDue(leaderId, now, false);
    if (this.deps.assistantOrder?.()) return this.scheduleByDeadline(leaderId, timing, now);
    const first = this.firstPendingAt.get(leaderId) ?? now;
    this.firstPendingAt.set(leaderId, first);
    this.setDue(leaderId, Math.min(now + DEBOUNCE_MS, first + MAX_WAIT_MS), true);
  }

  private scheduleByDeadline(leaderId: string, timing: Exclude<EventTiming, "ride" | "now">, now: number): void {
    if (timing === "label") return this.setDue(leaderId, now, false);
    if (timing === "result") {
      const first = this.firstResultAt.get(leaderId) ?? now;
      this.firstResultAt.set(leaderId, first);
      return this.setDue(leaderId, first + RESULT_WINDOW_MS, false);
    }
    const first = this.firstPendingAt.get(leaderId) ?? now;
    this.firstPendingAt.set(leaderId, first);
    this.setDue(leaderId, first + MAX_WAIT_MS, false);
  }

  /**
   * Sets when the leader's waiting events go. `later` lets a new event of a burst push the time back;
   * otherwise it only ever moves earlier.
   */
  private setDue(leaderId: string, due: number, later: boolean): void {
    const now = this.now();
    // Already due (its delivery is underway or waits for the Scribe's turn to end): keep it due.
    const existing = this.dueAt.get(leaderId);
    if (existing !== undefined && existing <= now) return this.changed(leaderId);
    const at = existing !== undefined && !later ? Math.min(due, existing) : due;
    this.dueAt.set(leaderId, at);
    if (at <= now) return this.changed(leaderId);
    clearTimeout(this.dueTimers.get(leaderId));
    this.dueTimers.set(
      leaderId,
      setTimeout(() => this.changed(leaderId), at - now),
    );
  }

  // ─── Messages to the Scribe ───────────────────────────────────────────────

  /**
   * Sends the leader's Scribe what changed since its last message, if it is idle; otherwise the
   * changes wait for its turn to end. A topic the user asked to update now goes even when paused.
   */
  deliver(leaderId: string): Promise<DeliveryResult> {
    const previous = this.chains.get(leaderId) ?? Promise.resolve();
    const next = previous.then(
      () => this.deliverNow(leaderId),
      () => this.deliverNow(leaderId),
    );
    this.chains.set(leaderId, next);
    return next;
  }

  private async deliverNow(leaderId: string): Promise<DeliveryResult> {
    const leader = this.deps.getLeaderInfo(leaderId);
    // An archived leader's Scribe is archived with it; its last turn ending must not start another.
    if (!leader || leader.archived || !this.store.isLeaderEnabled(leaderId)) return "off";
    const forcedIds = [...(this.forced.get(leaderId) ?? [])];
    if (!forcedIds.length) {
      if (this.store.isScribePaused(leaderId)) return "paused";
    }
    const current = this.store.scribeSession(leaderId);
    if (current && this.deps.isScribeAlive(current) && this.isWorking(leaderId, current)) return "busy";
    // After failed turns, nothing goes before the wait is over, unless the user asked to update now.
    const failing = this.failing.get(leaderId);
    if (failing && failing.retryAt > this.now() && !forcedIds.length) return "waiting";
    const scribe = await this.ensureScribe(leader);
    // Its machine can't start one now (a remote host offline): the changes wait for the next event.
    if (!scribe) return "waiting";
    if (failing?.resend) {
      const resend = failing.resend;
      if (!this.deps.inject(scribe, retryMessage(resend.text))) return "busy";
      failing.resend = undefined;
      this.awaiting.set(leaderId, { ...resend, sentAt: this.now(), reminded: true });
      return this.sent();
    }
    const instructions = this.store.scribeInstructions(leaderId);
    const sendInstructions = !this.store.instructionsSent(leaderId);
    const recent = await this.leaderQuests(leaderId, this.now() - RECENT_WINDOW_MS);
    // Pictures on the pages this Scribe wrote that were redrawn since go with this message.
    for (const topic of this.store.list(leader.space)) {
      if (this.store.pageWriter(topic.id) !== leaderId) continue;
      await this.checkPictures(topic.id).catch((error: Error) =>
        console.warn(`[library-topics] Could not check the pictures of "${topic.name}":`, error.message),
      );
    }
    // Events recorded from here on are not in this message.
    const throughSeq = this.store.eventSeq();

    if (this.store.needsInitialization(leaderId)) {
      const text = initializationMessage(leader, instructions?.text);
      if (!this.deps.inject(scribe, text)) return "busy";
      this.store.markInitialized(leaderId);
      this.store.markInstructionsSent(leaderId);
      this.store.setPageFormat(leaderId, PAGE_FORMAT);
      this.stalled.delete(leaderId);
      // Initialization covers the recent quests and whatever happened before it.
      this.store.markDelivered(
        leaderId,
        throughSeq,
        recent.map((quest) => quest.questId),
      );
      this.awaiting.set(leaderId, {
        sentAt: this.now(),
        askedAt: this.now(),
        purpose: "initialize",
        text,
        rewrite: false,
        throughSeq,
        topics: [],
        reminded: false,
      });
      // Topics the user asked to update go with the next message, after initialization.
      return this.sent();
    }

    const since = this.store.deliveredSeq(leaderId);
    const ownQuests = await this.leaderQuestIds(leaderId);
    const isNew = (event: TopicEvent) => (event.seq ?? 0) > since && (event.seq ?? 0) <= throughSeq;
    // A filing names its quest's title, so the Scribe can check the quest belongs in that topic.
    const titles = new Map(recent.map((quest) => [quest.questId, quest.title]));
    const withTitle = (event: TopicEvent): TopicEvent =>
      event.kind === "quest_filed" && !event.text && event.questId && titles.has(event.questId)
        ? { ...event, text: `"${titles.get(event.questId)}"` }
        : event;
    const topics = this.store
      .list(leader.space)
      .map((summary) => {
        const events = this.store
          .detail(summary.id)
          .events.filter(
            (event) =>
              isNew(event) &&
              !event.byScribe &&
              (event.leaderId === leaderId || (!event.leaderId && summary.questIds.some((id) => ownQuests.has(id)))),
          )
          .map(withTitle);
        return { id: summary.id, name: summary.name, events };
      })
      .filter((topic) => topic.events.length);
    const forcedNames = forcedIds.flatMap((id) => {
      const topic = this.store.resolve(id);
      return topic ? [topic.name] : [];
    });
    const told = this.store.questsTold(leaderId);
    // A quest that finished before the Scribe heard of it is filed too, or its page would never list it.
    const unsorted = recent.filter((quest) => !this.store.topicOfQuest(quest.questId) && !told.has(quest.questId));
    // Threads that settled under no topic: the Scribe files them where they belong, now.
    const settledThreads = this.store.settledUnfiledThreads(leaderId);
    // Threads the user just started: the Scribe names them at once.
    const newThreads = this.store.threadsToName(leaderId);
    // Threads that settled: does each continue an earlier conversation? Where its request went is known now.
    const joinChecks = this.store.threadsToCheckForJoin(leaderId);
    // What the user told other leaders meanwhile: it may settle something this Scribe's pages say is open.
    const elsewhereSince = this.store.elsewhereSeen(leaderId) ?? this.now() - ELSEWHERE_FIRST_MS;
    const elsewhere = this.userMessagesElsewhere(leaderId, elsewhereSince);
    const rewritePages = this.store.pageFormat(leaderId) < PAGE_FORMAT;
    const newTopics = this.store.topicsToReview(leaderId);
    const consolidate = await this.consolidation(leaderId, leader.space, ownQuests);
    // Threads with a new result: the Scribe rewrites each one's line from it.
    const results = this.store.resultsToLine(leaderId);
    // The open Your move marks ride along with every message: what it carries may settle one.
    const openMarks = this.openYourMoves(leaderId);
    // What else waits on the user without a current label: the Scribe labels it for the attention list.
    const asked = this.labelAsked.get(leaderId) ?? new Map<string, number>();
    const leaderSession = this.deps.getSession(leaderId);
    const labelling = this.deps.assistantOrder?.() === true;
    const labelAsks =
      labelling && leaderSession
        ? scribeLabelAsks(leaderSession, new Set(results.map((result) => resultRef(result.key))), asked, this.now())
        : { keys: [] };
    // Events alone wait until they are due, and the user's own page actions only ride along.
    // A rewrite request the Scribe stopped on (its leader was told) waits for the next real update.
    // With the assistant order on, filing and tidying wait for the next message like other events,
    // so the Scribe's turns go to what the user may be looking at (`schedule`).
    const tidying =
      unsorted.length > 0 ||
      settledThreads.length > 0 ||
      joinChecks.length > 0 ||
      newTopics.length > 0 ||
      !!consolidate;
    const urgent =
      forcedNames.length > 0 ||
      newThreads.length > 0 ||
      (rewritePages && !this.stalled.has(leaderId)) ||
      (sendInstructions && !!instructions) ||
      (tidying && !labelling);
    if (!urgent) {
      // Events that only ride along go too when the user has their page open (`pageViewed`).
      const viewed = this.viewed.get(leaderId);
      const news = topics.some(
        (topic) => viewed?.has(topic.id) || topic.events.some((event) => eventTiming(event.kind) !== "ride"),
      );
      // A new question, or an item the user keeps putting off, is news; threads without a label ride
      // along, except in the backlog the assistant order starts with.
      const labelNews =
        !!labelAsks.content &&
        (this.backlog.has(leaderId) || labelAsks.content.questions.length > 0 || labelAsks.content.again.length > 0);
      if (!news && !results.length && !labelNews && !tidying) {
        this.backlog.delete(leaderId);
        return this.nothingDue(leaderId);
      }
      // Tidying found here (a quest without a topic, a thread that settled) has no deadline yet.
      if (tidying && !this.dueAt.has(leaderId)) {
        this.schedule(leaderId, "leader");
        return "waiting";
      }
      if ((this.dueAt.get(leaderId) ?? 0) > this.now()) return "waiting";
    }
    const text = updateMessage(
      leader,
      {
        topics,
        unsorted,
        settledThreads: settledThreads.map((thread) => ({
          key: thread.key,
          name: thread.name,
          ...(thread.startedFrom ? { startedFrom: thread.startedFrom } : {}),
          ...(thread.firstMessage ? { firstMessage: thread.firstMessage } : {}),
        })),
        ...(newThreads.length
          ? {
              newThreads: newThreads.map((thread) => ({
                key: thread.key,
                name: thread.name,
                ...(thread.firstMessage ? { firstMessage: thread.firstMessage } : {}),
              })),
            }
          : {}),
        ...(joinChecks.length ? { joinChecks: this.joinCheckContent(leaderId, joinChecks) } : {}),
        ...(results.length ? { results: await this.resultContent(results), labelResults: labelling } : {}),
        ...(openMarks.length ? { yourMove: openMarks } : {}),
        ...(labelAsks.content ? { waiting: labelAsks.content } : {}),
        rewritePages,
        ...(sendInstructions && instructions ? { instructions: instructions.text } : {}),
        forced: forcedNames,
        elsewhere,
        newTopics: newTopics.map((topic) => ({ id: topic.id, name: topic.name, questIds: topic.questIds })),
        ...(consolidate ? { consolidate } : {}),
      },
      (sessionId) => this.deps.sessionNum(sessionId),
    );
    this.forced.delete(leaderId);
    this.viewed.delete(leaderId);
    if (!text) return this.nothingDue(leaderId);
    if (!this.deps.inject(scribe, text)) return "busy";
    this.store.markDelivered(
      leaderId,
      throughSeq,
      unsorted.map((quest) => quest.questId),
    );
    this.store.markInstructionsSent(leaderId);
    if (results.length) {
      this.store.markResultsLined(
        leaderId,
        results.map((result) => result.key),
        Math.max(...results.map((result) => result.at)),
      );
    }
    this.store.setElsewhereSeen(leaderId, this.now());
    for (const key of labelAsks.keys) asked.set(key, this.now());
    this.labelAsked.set(leaderId, asked);
    this.backlog.delete(leaderId);
    this.store.markThreadsSortAsked(settledThreads.map((thread) => thread.id));
    this.store.markThreadsNameAsked(newThreads.map((thread) => thread.id));
    this.store.markThreadsJoinChecked(joinChecks.map((thread) => thread.id));
    this.store.reviewed(newTopics.map((topic) => topic.id));
    if (consolidate) this.store.setConsolidationAskedAt(leaderId, consolidate.count);
    this.stalled.delete(leaderId);
    this.clearDue(leaderId);
    const names = rewritePages
      ? this.store
          .list(leader.space)
          .filter((topic) => topic.questIds.some((id) => ownQuests.has(id)))
          .map((topic) => topic.name)
      : [...new Set([...forcedNames, ...topics.map((topic) => topic.name)])];
    this.awaiting.set(leaderId, {
      sentAt: this.now(),
      askedAt: this.now(),
      purpose: "update",
      text,
      rewrite: rewritePages,
      throughSeq,
      topics: names,
      reminded: false,
      unnamed: newThreads.map((thread) => thread.key),
      ...(labelling ? { labels: labelRefs(labelAsks.content, results) } : {}),
    });
    return this.sent();
  }

  /**
   * The leader's topics past the soft target: how many there are and the quietest ones, quietness
   * counted in the leader's quests since the topic last had activity (a topic none of its last 20
   * quests went into is quiet however recent the calendar says). Null while under the target, or
   * when the Scribe was already asked at this count or more.
   */
  private async consolidation(
    leaderId: string,
    space: string,
    ownQuests: ReadonlySet<string>,
  ): Promise<UpdateContent["consolidate"] | null> {
    const topics = this.store.list(space).filter((topic) => topic.questIds.some((id) => ownQuests.has(id)));
    if (topics.length <= TOPIC_COUNT_TARGET) {
      this.store.setConsolidationAskedAt(leaderId, undefined);
      return null;
    }
    const asked = this.store.consolidationAskedAt(leaderId);
    if (asked !== undefined && topics.length <= asked) return null;
    const quests = await this.deps.listQuests();
    const createdAt = new Map(quests.map((quest) => [quest.questId, quest.createdAt]));
    const ownTimes = quests
      .filter((quest) => ownQuests.has(quest.questId))
      .map((quest) => quest.createdAt)
      .sort((a, b) => a - b);
    const ranked = topics
      .map((topic) => {
        const lastActivity = Math.max(topic.activityAt, ...topic.questIds.map((id) => createdAt.get(id) ?? 0));
        return {
          id: topic.id,
          name: topic.name,
          quests: topic.questIds.length,
          questsSince: ownTimes.filter((at) => at > lastActivity).length,
        };
      })
      .sort((a, b) => b.questsSince - a.questsSince || a.quests - b.quests);
    return { count: topics.length, target: TOPIC_COUNT_TARGET, quiet: ranked.slice(0, MAX_CONSOLIDATION_CANDIDATES) };
  }

  /**
   * A leader started a topic (filed a quest under a new name): its Scribe checks with its next
   * message whether it is distinct enough, and merges it into the topic it plainly belongs to if not.
   */
  topicCreated(topicId: string, leaderId: string): void {
    if (!this.store.isLeaderEnabled(leaderId)) return;
    this.store.markForReview(topicId, leaderId);
    void this.store.flush();
    this.schedule(leaderId, "leader");
  }

  /**
   * Nothing to send after all (the events were the Scribe's own, or no Scribe's): nothing is due,
   * so the next event waits for its pause again instead of going at once.
   */
  private nothingDue(leaderId: string): DeliveryResult {
    this.clearDue(leaderId);
    return "nothing";
  }

  private clearDue(leaderId: string): void {
    this.dueAt.delete(leaderId);
    this.firstPendingAt.delete(leaderId);
    this.firstResultAt.delete(leaderId);
    clearTimeout(this.dueTimers.get(leaderId));
    this.dueTimers.delete(leaderId);
  }

  private sent(): DeliveryResult {
    void this.store.flush();
    this.deps.broadcastChanged();
    return "sent";
  }

  /** A Scribe works while its turn runs, or until a turn ends after the last message it got. */
  private isWorking(leaderId: string, scribe: string): boolean {
    if (this.deps.isScribeBusy(scribe)) return true;
    const delivery = this.awaiting.get(leaderId);
    return !!delivery && this.now() - delivery.sentAt < STALE_DELIVERY_MS;
  }

  /** A page was saved: the panels show it. */
  pageSaved(): void {
    this.deps.broadcastChanged();
  }

  /**
   * A Scribe ended a turn. A failed or interrupted turn gets its message again after a wait that
   * grows with each failure in a row (see `turnFailed`). A finished turn ends any such wait; if
   * work of its message is left, it gets one reminder, and if it stops again with work left, its
   * leader is told. Then whatever changed meanwhile is sent.
   */
  async scribeTurnEnded(sessionId: string, outcome: ScribeTurnOutcome = { unfinished: false }): Promise<void> {
    // Before anything is sent to it again, so its next message reaches the restarted process.
    if (this.restartWhenIdle.delete(sessionId)) await this.relaunchScribe(sessionId);
    const leaderId = this.store.leaderOfScribe(sessionId);
    if (!leaderId) return;
    const delivery = this.awaiting.get(leaderId);
    this.awaiting.delete(leaderId);
    if (outcome.unfinished) {
      this.turnFailed(leaderId, sessionId, delivery);
      return;
    }
    this.failing.delete(leaderId);
    clearTimeout(this.retryTimers.get(leaderId));
    this.retryTimers.delete(leaderId);
    if (delivery) {
      const left = await this.workLeft(leaderId, delivery);
      // Labels it skipped get one reminder with the rest; after that they are no reason to tell its
      // leader: the list keeps such an item at the top of Quick, then under Not sorted.
      const labels = delivery.reminded ? [] : this.labelsLeft(leaderId, delivery);
      const retry = reminderMessage([...labels, ...left]);
      if ((labels.length || left.length) && !delivery.reminded && this.deps.inject(sessionId, retry)) {
        this.awaiting.set(leaderId, { ...delivery, sentAt: this.now(), reminded: true });
        this.deps.broadcastChanged();
        return;
      }
      if (left.length) {
        this.stalled.set(leaderId, delivery);
        this.deps.notifyLeader(leaderId, leaderNotice(this.deps.sessionNum(sessionId), left));
      } else {
        this.settled(leaderId, delivery);
      }
    } else {
      // A Scribe that stopped may finish later, on its own or asked by its leader.
      const stall = this.stalled.get(leaderId);
      if (stall && !(await this.workLeft(leaderId, stall)).length) this.settled(leaderId, stall);
    }
    this.deps.broadcastChanged();
    await this.deliver(leaderId);
  }

  /** Everything a message asked for is done. */
  /**
   * Settled threads to check, each with where it was opened and where its requests went, with the
   * leader's other recent threads they might continue.
   */
  private joinCheckContent(
    leaderId: string,
    threads: ReadonlyArray<ThreadSummary & { firstMessage?: string }>,
  ): NonNullable<UpdateContent["joinChecks"]> {
    const history = this.deps.getSession(leaderId)?.messageHistory ?? [];
    const checking = new Set(threads.map((thread) => thread.key));
    const since = this.now() - JOIN_CANDIDATE_WINDOW_MS;
    const earlier = this.store
      .threadsOf(leaderId)
      .filter(
        (thread) => !checking.has(thread.key) && !thread.quest && !thread.joinedInto && thread.activityAt >= since,
      )
      .slice(0, MAX_JOIN_CANDIDATES);
    return {
      threads: threads.map((thread) => {
        const wentTo = questsOfThread(history, thread.key);
        return {
          key: thread.key,
          name: thread.name,
          ...(thread.firstMessage ? { firstMessage: thread.firstMessage } : {}),
          ...(thread.startedFrom ? { openedFrom: thread.startedFrom } : {}),
          ...(wentTo.length ? { wentTo } : {}),
        };
      }),
      earlier: earlier.map((thread) => ({ key: thread.key, name: thread.name })),
    };
  }

  private settled(leaderId: string, delivery: Delivery): void {
    this.stalled.delete(leaderId);
    // The pages are rewritten only once the Scribe has actually done it.
    if (delivery.rewrite) this.store.setPageFormat(leaderId, PAGE_FORMAT);
  }

  /**
   * A Scribe's turn failed or was interrupted: its message goes again after 30 seconds, doubling
   * with each failure in a row up to 30 minutes, and other updates wait as well. After three in a
   * row the leader is told once; the next finished turn ends it all.
   */
  private turnFailed(leaderId: string, sessionId: string, delivery: Delivery | undefined): void {
    const previous = this.failing.get(leaderId);
    const count = (previous?.count ?? 0) + 1;
    const wait = Math.min(FAILURE_BACKOFF_MS * 2 ** (count - 1), MAX_FAILURE_BACKOFF_MS);
    const retryAt = this.now() + wait;
    const tell = !previous?.told && count >= FAILURES_BEFORE_NOTICE;
    this.failing.set(leaderId, {
      count,
      retryAt,
      ...(delivery || previous?.resend ? { resend: delivery ?? previous?.resend } : {}),
      told: !!previous?.told || tell,
    });
    if (tell) this.deps.notifyLeader(leaderId, failureNotice(this.deps.sessionNum(sessionId), count, retryAt));
    clearTimeout(this.retryTimers.get(leaderId));
    this.retryTimers.set(
      leaderId,
      setTimeout(() => {
        this.retryTimers.delete(leaderId);
        void this.deliver(leaderId);
      }, wait),
    );
    this.deps.broadcastChanged();
  }

  /** What a message asked for and is still not done, in a line each. */
  private async workLeft(leaderId: string, delivery: Delivery): Promise<string[]> {
    const leader = this.deps.getLeaderInfo(leaderId);
    if (!leader) return [];
    const ownQuests = await this.leaderQuestIds(leaderId);
    const topics = this.store.list(leader.space).filter((topic) => topic.questIds.some((id) => ownQuests.has(id)));
    if (delivery.purpose === "initialize") {
      const { done, total } = await this.sortingProgress(leaderId);
      const pageless = topics
        .filter((topic) => topic.upToDateAt === null)
        .map((topic) => `"${topic.name}" has no page yet`);
      return done === 0 && total > 0 ? [`none of ${total} recent quests is under a topic yet`, ...pageless] : pageless;
    }
    if (delivery.rewrite) {
      // A page confirmed as already current (`--unchanged`) counts as rewritten, whenever it was
      // done after the request: a page rewritten before a reminder stays rewritten.
      const stale = topics.filter((topic) => this.store.pageTouchedAt(topic.id) < delivery.askedAt);
      if (stale.length) {
        return [
          `${stale.length} page${stale.length === 1 ? " isn't" : "s aren't"} rewritten yet: ${stale
            .slice(0, 5)
            .map((topic) => `"${topic.name}"`)
            .join(", ")}${stale.length > 5 ? " and more" : ""}`,
        ];
      }
    }
    // A thread it was asked to name and didn't, unless it has since become a quest's or joined another.
    const unnamed = (delivery.unnamed ?? []).flatMap((key) => {
      const thread = this.store.thread(key);
      return thread?.thread && !thread.aliases.length && !thread.thread.quest && !thread.thread.joinedInto
        ? [`${threadAddress(key)} has no name yet`]
        : [];
    });
    return unnamed.concat(this.pageWorkLeft(leader.space, leaderId, delivery));
  }

  /** Items the message asked the Scribe to label that still have no label from it. */
  private labelsLeft(leaderId: string, delivery: Delivery): string[] {
    const session = this.deps.getSession(leaderId);
    if (!delivery.labels?.length || !session || !this.deps.assistantOrder?.()) return [];
    const left = labelsLeft(session, delivery.labels, delivery.askedAt);
    return left.length ? [`no label yet (\`takode scribe triage\`): ${left.join(", ")}`] : [];
  }

  private pageWorkLeft(space: string, leaderId: string, delivery: Delivery): string[] {
    return this.store.list(space).flatMap((topic) => {
      const unread = this.store
        .pendingEvents(topic.id, leaderId)
        .filter(
          (event) => (event.seq ?? 0) <= delivery.throughSeq && !event.byScribe && event.kind !== "now_done",
        ).length;
      return unread ? [`"${topic.name}": ${unread} event${unread === 1 ? "" : "s"} not on its page yet`] : [];
    });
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
   * events; its Scribe starts at once when the leader has recent quests to sort into topics, and a
   * new leader's starts with its first quest.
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
    if ((await this.leaderQuests(sessionId, this.now() - RECENT_WINDOW_MS)).length) await this.deliver(sessionId);
  }

  /**
   * Checks the images a topic's page shows: a picture redrawn since the page's text was brought up
   * to date with it, or a new image beside them, becomes an event for the Scribe of the leader that
   * wrote the page, which reads the picture and fixes the text about it. Run when the page is opened
   * and before that Scribe's updates, so a page can't keep text that its pictures have outgrown.
   * Returns each image's modification time, for the page to show.
   */
  async checkPictures(topicId: string, options: { schedule?: boolean } = {}): Promise<Record<string, number>> {
    const images = pageImages(this.store.detail(topicId).page);
    const paths = [...new Set(images.map((image) => image.path))];
    const leaderId = this.store.pageWriter(topicId);
    const { fileModifiedAt, listImages } = this.deps;
    if (!paths.length || !leaderId || !fileModifiedAt) return {};
    const stats: Record<string, number | null> = {};
    for (const path of paths) stats[path] = await fileModifiedAt(leaderId, path).catch(() => null);
    const folders: Record<string, Array<{ path: string; mtimeMs: number }>> = {};
    if (listImages) {
      for (const folder of new Set(paths.map((path) => path.slice(0, path.lastIndexOf("/"))))) {
        // Agents' reduced copies of an image (`.takode-agent.` siblings) aren't images of their own.
        folders[folder] = (await listImages(leaderId, folder).catch(() => [])).filter(
          (image) => !image.path.includes(".takode-agent."),
        );
      }
    }
    const { redrawn, added } = this.store.notePictures(topicId, stats, folders);
    const at = this.now();
    for (const image of redrawn) {
      this.store.addEvent(topicId, {
        at,
        kind: "picture",
        leaderId,
        text: `the picture ${image.path} on this page was redrawn (${clockOf(image.mtimeMs)})`,
      });
    }
    for (const image of added) {
      this.store.addEvent(topicId, {
        at,
        kind: "picture",
        leaderId,
        text: `a new image appeared beside this page's pictures: ${image.path} (${clockOf(image.mtimeMs)})`,
      });
    }
    if (redrawn.length || added.length) {
      void this.store.flush();
      this.deps.broadcastChanged();
      if (options.schedule) this.schedule(leaderId, "leader");
    }
    // By the page's own `src`, which is what the page's images look up.
    return Object.fromEntries(
      images.flatMap(({ src, path }) => (stats[path] == null ? [] : [[src, stats[path]] as [string, number]])),
    );
  }

  /** At startup: Scribes whose pages predate the current page format are asked to rewrite them. */
  askOutdatedScribes(): void {
    for (const leaderId of this.store.enabledLeaderIds()) {
      if (this.store.pageFormat(leaderId) < PAGE_FORMAT && !this.store.needsInitialization(leaderId)) {
        this.changed(leaderId);
      }
    }
  }

  /**
   * Restarts every running Scribe so a changed context limit (Settings) applies at once, since
   * backends read it only when their process starts: idle ones now, busy ones when their turn ends.
   * The conversation continues; a Scribe that isn't running takes the limit at its next start.
   */
  async restartScribes(): Promise<void> {
    for (const leader of this.deps.listLeaders()) {
      const scribe = this.store.scribeSession(leader.sessionId);
      if (!scribe || !this.deps.isScribeAlive(scribe) || !this.deps.isScribeRunning(scribe)) continue;
      if (this.deps.isScribeBusy(scribe)) this.restartWhenIdle.add(scribe);
      else await this.relaunchScribe(scribe);
    }
  }

  private async relaunchScribe(sessionId: string): Promise<void> {
    try {
      await this.deps.relaunchScribe(sessionId);
    } catch (error) {
      console.warn(`[library-topics] Could not restart Scribe ${sessionId} for its new context limit:`, error);
    }
  }

  /** Archives page writers of the retired one-per-space design. */
  async retireLegacyWriters(): Promise<void> {
    const ids = this.store.takeLegacyWriters();
    await this.store.flush();
    for (const id of ids) {
      if (this.deps.isScribeAlive(id)) await this.deps.retireScribe(id);
    }
  }

  /**
   * The user's own messages to the other leaders since a time, newest last (the newest few):
   * something a page says is open may have been handled there (Jiayi asked another leader to do
   * a follow-up one page still listed).
   */
  private userMessagesElsewhere(
    leaderId: string,
    since: number,
  ): Array<{ sessionNum: number | null; at: number; index: number; threadKey: string; text: string }> {
    const found: Array<{ sessionNum: number | null; at: number; index: number; threadKey: string; text: string }> = [];
    for (const leader of this.deps.listLeaders()) {
      if (leader.sessionId === leaderId || leader.archived) continue;
      const history = this.deps.getSession(leader.sessionId)?.messageHistory ?? [];
      for (let index = history.length - 1; index >= 0; index -= 1) {
        const message = history[index];
        const stamp = (message as { timestamp?: unknown } | undefined)?.timestamp;
        const at = typeof stamp === "number" ? stamp : 0;
        if (!message || at <= since) {
          if (message && at && at <= since) break;
          continue;
        }
        if (!isRootAgentHistoryMessage(message) || !isActualHumanUserMessage(message)) continue;
        const text = formatAnnotatedMessage(
          typeof message.content === "string" ? message.content : "",
          "annotations" in message ? message.annotations : undefined,
        );
        found.push({
          sessionNum: leader.sessionNum,
          at,
          index,
          threadKey: leaderMessageThreadKey(message as Parameters<typeof leaderMessageThreadKey>[0]),
          text: excerpt(text, 200),
        });
      }
    }
    return found.sort((a, b) => a.at - b.at).slice(-ELSEWHERE_MAX);
  }

  /**
   * The leader's Scribe, started on the leader's machine when it has none (or its session is gone).
   * A Scribe keeps running however long its leader does; its context limit (in Settings) bounds
   * what its turns cost. A Scribe on another machine (started before Scribes followed their leader)
   * is replaced here, at its next message: a conversation cannot resume on another machine. The new
   * one starts first, so a leader whose machine can't start one keeps its old Scribe. Null when none
   * can run.
   */
  private async ensureScribe(leader: TopicLeaderInfo): Promise<string | null> {
    const existing = this.store.scribeSession(leader.sessionId);
    const alive = !!existing && this.deps.isScribeAlive(existing);
    if (alive && this.deps.hostOf(existing) === leader.hostId) return existing;
    let sessionId: string;
    try {
      sessionId = await this.deps.createScribe(leader);
    } catch (error) {
      console.warn(`[library-topics] Could not start a Scribe for leader ${leader.sessionId}:`, error);
      return alive ? existing : null;
    }
    // The leader was archived while its new Scribe started, too late for the archive to take it.
    if (this.deps.getLeaderInfo(leader.sessionId)?.archived) {
      await this.deps.retireScribe(sessionId);
      return null;
    }
    this.store.setScribeSession(leader.sessionId, sessionId);
    await this.store.flush();
    if (alive) await this.deps.retireScribe(existing);
    return sessionId;
  }

  // ─── Pages ────────────────────────────────────────────────────────────────

  /**
   * Quoted decisions that don't appear in the message they link to. A quote is text in double
   * quotes on the same line before a `session:N:index` link; ellipses may join separate parts.
   * Links to messages that can't be read are not checked.
   */
  checkQuotes(markdown: string): string[] {
    const problems: string[] = [];
    for (const line of markdown.split("\n")) {
      let segmentStart = 0;
      for (const link of line.matchAll(/\[[^\]]*\]\(session:(\d+):(\d+)\)/g)) {
        const segment = line.slice(segmentStart, link.index);
        segmentStart = (link.index ?? 0) + link[0].length;
        const quotes = [...segment.matchAll(/["“]([^"“”]{3,})["”]/g)].map((match) => match[1]);
        if (quotes.length === 0) continue;
        const text = this.deps.messageText(Number(link[1]), Number(link[2]));
        if (text === null) continue;
        const haystack = normalizeQuote(text);
        for (const quote of quotes) {
          const parts = quote
            .split(/\.\.\.|…/)
            .map(normalizeQuote)
            .filter(Boolean);
          if (parts.every((part) => haystack.includes(part))) continue;
          problems.push(`"${quote}" is not in message session:${link[1]}:${link[2]}`);
        }
      }
    }
    return problems;
  }

  // ─── Status and leader states ─────────────────────────────────────────────

  /** A leader's Scribe: what it is doing and how the user set it. */
  async overview(leaderId: string): Promise<ScribeOverview> {
    return {
      activity: await this.activity(leaderId),
      paused: this.store.isScribePaused(leaderId),
      instructions: this.store.scribeInstructions(leaderId)?.text ?? "",
    };
  }

  /** What a leader's Scribe is doing, in one line for the panel and `takode scribe status`. */
  async activity(leaderId: string): Promise<ScribeActivity> {
    const leader = this.deps.getLeaderInfo(leaderId);
    if (!leader || !this.store.isLeaderEnabled(leaderId))
      return { state: "off", text: "Topics haven't started yet", pending: 0 };
    const scribe = this.store.scribeSession(leaderId);
    const alive = !!scribe && this.deps.isScribeAlive(scribe);
    const pending = this.store
      .list(leader.space)
      .reduce((sum, topic) => sum + this.waitingEvents(topic.id, leaderId).length, 0);
    const lastPageAt = this.store
      .list(leader.space)
      .filter((topic) => topic.questIds.length)
      .reduce<number | undefined>((latest, topic) => {
        const written = topic.upToDateAt ?? undefined;
        return written && (!latest || written > latest) ? written : latest;
      }, undefined);
    const base = {
      ...(alive ? { sessionId: scribe, sessionNum: this.deps.sessionNum(scribe!) } : {}),
      pending,
      ...(lastPageAt ? { lastPageAt } : {}),
    };
    if (!alive) return { state: "starting", text: "Starting the Scribe", ...base };
    const delivery = this.awaiting.get(leaderId);
    if (delivery?.purpose === "initialize") {
      const { done, total } = await this.sortingProgress(leaderId);
      return {
        state: "initializing",
        text: `Sorting recent work into topics: ${done} of ${total} quests`,
        progress: { done, total },
        ...base,
      };
    }
    if (this.deps.isScribeBusy(scribe!)) {
      const names = delivery?.topics ?? [];
      const text = names.length
        ? `Updating ${names.slice(0, 2).join(", ")}${names.length > 2 ? ` and ${names.length - 2} more` : ""}…`
        : "Working…";
      return { state: "updating", text, ...base };
    }
    // A request is out but no turn has picked it up yet (the Scribe may still be starting).
    if (delivery && this.now() - delivery.sentAt < STALE_DELIVERY_MS) {
      return {
        state: "waiting",
        text: delivery.reminded ? "Asked again; waiting for the Scribe" : "Request sent; waiting for the Scribe",
        ...base,
      };
    }
    const failing = this.failing.get(leaderId);
    if (failing) {
      const at = new Date(failing.retryAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
      const text = failing.told
        ? `Its turns keep failing; trying again at ${at}; your leader was told`
        : `Its last turn failed; trying again at ${at}`;
      return { state: "waiting", text, ...base };
    }
    if (this.stalled.has(leaderId)) {
      return { state: "waiting", text: "Stopped before finishing; your leader was told", ...base };
    }
    if (this.store.isScribePaused(leaderId)) {
      return {
        state: "paused",
        text: pending ? `Paused · ${pending} update${pending === 1 ? "" : "s"} not on pages` : "Paused",
        ...base,
      };
    }
    if (pending) {
      return { state: "waiting", text: `${pending} update${pending === 1 ? "" : "s"} not on pages yet`, ...base };
    }
    return { state: "idle", text: "Up to date", ...base };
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

  /** How many of the leader's recent quests are under a topic. */
  private async sortingProgress(leaderId: string): Promise<{ done: number; total: number }> {
    const quests = await this.leaderQuests(leaderId, this.now() - RECENT_WINDOW_MS);
    return { done: quests.filter((quest) => this.store.topicOfQuest(quest.questId)).length, total: quests.length };
  }

  /**
   * Threads with new results as a message lists them: address, title and what each result says. A
   * finished quest says what its wrap-up says, not just that it is ready for review.
   */
  private async resultContent(
    threads: ReadonlyArray<{ key: string; results: ReadonlyArray<PendingResult> }>,
  ): Promise<NonNullable<UpdateContent["results"]>> {
    const quests = new Map((await this.deps.listQuests()).map((quest) => [quest.questId, quest]));
    return threads.map(({ key, results }) => {
      const quest = quests.get(key);
      const wrapUp = (quest as { debriefTldr?: string } | undefined)?.debriefTldr?.trim();
      return {
        address: resultRef(key),
        name: quest?.title ?? this.store.thread(key)?.name ?? "",
        results: results.map((result) => ({
          kind: result.kind,
          text:
            result.kind === "quest-complete" && wrapUp
              ? headAndTail(wrapUp, RESULT_HEAD_CHARS, RESULT_TAIL_CHARS)
              : result.text,
          ...(result.request ? { request: result.request } : {}),
        })),
      };
    });
  }

  /**
   * The leader's threads marked as the user's move, with every message: its results, the user's words
   * or other work may show the user settled one, and the Scribe clears it then.
   */
  private openYourMoves(leaderId: string): NonNullable<UpdateContent["yourMove"]> {
    const marks = this.deps.getSession(leaderId)?.state.leaderYourMove ?? {};
    return Object.entries(marks)
      .filter(([, mark]) => !mark.endedAt)
      .sort(([, a], [, b]) => a.setAt - b.setAt)
      .map(([key, mark]) => ({ address: threadAddress(key), note: mark.note, setAt: mark.setAt }));
  }

  /** The leader's quests created since a time, oldest first. */
  private async leaderQuests(leaderId: string, since: number): Promise<QuestmasterTask[]> {
    return (await this.deps.listQuests())
      .filter((quest) => (quest as { leaderSessionId?: string }).leaderSessionId === leaderId)
      .filter((quest) => quest.createdAt > since)
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  private async leaderQuestIds(leaderId: string): Promise<Set<string>> {
    return new Set(
      (await this.deps.listQuests())
        .filter((quest) => (quest as { leaderSessionId?: string }).leaderSessionId === leaderId)
        .map((quest) => quest.questId),
    );
  }

  private enabledLeadersIn(space: string): string[] {
    return this.store.enabledLeaderIds().filter((leaderId) => this.deps.getLeaderInfo(leaderId)?.space === space);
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

/** A thread's ref in labels and in the Scribe's message: its address (`q-N`, `t-N`). */
/** Everything a message asks its Scribe to label: its new results' threads and what it lists to label. */
function labelRefs(waiting: UpdateContent["waiting"], results: ReadonlyArray<{ key: string }>): string[] {
  const listed = waiting ? [...waiting.questions, ...waiting.threads, ...waiting.again].map((item) => item.ref) : [];
  return [...new Set([...results.map((result) => resultRef(result.key)), ...listed])];
}

function resultRef(key: string): string {
  return /^q-\d+$/.test(key) ? key : threadAddress(key);
}
