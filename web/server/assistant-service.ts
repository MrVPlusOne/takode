import { questsOfThread } from "./thread-requests.js";
import { threadAddress, topicIdOfViewKey } from "../shared/topic-thread-key.js";
import type { BoardRow, BrowserIncomingMessage, SessionNotification } from "./session-types.js";
import type { LeaderYourTurn } from "./bridge/your-turn.js";
import type { AttentionTriage } from "../shared/attention-triage.js";
import { headAndTail, historyMessageText } from "./history-text.js";
import { labelAsks } from "./assistant-attention.js";
import { labelsLeft, threadWork } from "./bridge/attention-triage.js";
import type { QuestmasterTask } from "./quest-types.js";
import { leaderMessageThreadKey } from "../shared/leader-thread-response-routing.js";
import { isActualHumanUserMessage } from "./user-message-classification.js";
import { isRootAgentHistoryMessage } from "./root-agent-feed-message.js";
import { formatAnnotatedMessage } from "../shared/conversation-annotations.js";
import type { AssistantStatus } from "../shared/assistant-status.js";
import type { ThreadSummary } from "../shared/leader-threads.js";
import type { LeaderThreadStatus } from "../shared/thread-status-marker.js";
import type { RideAlongNotes } from "./herd-event-dispatcher.js";
import type { AssistantStore, PendingResult } from "./assistant-store.js";
import type { TopicStore } from "./topic-store.js";
import {
  assistantTroubleNotice,
  putOffForUserNotice,
  reminderMessage,
  remindersNotice,
  unaskedNotice,
  retryMessage,
  threadJoinedNotice,
  threadUnjoinedNotice,
  updateMessage,
  yourTurnClearedNotice,
  type LeaderChanges,
} from "./assistant-messages.js";

/**
 * The assistant: one agent for the whole server that keeps the user's Threads list in order across
 * every leader (names, lines, labels, Your turn marks, joins) and reminds leaders of what slips.
 * Whenever it is idle and something changed for any leader, Takode sends it one message with what
 * changed, under each leader's heading; while it works, new changes wait for its turn to end. If it
 * stops with work of a message left, it gets one reminder; failed turns are retried with a growing
 * wait. Takode orders the list itself from the assistant's labels: the assistant never writes the
 * list. It starts with the first message it gets, so a server with no leaders never runs one.
 */

/** What the assistant needs of a leader's session. */
export interface AssistantSessionLike {
  id: string;
  messageHistory: BrowserIncomingMessage[];
  notifications?: SessionNotification[];
  state: {
    isGenerating?: boolean;
    leaderThreadStatuses?: Record<string, LeaderThreadStatus>;
    leaderYourTurn?: Record<string, LeaderYourTurn>;
    leaderTriage?: Record<string, AttentionTriage>;
  };
  /** The leader's work board, by quest. */
  board?: Map<string, BoardRow>;
}

export interface AssistantLeaderInfo {
  sessionId: string;
  sessionNum: number | null;
  name: string;
  isOrchestrator: boolean;
  archived: boolean;
}

export interface AssistantServiceDeps {
  getSession: (sessionId: string) => AssistantSessionLike | undefined;
  getLeaderInfo: (sessionId: string) => AssistantLeaderInfo | undefined;
  listLeaders: () => AssistantLeaderInfo[];
  sessionNum: (sessionId: string) => number | null;
  listQuests: () => Promise<QuestmasterTask[]>;
  /** Sends text to a session as an injected message; false when it could not be delivered. */
  inject: (sessionId: string, text: string) => boolean;
  /** Starts the assistant's session on a backend; returns its ID. */
  createAssistant: (backend: AssistantBackend) => Promise<string>;
  /**
   * The backend the assistant should run on now: the one Settings name (`chosen`), or else the one
   * the leaders use, which only picks the backend of a new session.
   */
  assistantBackend: () => { backend: AssistantBackend; chosen: boolean };
  /** The backend a session runs on. */
  backendOf: (sessionId: string) => AssistantBackend | undefined;
  /** Archives an assistant session that is being replaced. */
  archive: (sessionId: string) => Promise<void>;
  isAlive: (sessionId: string) => boolean;
  /** Whether the assistant is working on a turn now. */
  isBusy: (sessionId: string) => boolean;
  /** Whether its backend process is running (not stopped, exited or still starting). */
  isRunning: (sessionId: string) => boolean;
  /** Restarts its process; its conversation continues. */
  relaunch: (sessionId: string) => Promise<unknown>;
  /** Tells a leader something at once (a ride-along note that waited too long). */
  notifyLeader: (leaderId: string, text: string) => void;
  /** Whether the session's own pause holds what it is sent (Session Info's Pause sources). */
  isHeld: (sessionId: string) => boolean;
  /** Ends that pause and sends what it held. */
  release: (sessionId: string) => Promise<unknown>;
  /** Tells browsers the threads' names or lines, or the assistant's status, changed. */
  broadcastChanged: () => void;
  /** Whether the assistant order setting is on: the assistant then labels what waits on the user. */
  assistantOrder: () => boolean;
  now?: () => number;
}

export type AssistantBackend = "claude" | "codex";

export type DeliveryResult = "sent" | "nothing" | "waiting" | "paused" | "busy";

/** How soon news goes: at once, a new result's half minute, or with the next message. */
type Timing = "now" | "result" | "later";

/** A message whose turn never ended stops blocking the next one after this long. */
const STALE_DELIVERY_MS = 15 * 60_000;
/** A new thread may continue one of the leader's threads active this recently (or one of its quests). */
const JOIN_CANDIDATE_WINDOW_MS = 14 * 24 * 60 * 60_000;
const MAX_JOIN_CANDIDATES = 15;
/**
 * How much of a new result's text goes to the assistant: its beginning says what was found, and its
 * end is where leaders hand the next step to the user ("Scaling it up is your call"). The end is
 * longer because a draft for the user often follows that step.
 */
const RESULT_HEAD_CHARS = 400;
const RESULT_TAIL_CHARS = 1000;
/** How much of the user's request a new result lists, for judging whether it is the user's turn. */
const REQUEST_CHARS = 240;
/** Nothing that waits for the next message waits longer than this. */
const MAX_WAIT_MS = 10 * 60_000;
/** A new result goes this long after the first result waiting, so a report and its answer are judged together. */
const RESULT_WINDOW_MS = 30_000;
/** The user's messages go to the assistant from this far back, the first time. */
const USER_SAID_FIRST_MS = 24 * 60 * 60_000;
/** At most this many of them go with one message, newest kept. */
const USER_SAID_MAX = 16;
const USER_SAID_CHARS = 200;
/** Reminders to one leader: messages a day, lines each, characters a line. */
const REMINDERS_PER_DAY = 3;
const REMINDER_LINES_MAX = 5;
const REMINDER_MAX = 200;
/** Notes for a leader wait for its next herd delivery; when none comes this long, they go on their own. */
const NOTES_WAIT_MAX_MS = 2 * 60 * 60_000;
/** ...except that a leader is told soon of an ask nothing shows the user as a question. */
const UNASKED_WAIT_MS = 60_000;
/** After a failed turn, the next message waits this long, doubling with each failure in a row. */
const FAILURE_BACKOFF_MS = 30_000;
const MAX_FAILURE_BACKOFF_MS = 30 * 60_000;
/** Failed turns in a row after which the leaders are told, once until a turn finishes. */
const FAILURES_BEFORE_NOTICE = 3;
/**
 * Sends of one message before it is given up: a message that keeps failing may be what fails (too
 * long, or something in it), and must not keep every leader's news waiting behind it.
 */
const SENDS_PER_MESSAGE = 3;
/**
 * The most threads with new results one message carries, newest first; the rest go with the next.
 * With the cap on results per thread (`RESULTS_PER_THREAD`), it bounds a message after a long pause.
 */
const MAX_RESULT_THREADS = 15;
const RESULTS_PER_THREAD = 3;
/** The most new threads to name, and settled threads to check for joins, per leader in one message. */
const MAX_THREADS_PER_LEADER = 10;

/** A message the assistant got and has not finished a turn on yet. */
interface Delivery {
  /** When it, or its reminder or resend, last went: a turn that never ends stops blocking after a while. */
  sentAt: number;
  /** When the message first went. Labels it asked for judge the results up to then. */
  askedAt: number;
  /** The message, sent again when the turn that took it was interrupted or failed. */
  text: string;
  reminded: boolean;
  /** New threads it asked the assistant to name. */
  unnamed: string[];
  /** What it asked the assistant to label, by leader (refs). */
  labels: Record<string, string[]>;
  /** How many times it went (the first send and resends after failed turns). */
  sends: number;
  /** How many items it carried (instructions, threads, results, labels asked). */
  items: number;
  /** What sending it settled, put back as unsent if it is given up. */
  settled: Settled;
}

/** What one message settled, by leader: undone when the message is given up (`unsettle`). */
interface Settled {
  instructions: boolean;
  leaders: Array<{
    leaderId: string;
    instructions: boolean;
    results: Array<{ key: string; results: PendingResult[] }>;
    named: string[];
    joinChecked: string[];
    askKeys: string[];
  }>;
}

/** How many more items the message being built may carry. */
interface Budget {
  left: number;
}

/** Takes what still fits of `items` from the budget. */
function take<T>(budget: Budget, items: readonly T[]): T[] {
  const taken = items.slice(0, Math.max(0, budget.left));
  budget.left -= taken.length;
  return taken;
}

/** How the assistant's turn ended: an interrupted or failed turn did not do what it was asked. */
export interface AssistantTurnOutcome {
  unfinished: boolean;
}

/** What the assistant is doing, in one line for `takode assistant status`. */
export interface AssistantActivity {
  state: "idle" | "working" | "waiting" | "paused" | "not-started";
  text: string;
  sessionId?: string;
  sessionNum?: number | null;
}

export class AssistantService {
  private awaiting: Delivery | undefined;
  /** The message the assistant stopped on again after a reminder, until a later turn finishes it. */
  private stalled: Delivery | undefined;
  /** Failed turns in a row: how many, when it is tried again, the message to send then, whether leaders were told. */
  private failing: { count: number; retryAt: number; resend?: Delivery; told: boolean } | undefined;
  /**
   * After a message was given up: the most items the next may carry (half the last), so news gets
   * through in smaller messages; reset by the next finished turn.
   */
  private itemLimit: number | undefined;
  /** Messages of one item given up while failing, tried again once a turn finishes (`unsettle`). */
  private setAside: Settled[] = [];
  /** The items of messages that failed alone once: failing alone again drops them. */
  private failedAlone = new Set<string>();
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private restartWhenIdle = false;
  /** The session `startFresh` replaced: the turn its archiving ends is not a failure. */
  private retired: string | undefined;
  /** When the waiting changes are due to go, the first of them that waits for the next message, and the first result. */
  private dueAt: number | undefined;
  private firstLaterAt: number | undefined;
  private firstResultAt: number | undefined;
  private dueTimer: ReturnType<typeof setTimeout> | undefined;
  /** Deliveries run one at a time, so two changes never send two messages. */
  private chain: Promise<unknown> = Promise.resolve();
  /** Per leader: when each item waiting on the user was last listed for a label (`labelAsks`). */
  private labelAsked = new Map<string, Map<string, number>>();
  /** Leaders whose waiting items go once with the next message, unlabelled threads too (`labelBacklog`). */
  private backlog = new Set<string>();
  /** Per leader: history messages already read, and its work as last seen (`workChanged`). */
  private cursors = new Map<string, number>();
  private boardLinks = new Map<string, string>();
  /** Notes waiting for each leader's next herd delivery, and the timer that sends them anyway. */
  private notes = new Map<string, { blocks: string[]; timer: ReturnType<typeof setTimeout>; dueAt: number }>();
  /** The result each thread's leader was last told asks only in its text (`remindUnasked`). */
  private unaskedTold = new Map<string, string>();
  private readonly now: () => number;

  constructor(
    readonly store: AssistantStore,
    /** The leaders' threads: names asked, joins checked, settled. */
    readonly threads: TopicStore,
    private readonly deps: AssistantServiceDeps,
  ) {
    this.now = deps.now ?? Date.now;
  }

  // ─── What changed ─────────────────────────────────────────────────────────

  /**
   * A leader's session was saved. A thread the user just started goes at once, to be named while the
   * leader answers; the user's own message, or changed work, may change what an open item needs
   * (with the assistant order on), so it goes with the next message.
   */
  sessionSaved(sessionId: string): void {
    if (!this.isActiveLeader(sessionId)) return;
    const session = this.deps.getSession(sessionId);
    if (!session) return;
    const history = session.messageHistory;
    const start = Math.min(this.cursors.get(sessionId) ?? history.length, history.length);
    this.cursors.set(sessionId, history.length);
    let userWrote = false;
    for (let index = start; index < history.length && !userWrote; index += 1) {
      const message = history[index];
      userWrote = !!message && isRootAgentHistoryMessage(message) && isActualHumanUserMessage(message);
    }
    const workChanged = this.workChanged(sessionId, session);
    if (this.threads.loaded && this.threads.threadsToName(sessionId).length) return this.schedule("now");
    if ((userWrote || workChanged) && this.deps.assistantOrder()) this.schedule("later");
  }

  /**
   * Whether the leader's work changed since its last save seen here: its board's links (what each
   * row waits for, its questions to the user, its phase) or which threads it marked Waiting. A label
   * can depend on them (a paused quest, a not-yet that waits on work). The first look only records them.
   */
  private workChanged(leaderId: string, session: AssistantSessionLike): boolean {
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

  /**
   * A new unread result (answer, report, finished quest) in one of a leader's threads: the
   * assistant writes that thread's line, labels it and decides whether it is the user's turn.
   */
  resultArrived(result: {
    leaderId: string;
    threadKey: string;
    kind: string;
    text: string;
    answerTo?: string[];
  }): void {
    if (!this.store.loaded || !this.isActiveLeader(result.leaderId)) return;
    const key = result.threadKey.trim().toLowerCase();
    if (!/^q-\d+$/.test(key) && !topicIdOfViewKey(key)) return;
    const request = this.requestText(result.leaderId, result.answerTo ?? []);
    this.store.noteResult(result.leaderId, key, {
      kind: result.kind,
      text: headAndTail(result.text, RESULT_HEAD_CHARS, RESULT_TAIL_CHARS),
      ...(request ? { request } : {}),
    });
    void this.store.flush();
    this.schedule(this.closesUnreadAnswer(result.leaderId, key, result.kind) ? "later" : "result");
  }

  /**
   * Whether a result only closes a quest whose answer or report the user has yet to read. Leaders
   * close a quest a few minutes after its final answer, and the quest finishing changes neither that
   * answer's label nor its mark (`newestResultAt` in `bridge/attention-triage.ts`), so it goes along
   * with the next update instead of costing a turn of its own.
   */
  private closesUnreadAnswer(leaderId: string, key: string, kind: string): boolean {
    if (kind !== "quest-complete") return false;
    return (this.deps.getSession(leaderId)?.notifications ?? []).some(
      (notification) =>
        notification.category === "review" &&
        !notification.done &&
        (notification.unreadReason === "answer" || notification.unreadReason === "report") &&
        (notification.threadKey ?? notification.questId)?.trim().toLowerCase() === key,
    );
  }

  /** The user's request an answer answers, with its link; undefined when unknown. */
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

  /** A leader asked the user a question, or the user put an item off a second time: it is labelled at once. */
  labelNow(leaderId: string): void {
    if (this.deps.assistantOrder() && this.isActiveLeader(leaderId)) this.schedule("now");
  }

  /**
   * The assistant order was turned on, or the server started with it on: everything of every leader
   * that waits on the user without a label goes once, so a quiet leader's backlog doesn't stay
   * unsorted until it has news. Paced like a new result.
   */
  labelBacklog(): void {
    if (!this.deps.assistantOrder() || !this.store.loaded) return;
    for (const leader of this.activeLeaders()) this.backlog.add(leader.sessionId);
    this.schedule("result");
  }

  /**
   * The user read the last unread answer in one of a leader's threads: it settles, and the assistant
   * checks with its next message whether it continues an earlier conversation.
   */
  threadRead(leaderId: string, threadKey: string): void {
    if (!this.threads.loaded || !this.threads.thread(threadKey)) return;
    const settled = this.threads.settleThread(threadKey);
    void this.threads.flush();
    this.deps.broadcastChanged();
    if (settled && this.threads.threadsToCheckForJoin(leaderId).length) this.schedule("later");
  }

  /**
   * The user's instructions changed. They are part of what the assistant starts with, so it restarts
   * (`restart`) and a later compaction can't bring the old ones back. It also hears the change at once,
   * unless it saved them itself: what it already marked or labelled may need changing.
   */
  async instructionsChanged(): Promise<void> {
    await this.restart();
    await this.deliver();
  }

  /** Pauses or resumes its updates; resumed, it gets what changed meanwhile. */
  async setPaused(paused: boolean): Promise<void> {
    this.store.setPaused(paused);
    const sessionId = this.store.sessionId();
    if (!paused && sessionId && this.deps.isHeld(sessionId)) await this.deps.release(sessionId);
    this.deps.broadcastChanged();
    if (!paused) void this.deliver();
  }

  // ─── Notes for leaders ────────────────────────────────────────────────────

  /**
   * The assistant reminds a leader of what slips (an ask the user keeps putting off, one answered
   * elsewhere...): one short line each, a few messages a day at most; the leader decides what to do.
   * Returns false when today's are used up.
   */
  remind(leaderId: string, lines: readonly string[]): boolean {
    const clean = lines
      .map((line) =>
        line
          .replace(/^\s*[-*]\s+/, "")
          .replace(/\s+/g, " ")
          .trim(),
      )
      .filter(Boolean);
    if (!clean.length) throw new Error("Say what you noticed, one line each.");
    if (clean.length > REMINDER_LINES_MAX) throw new Error(`At most ${REMINDER_LINES_MAX} lines at a time.`);
    const long = clean.find((line) => line.length > REMINDER_MAX);
    if (long) throw new Error(`Keep each to one line (${REMINDER_MAX} characters at most): "${long.slice(0, 60)}…"`);
    if (!this.store.countReminder(leaderId, REMINDERS_PER_DAY)) return false;
    void this.store.flush();
    this.noteForLeader(leaderId, remindersNotice(this.assistantNum(), clean));
    return true;
  }

  /**
   * A result asks the user something one reply would settle only in its text, so nothing shows them a
   * question: its leader is told at once to ask it. `resultId` is the result; one is told once. Returns
   * whether it was told now.
   */
  remindUnasked(leaderId: string, unasked: { thread: string; ask: string; resultId: string }): boolean {
    const ask = unasked.ask.replace(/\s+/g, " ").trim();
    if (!ask) throw new Error("Say what it asks, in a few words.");
    if (ask.length > REMINDER_MAX) throw new Error(`Keep it to one line (${REMINDER_MAX} characters at most).`);
    const key = `${leaderId}:${unasked.thread}`;
    if (this.unaskedTold.get(key) === unasked.resultId) return false;
    this.unaskedTold.set(key, unasked.resultId);
    this.noteForLeader(leaderId, unaskedNotice(this.assistantNum(), unasked.thread, ask), UNASKED_WAIT_MS);
    return true;
  }

  /** Another agent cleared one of the leader's Your turn marks: the leader hears with its next delivery. */
  noteYourTurnCleared(leaderId: string, cleared: Parameters<typeof yourTurnClearedNotice>[0]): void {
    this.noteForLeader(leaderId, yourTurnClearedNotice(cleared));
  }

  /** Another leader put one of this leader's items off for the user: the leader hears with its next delivery. */
  notePutOffForUser(leaderId: string, putOff: Parameters<typeof putOffForUserNotice>[0]): void {
    this.noteForLeader(leaderId, putOffForUserNotice(putOff));
  }

  /** The assistant joined one of the leader's threads onto an earlier conversation. */
  noteThreadJoined(
    leaderId: string,
    joined: { thread: string; into: string; summary: ThreadSummary; movedFrom?: string },
  ): void {
    const intoName = joined.into.startsWith("q-") ? undefined : this.threads.thread(joined.into)?.name;
    this.noteForLeader(
      leaderId,
      threadJoinedNotice(
        { key: joined.thread, name: joined.summary.name },
        { key: joined.into, name: intoName },
        joined.movedFrom,
      ),
    );
  }

  /** A join was undone, by the user (the marker's Undo) or by the assistant (`reason`). */
  noteThreadUnjoined(leaderId: string, thread: ThreadSummary & { from?: string }, reason?: string): void {
    this.noteForLeader(
      leaderId,
      threadUnjoinedNotice(
        { key: thread.key, name: thread.name },
        thread.from ? threadAddress(thread.from) : "it",
        reason,
      ),
    );
  }

  /**
   * A note for a leader waits for the leader's next herd delivery and rides along with it, like a
   * worker's quiet turn; when none comes within `waitMs`, it goes on its own, with the others waiting.
   * Kept in memory: a restart drops notes still waiting.
   */
  private noteForLeader(leaderId: string, text: string, waitMs = NOTES_WAIT_MAX_MS): void {
    const waiting = this.notes.get(leaderId);
    if (waiting && waiting.dueAt <= this.now() + waitMs) {
      waiting.blocks.push(text);
      return;
    }
    if (waiting) clearTimeout(waiting.timer);
    const timer = setTimeout(() => {
      const blocks = this.notes.get(leaderId)?.blocks;
      this.notes.delete(leaderId);
      if (blocks?.length) this.deps.notifyLeader(leaderId, blocks.join("\n\n"));
    }, waitMs);
    timer.unref?.();
    this.notes.set(leaderId, { blocks: [...(waiting?.blocks ?? []), text], timer, dueAt: this.now() + waitMs });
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

  /**
   * When the message the assistant works from was first sent: its labels judge the results it
   * listed, not ones that arrived since. Undefined while it works from none.
   */
  messageSentAt(): number | undefined {
    return this.awaiting?.askedAt;
  }

  /** Whether a session is the assistant's. */
  isAssistant(sessionId: string): boolean {
    return this.store.loaded && this.store.sessionId() === sessionId;
  }

  // ─── Timing ───────────────────────────────────────────────────────────────

  /**
   * When waiting changes go. The user may be looking at the list the labels sort, so each kind has
   * its own deadline and the earliest wins; a later change never pushes it back: a new question or
   * thread goes at once, a new result RESULT_WINDOW_MS after the first result waiting, and everything
   * else with the next message, MAX_WAIT_MS after the first of it at most.
   */
  private schedule(timing: Timing): void {
    const now = this.now();
    if (timing === "now") return this.setDue(now);
    if (timing === "result") {
      this.firstResultAt ??= now;
      return this.setDue(this.firstResultAt + RESULT_WINDOW_MS);
    }
    this.firstLaterAt ??= now;
    this.setDue(this.firstLaterAt + MAX_WAIT_MS);
  }

  /** Sets when the waiting changes go; it only ever moves earlier. */
  private setDue(due: number): void {
    const now = this.now();
    const at = this.dueAt !== undefined ? Math.min(due, this.dueAt) : due;
    this.dueAt = at;
    if (at <= now) {
      void this.deliver();
      return;
    }
    clearTimeout(this.dueTimer);
    this.dueTimer = setTimeout(() => void this.deliver(), at - now);
    this.dueTimer.unref?.();
  }

  private clearDue(): void {
    this.dueAt = undefined;
    this.firstLaterAt = undefined;
    this.firstResultAt = undefined;
    clearTimeout(this.dueTimer);
    this.dueTimer = undefined;
  }

  // ─── Messages to the assistant ────────────────────────────────────────────

  /** Sends the assistant what changed since its last message, if it is idle and the changes are due. */
  deliver(): Promise<DeliveryResult> {
    const next = this.chain.then(
      () => this.deliverNow(),
      () => this.deliverNow(),
    );
    this.chain = next;
    return next;
  }

  private async deliverNow(): Promise<DeliveryResult> {
    if (!this.store.loaded) return "nothing";
    if (this.isPaused()) return "paused";
    const current = this.store.sessionId();
    if (current && this.deps.isAlive(current) && this.isWorking(current)) return "busy";
    if (this.failing && this.failing.retryAt > this.now()) return "waiting";
    if (this.failing?.resend) {
      const assistant = await this.ensureAssistant();
      if (!assistant) return "waiting";
      const resend = this.failing.resend;
      if (!this.deps.inject(assistant, retryMessage(resend.text))) return "busy";
      this.failing.resend = undefined;
      this.awaiting = { ...resend, sentAt: this.now(), reminded: true, sends: resend.sends + 1 };
      return "sent";
    }
    const labelling = this.deps.assistantOrder();
    const askedAt = this.now();
    const leaders = this.activeLeaders();
    const resultThreads = newestResultThreads(
      leaders.map((leader) => ({ leaderId: leader.sessionId, threads: this.store.resultsToLine(leader.sessionId) })),
    );
    const budget: Budget = { left: this.itemLimit ?? Number.POSITIVE_INFINITY };
    // The user's own words go first, so a smaller message after a given-up one still carries them.
    const instructions = this.store.instructionsSent() ? undefined : this.store.instructions()?.text;
    if (instructions) budget.left -= 1;
    const plans: Array<Awaited<ReturnType<AssistantService["leaderPlan"]>>> = [];
    for (const leader of leaders) {
      plans.push(await this.leaderPlan(leader, labelling, resultThreads.get(leader.sessionId) ?? [], budget));
    }
    const urgent = plans.some((plan) => plan.changes.newThreads?.length || plan.changes.instructions) || !!instructions;
    const news = plans.some(
      (plan) => plan.changes.results?.length || plan.labelNews || plan.changes.joinChecks?.threads.length,
    );
    if (!urgent && !news) {
      this.backlog.clear();
      this.clearDue();
      return "nothing";
    }
    if (!urgent && (this.dueAt ?? 0) > this.now()) return "waiting";
    const userSaidSince = this.store.userSeenAt() ?? askedAt - USER_SAID_FIRST_MS;
    const text = updateMessage({
      leaders: plans.map((plan) => plan.changes),
      ...(instructions ? { instructions } : {}),
      userSaid: this.userSaid(userSaidSince),
    });
    if (!text) {
      this.clearDue();
      return "nothing";
    }
    const assistant = await this.ensureAssistant();
    // It can't start now: the changes wait for the next one.
    if (!assistant) return "waiting";
    if (!this.deps.inject(assistant, text)) return "busy";
    for (const plan of plans) this.markSent(plan, askedAt);
    this.store.setUserSeenAt(askedAt);
    if (instructions) this.store.markInstructionsSent();
    this.backlog.clear();
    this.stalled = undefined;
    this.clearDue();
    this.awaiting = {
      sentAt: askedAt,
      askedAt,
      text,
      reminded: false,
      unnamed: plans.flatMap((plan) => plan.newThreads.map((thread) => thread.key)),
      labels: Object.fromEntries(plans.map((plan) => [plan.leaderId, plan.labelRefs])),
      sends: 1,
      items: (instructions ? 1 : 0) + plans.reduce((sum, plan) => sum + plan.items, 0),
      settled: {
        instructions: !!instructions,
        leaders: plans.map((plan) => ({
          leaderId: plan.leaderId,
          instructions: !!plan.changes.instructions,
          results: plan.results.map(({ key, results }) => ({ key, results })),
          named: plan.newThreads.map((thread) => thread.id),
          joinChecked: plan.joinChecks.map((thread) => thread.id),
          askKeys: plan.asks.keys,
        })),
      },
    };
    void this.store.flush();
    void this.threads.flush();
    this.deps.broadcastChanged();
    return "sent";
  }

  /**
   * What one leader has for the next message, and what sending it settles: `results` are the threads
   * with new results this message carries (`newestResultThreads`); what doesn't fit the message's
   * `budget` goes next time, the leader's instructions first and labels asked last.
   */
  private async leaderPlan(
    leader: AssistantLeaderInfo,
    labelling: boolean,
    candidates: ReadonlyArray<{ key: string; at: number; results: PendingResult[] }>,
    budget: Budget,
  ) {
    const leaderId = leader.sessionId;
    const ownInstructions = this.store.leaderInstructionsSent(leaderId)
      ? undefined
      : this.store.leaderInstructions(leaderId)?.text;
    const instructions = take(budget, ownInstructions ? [ownInstructions] : [])[0];
    const newThreads = take(
      budget,
      this.threads.loaded ? this.threads.threadsToName(leaderId).slice(0, MAX_THREADS_PER_LEADER) : [],
    );
    const results = take(budget, candidates);
    const joinChecks = take(
      budget,
      this.threads.loaded ? this.threads.threadsToCheckForJoin(leaderId).slice(0, MAX_THREADS_PER_LEADER) : [],
    );
    const session = this.deps.getSession(leaderId);
    const asked = this.labelAsked.get(leaderId) ?? new Map<string, number>();
    // Threads with results waiting, in this message or a later one, are labelled from their results.
    const withResults = new Set(this.store.resultsToLine(leaderId).map((result) => resultRef(result.key)));
    const asks =
      labelling && session && budget.left > 0
        ? labelAsks(session, withResults, asked, this.now(), budget.left)
        : { keys: [] as string[] };
    budget.left -= asks.keys.length;
    // A new question, or an item the user keeps putting off, is news; threads without a label go
    // along with other news, except in the backlog the assistant order starts with.
    const labelNews =
      !!asks.content &&
      (this.backlog.has(leaderId) ||
        asks.content.questions.length > 0 ||
        asks.content.again.some((item) => !item.rides));
    const marks = this.openYourTurns(leaderId);
    const changes: LeaderChanges = {
      leader: { sessionNum: leader.sessionNum, name: leader.name },
      ...(instructions ? { instructions } : {}),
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
      ...(results.length ? { results: await this.resultContent(leaderId, results) } : {}),
      ...(asks.content ? { waiting: asks.content } : {}),
      // The open marks go with every message that has news for the leader: what it carries may settle one.
      ...(marks.length ? { yourTurn: marks } : {}),
    };
    const labelRefs = labelling
      ? [
          ...new Set([
            ...results.map((result) => resultRef(result.key)),
            ...(asks.content
              ? [...asks.content.questions, ...asks.content.threads, ...asks.content.again].map((item) => item.ref)
              : []),
          ]),
        ]
      : [];
    const items = (instructions ? 1 : 0) + newThreads.length + results.length + joinChecks.length + asks.keys.length;
    return { leaderId, changes, newThreads, joinChecks, results, asks, asked, labelNews, labelRefs, items };
  }

  private markSent(plan: Awaited<ReturnType<AssistantService["leaderPlan"]>>, at: number): void {
    if (plan.results.length) {
      this.store.markResultsLined(
        plan.leaderId,
        plan.results.map((result) => result.key),
        Math.max(...plan.results.map((result) => result.at)),
      );
    }
    if (plan.changes.instructions) this.store.markLeaderInstructionsSent(plan.leaderId);
    for (const key of plan.asks.keys) plan.asked.set(key, at);
    this.labelAsked.set(plan.leaderId, plan.asked);
    if (!this.threads.loaded) return;
    this.threads.markThreadsNameAsked(plan.newThreads.map((thread) => thread.id));
    this.threads.markThreadsJoinChecked(plan.joinChecks.map((thread) => thread.id));
  }

  /**
   * A message was given up after failing SENDS_PER_MESSAGE times. What it carried is unsent again
   * and goes in smaller messages (half the items each time). A message of one
   * item may be what fails, or may just have met an outage: it is set aside until a turn finishes,
   * then tried again, and dropped only when it fails alone a second time.
   */
  private unsettle(message: Delivery): void {
    const settled = message.settled;
    if (message.items > 1) {
      this.restore(settled);
      this.itemLimit = Math.max(1, Math.floor(message.items / 2));
      return;
    }
    this.itemLimit = 1;
    const key = loneItemKey(settled);
    if (!key) return;
    if (this.failedAlone.has(key)) {
      this.failedAlone.delete(key);
      console.warn(`[assistant] Dropped an item that failed on its own twice:\n${message.text.slice(0, 2000)}`);
      return;
    }
    this.failedAlone.add(key);
    this.setAside.push(settled);
  }

  /** What a given-up message settled is unsent again: the next messages carry it. */
  private restore(settled: Settled): void {
    if (settled.instructions) this.store.markInstructionsSent(false);
    for (const leader of settled.leaders) {
      if (leader.instructions) this.store.markLeaderInstructionsSent(leader.leaderId, false);
      if (leader.results.length) this.store.requeueResults(leader.leaderId, leader.results);
      const asked = this.labelAsked.get(leader.leaderId);
      for (const key of leader.askKeys) asked?.delete(key);
      if (!this.threads.loaded) continue;
      this.threads.unmarkThreadsAsked(leader.named, "name");
      this.threads.unmarkThreadsAsked(leader.joinChecked, "join");
    }
    void this.store.flush();
    void this.threads.flush();
  }

  /** The assistant works while its turn runs, or until a turn ends after the last message it got. */
  private isWorking(sessionId: string): boolean {
    if (this.deps.isBusy(sessionId)) return true;
    return !!this.awaiting && this.now() - this.awaiting.sentAt < STALE_DELIVERY_MS;
  }

  /**
   * The assistant ended a turn. A failed or interrupted turn gets its message again after a wait that
   * grows with each failure in a row. A finished turn ends any such wait; if work of its message is
   * left, it gets one reminder. Then whatever changed meanwhile is sent.
   */
  async turnEnded(sessionId: string, outcome: AssistantTurnOutcome = { unfinished: false }): Promise<void> {
    if (!this.isAssistant(sessionId) || sessionId === this.retired) return;
    // Before anything is sent to it again, so its next message reaches the restarted process.
    if (this.restartWhenIdle) {
      this.restartWhenIdle = false;
      await this.relaunch(sessionId);
    }
    const delivery = this.awaiting;
    this.awaiting = undefined;
    if (outcome.unfinished) {
      this.turnFailed(sessionId, delivery);
      return;
    }
    this.failing = undefined;
    this.itemLimit = undefined;
    // A turn worked: what was set aside goes again.
    for (const settled of this.setAside.splice(0)) this.restore(settled);
    clearTimeout(this.retryTimer);
    const left = delivery ? this.workLeft(delivery) : this.stalled ? this.workLeft(this.stalled) : [];
    if (delivery && left.length && !delivery.reminded && this.deps.inject(sessionId, reminderMessage(left))) {
      this.awaiting = { ...delivery, sentAt: this.now(), reminded: true };
      return;
    }
    this.stalled = left.length ? (delivery ?? this.stalled) : undefined;
    this.deps.broadcastChanged();
    await this.deliver();
  }

  /** What a message asked for and is still not done, in a line each. */
  private workLeft(delivery: Delivery): string[] {
    const unnamed = delivery.unnamed.flatMap((key) => {
      const thread = this.threads.loaded ? this.threads.thread(key) : undefined;
      return thread?.thread && !thread.aliases.length && !thread.thread.quest && !thread.thread.joinedInto
        ? [`${threadAddress(key)} has no name yet`]
        : [];
    });
    const labels = this.deps.assistantOrder()
      ? Object.entries(delivery.labels).flatMap(([leaderId, refs]) => {
          const session = this.deps.getSession(leaderId);
          const left = session && refs.length ? labelsLeft(session, refs, delivery.askedAt) : [];
          if (!left.length) return [];
          return [`no label yet for #${this.deps.sessionNum(leaderId) ?? "?"}: ${left.join(", ")}`];
        })
      : [];
    return [...unnamed, ...labels];
  }

  /**
   * The assistant's turn failed or was interrupted: its message goes again after 30 seconds, doubling
   * with each failure in a row up to 30 minutes, and other updates wait as well. A message that went
   * SENDS_PER_MESSAGE times is given up and its news goes again in smaller messages (`unsettle`), so
   * one bad message can't hold every leader's news. After three failures in a row a leader is told once; the next
   * finished turn ends it all.
   */
  private turnFailed(sessionId: string, delivery: Delivery | undefined): void {
    const failed = delivery ?? this.failing?.resend;
    let resend = failed;
    if (failed && failed.sends >= SENDS_PER_MESSAGE) {
      this.unsettle(failed);
      resend = undefined;
    }
    this.failed(resend, (count) => `had its last ${count} turns fail`, this.deps.sessionNum(sessionId));
  }

  /**
   * Something failed (a turn, or starting the assistant): updates wait a growing time, with `resend`
   * to send again first; after FAILURES_BEFORE_NOTICE in a row, one leader hears (`what`).
   */
  private failed(resend: Delivery | undefined, what: (count: number) => string, assistantNum: number | null): void {
    const previous = this.failing;
    const count = (previous?.count ?? 0) + 1;
    const wait = Math.min(FAILURE_BACKOFF_MS * 2 ** (count - 1), MAX_FAILURE_BACKOFF_MS);
    const tell = !previous?.told && count >= FAILURES_BEFORE_NOTICE;
    this.failing = { count, retryAt: this.now() + wait, ...(resend ? { resend } : {}), told: !!previous?.told || tell };
    // One leader, the one the user worked with last: every leader telling the user the same outage is noise.
    const leader = tell ? this.mostRecentLeader() : undefined;
    if (leader) {
      const notice = assistantTroubleNotice(
        assistantNum,
        `${what(count)}; Takode keeps retrying, up to every 30 minutes`,
      );
      this.deps.notifyLeader(leader, notice);
    }
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.deliver();
    }, wait);
    this.retryTimer.unref?.();
    this.deps.broadcastChanged();
  }

  /** The active leader whose conversation moved last. */
  private mostRecentLeader(): string | undefined {
    let newest: { leaderId: string; at: number } | undefined;
    for (const leader of this.activeLeaders()) {
      const at = lastMessageAt(this.deps.getSession(leader.sessionId)?.messageHistory ?? []);
      if (!newest || at > newest.at) newest = { leaderId: leader.sessionId, at };
    }
    return newest?.leaderId;
  }

  /**
   * The assistant's session, started when it has none (or its session is gone) on the backend it
   * should run on; a session on another backend (the setting changed) is replaced. Null when it
   * can't start: that counts as a failure, retried and reported like a failed turn.
   */
  private async ensureAssistant(): Promise<string | null> {
    const existing = this.store.sessionId();
    const { backend, chosen } = this.deps.assistantBackend();
    if (existing && this.deps.isAlive(existing)) {
      // Leaders coming and going don't replace a working assistant; a backend named in Settings, or
      // the leaders' backend while this one keeps failing, does.
      if ((!chosen && !this.failing) || this.deps.backendOf(existing) === backend) return existing;
      await this.deps
        .archive(existing)
        .catch((error) => console.warn(`[assistant] Could not archive the replaced assistant ${existing}:`, error));
    }
    try {
      const sessionId = await this.deps.createAssistant(backend);
      this.store.setSessionId(sessionId);
      void this.store.flush();
      return sessionId;
    } catch (error) {
      console.warn("[assistant] Could not start the assistant:", error);
      const reason = error instanceof Error ? error.message : String(error);
      this.failed(this.failing?.resend, () => `could not start on ${backend} (${excerpt(reason, 200)})`, null);
      return null;
    }
  }

  /**
   * Replaces the assistant's conversation with an empty one: the old session is archived, and the
   * new one starts at once, also while paused. Everything Takode keeps (the user's instructions, the
   * list's lines and labels) stays: the new session starts with the instructions, and gets what the
   * old one was sent and had not finished. Returns its session; undefined when it could not start,
   * which is retried like any failure.
   */
  startFresh(): Promise<string | undefined> {
    const next = this.chain.then(
      () => this.replaceSession(),
      () => this.replaceSession(),
    );
    this.chain = next;
    return next;
  }

  private async replaceSession(): Promise<string | undefined> {
    const old = this.store.sessionId();
    if (old && this.deps.isAlive(old)) {
      this.retired = old;
      try {
        await this.deps.archive(old);
      } catch (error) {
        this.retired = undefined;
        throw error;
      }
    }
    const unfinished = [this.awaiting?.settled, this.failing?.resend?.settled, ...this.setAside.splice(0)];
    for (const settled of unfinished) if (settled) this.restore(settled);
    this.awaiting = undefined;
    this.failing = undefined;
    this.stalled = undefined;
    this.itemLimit = undefined;
    this.restartWhenIdle = false;
    clearTimeout(this.retryTimer);
    const sessionId = (await this.ensureAssistant()) ?? undefined;
    this.deps.broadcastChanged();
    this.schedule("now");
    return sessionId;
  }

  /**
   * Restarts the running assistant so a changed context limit, brief or user instruction applies at
   * once, since backends read them only when their process starts: now when idle, else when its turn ends.
   */
  async restart(): Promise<void> {
    const sessionId = this.store.loaded ? this.store.sessionId() : undefined;
    if (!sessionId || !this.deps.isAlive(sessionId) || !this.deps.isRunning(sessionId)) return;
    if (this.isWorking(sessionId)) this.restartWhenIdle = true;
    else await this.relaunch(sessionId);
  }

  private async relaunch(sessionId: string): Promise<void> {
    try {
      await this.deps.relaunch(sessionId);
    } catch (error) {
      console.warn(`[assistant] Could not restart the assistant ${sessionId}:`, error);
    }
  }

  // ─── Status ───────────────────────────────────────────────────────────────

  /** What its place in the sessions panel says: whether the list is being kept up. */
  status(): AssistantStatus {
    const sessionId = this.store.loaded ? this.store.sessionId() : undefined;
    const started = !!sessionId && this.deps.isAlive(sessionId);
    return {
      paused: this.isPaused(),
      ...(this.failing ? { failing: { retryAt: this.failing.retryAt, started } } : {}),
    };
  }

  /** Paused by the user, for the assistant or on its session: either way it gets nothing. */
  isPaused(): boolean {
    if (!this.store.loaded) return false;
    const sessionId = this.store.sessionId();
    return this.store.isPaused() || (!!sessionId && this.deps.isAlive(sessionId) && this.deps.isHeld(sessionId));
  }

  /** What the assistant is doing, in one line. */
  activity(): AssistantActivity {
    const sessionId = this.store.loaded ? this.store.sessionId() : undefined;
    const alive = !!sessionId && this.deps.isAlive(sessionId);
    const base = alive ? { sessionId, sessionNum: this.deps.sessionNum(sessionId!) } : {};
    if (this.isPaused()) return { state: "paused", text: "Paused", ...base };
    if (!alive && this.failing)
      return {
        state: "waiting",
        text: `Could not start; trying again at ${shortClock(this.failing.retryAt)}`,
        ...base,
      };
    if (!alive) return { state: "not-started", text: "Starts with the first change it gets", ...base };
    if (this.deps.isBusy(sessionId!)) return { state: "working", text: "Working…", ...base };
    if (this.awaiting && this.now() - this.awaiting.sentAt < STALE_DELIVERY_MS) {
      const text = this.awaiting.reminded ? "Asked again; waiting for it" : "Message sent; waiting for it";
      return { state: "waiting", text, ...base };
    }
    if (this.failing) {
      return {
        state: "waiting",
        text: `Its last turn failed; trying again at ${shortClock(this.failing.retryAt)}`,
        ...base,
      };
    }
    if (this.stalled) return { state: "waiting", text: "Stopped before finishing its last message", ...base };
    return { state: "idle", text: "Up to date", ...base };
  }

  // ─── Content ──────────────────────────────────────────────────────────────

  /** The user's own messages to every leader since a time, newest last (the newest few). */
  private userSaid(since: number): NonNullable<Parameters<typeof updateMessage>[0]["userSaid"]> {
    const found: NonNullable<Parameters<typeof updateMessage>[0]["userSaid"]> = [];
    for (const leader of this.activeLeaders()) {
      const history = this.deps.getSession(leader.sessionId)?.messageHistory ?? [];
      for (let index = history.length - 1; index >= 0; index -= 1) {
        const message = history[index];
        const stamp = (message as { timestamp?: unknown } | undefined)?.timestamp;
        const at = typeof stamp === "number" ? stamp : 0;
        if (at && at <= since) break;
        if (!message || !at || !isRootAgentHistoryMessage(message) || !isActualHumanUserMessage(message)) continue;
        const text = formatAnnotatedMessage(
          typeof message.content === "string" ? message.content : "",
          "annotations" in message ? message.annotations : undefined,
        );
        found.push({
          sessionNum: leader.sessionNum,
          at,
          index,
          threadKey: leaderMessageThreadKey(message as Parameters<typeof leaderMessageThreadKey>[0]),
          text: excerpt(text, USER_SAID_CHARS),
        });
      }
    }
    return found.sort((a, b) => a.at - b.at).slice(-USER_SAID_MAX);
  }

  /**
   * Settled threads to check, each with where it was opened and where its requests went, with the
   * leader's other recent threads they might continue.
   */
  private joinCheckContent(
    leaderId: string,
    threads: ReadonlyArray<ThreadSummary & { firstMessage?: string }>,
  ): NonNullable<LeaderChanges["joinChecks"]> {
    const history = this.deps.getSession(leaderId)?.messageHistory ?? [];
    const checking = new Set(threads.map((thread) => thread.key));
    const since = this.now() - JOIN_CANDIDATE_WINDOW_MS;
    const earlier = this.threads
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

  /**
   * Threads with new results as a message lists them: address, title and what each result says. A
   * finished quest says what its wrap-up says, not just that it is ready for review.
   */
  private async resultContent(
    leaderId: string,
    threads: ReadonlyArray<{ key: string; results: ReadonlyArray<PendingResult> }>,
  ): Promise<NonNullable<LeaderChanges["results"]>> {
    const quests = new Map((await this.deps.listQuests()).map((quest) => [quest.questId, quest]));
    const session = this.deps.getSession(leaderId);
    return threads.map(({ key, results }) => {
      const quest = quests.get(key);
      const wrapUp = (quest as { debriefTldr?: string } | undefined)?.debriefTldr?.trim();
      const work = session ? threadWork(session, key) : null;
      return {
        address: resultRef(key),
        name: quest?.title ?? (this.threads.loaded ? this.threads.thread(key)?.name : undefined) ?? "",
        ...(work ? { work } : {}),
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

  /** The leader's threads marked as the user's turn: its news, or the user's words, may settle one. */
  private openYourTurns(leaderId: string): NonNullable<LeaderChanges["yourTurn"]> {
    const session = this.deps.getSession(leaderId);
    const marks = session?.state.leaderYourTurn ?? {};
    return Object.entries(marks)
      .filter(([, mark]) => !mark.endedAt)
      .sort(([, a], [, b]) => a.setAt - b.setAt)
      .map(([key, mark]) => {
        const work = session ? threadWork(session, key) : null;
        return { address: threadAddress(key), note: mark.note, setAt: mark.setAt, ...(work ? { work } : {}) };
      });
  }

  private activeLeaders(): AssistantLeaderInfo[] {
    return this.deps.listLeaders().filter((leader) => leader.isOrchestrator && !leader.archived);
  }

  private isActiveLeader(sessionId: string): boolean {
    const leader = this.deps.getLeaderInfo(sessionId);
    return !!leader?.isOrchestrator && !leader.archived;
  }

  private assistantNum(): number | null {
    const sessionId = this.store.loaded ? this.store.sessionId() : undefined;
    return sessionId ? this.deps.sessionNum(sessionId) : null;
  }
}

/**
 * The threads with new results the next message carries, by leader: the newest MAX_RESULT_THREADS
 * across all leaders, each with its newest RESULTS_PER_THREAD results (a thread's line is about where
 * it stands now); older threads go with a later message. Each leader's keep their oldest-first order.
 */
function newestResultThreads<Thread extends { key: string; at: number; results: PendingResult[] }>(
  leaders: ReadonlyArray<{ leaderId: string; threads: readonly Thread[] }>,
): Map<string, Thread[]> {
  const kept = new Set(
    leaders
      .flatMap(({ threads }) => threads)
      .sort((a, b) => b.at - a.at)
      .slice(0, MAX_RESULT_THREADS),
  );
  return new Map(
    leaders.map(({ leaderId, threads }) => [
      leaderId,
      threads
        .filter((thread) => kept.has(thread))
        .map((thread) => ({ ...thread, results: thread.results.slice(-RESULTS_PER_THREAD) })),
    ]),
  );
}

/** What a message of one item carried, to know it when it fails alone again. */
function loneItemKey(settled: Settled): string {
  if (settled.instructions) return "instructions";
  const leader = settled.leaders.find(
    (entry) =>
      entry.instructions ||
      entry.results.length ||
      entry.named.length ||
      entry.joinChecked.length ||
      entry.askKeys.length,
  );
  if (!leader) return "";
  const item = leader.instructions
    ? "instructions"
    : leader.results.length
      ? `result ${leader.results[0]!.key} ${leader.results[0]!.results.map((result) => result.at).join(",")}`
      : leader.named.length
        ? `name ${leader.named[0]}`
        : leader.joinChecked.length
          ? `join ${leader.joinChecked[0]}`
          : `label ${leader.askKeys[0]}`;
  return `${leader.leaderId} ${item}`;
}

/** When a conversation's newest message with a time was written; 0 when none has one. */
function lastMessageAt(history: readonly unknown[]): number {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const at = (history[index] as { timestamp?: unknown } | undefined)?.timestamp;
    if (typeof at === "number") return at;
  }
  return 0;
}

function shortClock(at: number): string {
  return new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

function excerpt(text: string, limit: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > limit ? `${clean.slice(0, limit - 1).trimEnd()}…` : clean;
}

/** A thread's ref in labels and messages: its address (`q-N`, `t-N`). */
function resultRef(key: string): string {
  return /^q-\d+$/.test(key) ? key : threadAddress(key);
}
