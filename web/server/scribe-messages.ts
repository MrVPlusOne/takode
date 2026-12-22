import type { TopicEvent } from "../shared/library-topics.js";
import { threadAddress } from "../shared/topic-thread-key.js";

/**
 * The messages Takode sends a Scribe by itself: start initialization, what changed since the last
 * message, a reminder when it stopped before finishing, and the notice its leader gets when even
 * the reminder didn't help. Each is built from data, so it says exactly what happened. What the
 * Scribe does with each part is in its brief (`scribe-brief.ts`): a message carries what changed,
 * under short headings, not the same instructions every time (Jiayi, Nov 1).
 */

const RESULT_KIND: Record<string, string> = { answer: "answer", report: "report", "quest-complete": "finished" };

export interface LeaderLabel {
  sessionNum: number | null;
  name: string;
}

export interface TopicChanges {
  name: string;
  id: string;
  events: TopicEvent[];
}

export interface UpdateContent {
  topics: TopicChanges[];
  /** The leader's quests created since the last message that have no topic yet. */
  unsorted: Array<{ questId: string; title: string }>;
  /** Threads the user started that just settled under no topic: file each where it plainly belongs. */
  settledThreads?: Array<{ key: string; name: string; startedFrom?: string; firstMessage?: string }>;
  /** Threads the user just started, still called by their first words: the Scribe names them now. */
  newThreads?: Array<{ key: string; name: string; firstMessage?: string }>;
  /**
   * Threads that settled: join each onto the earlier conversation it plainly continues. `earlier`
   * lists the leader's other recent threads; its quests come from `takode scribe quests`.
   */
  joinChecks?: {
    threads: Array<{
      key: string;
      name: string;
      firstMessage?: string;
      /** Where the user was when they opened it: not what it continues. */
      openedFrom?: string;
      /** The quests its requests went to (filed from it, or handed off): the only quests it may join. */
      wentTo?: string[];
    }>;
    earlier: Array<{ key: string; name: string }>;
  };
  /**
   * Threads with new results since the last message (answers, reports, a finished quest), each
   * with every one of them, oldest first: the Scribe rewrites the thread's line for its leader's
   * Home and decides whether the next step is the user's.
   */
  results?: Array<{ address: string; name: string; results: Array<{ kind: string; text: string; request?: string }> }>;
  /**
   * The leader's open Your move marks, with every message: the Scribe clears one when what the message
   * carries (the user's words, another thread's result) shows the user settled it.
   */
  yourMove?: Array<{ address: string; note: string; setAt: number }>;
  /** The assistant order is on: the Scribe labels each thread with a new result too. */
  labelResults?: boolean;
  /**
   * What else waits on the user without a current label (questions, threads with an unread result
   * or a Your move mark), and labelled items to judge again: the Scribe labels each for the order of
   * the user's Needs attention list (`takode scribe triage`).
   */
  waiting?: {
    questions: Array<{
      ref: string;
      thread: string;
      summary: string;
      prompts: string[];
      context?: string;
      /** What the leader's board says: "pauses q-N" (the quest waits on the answer) or "open in q-N". */
      board?: string;
    }>;
    threads: Array<{ ref: string; what: string }>;
    again: Array<{ ref: string; why: string; label?: string }>;
  };
  /** The user's instructions for topics and pages, when they changed since this Scribe was last told. */
  instructions?: string;
  /** Topics the user asked to update now (Update now). */
  forced: string[];
  /**
   * The user's messages to other leaders since the last message: something a page says is open
   * may have been handled there. They don't make a message go by themselves.
   */
  elsewhere?: Array<{ sessionNum: number | null; at: number; index: number; threadKey: string; text: string }>;
  /** The page format changed since the Scribe wrote its pages: rewrite them all, once. */
  rewritePages?: boolean;
  /** Topics the leader started since the last message: check each is distinct enough. */
  newTopics?: Array<{ id: string; name: string; questIds: string[] }>;
  /** The leader has more topics than the soft target: merge the quietest that plainly belong elsewhere. */
  consolidate?: {
    count: number;
    target: number;
    /** Quietest first: the leader's quests filed since the topic's last activity, then fewest quests. */
    quiet: Array<{ id: string; name: string; quests: number; questsSince: number }>;
  };
}

const MAX_EVENTS_PER_TOPIC = 8;
const MAX_UNSORTED = 20;

export function initializationMessage(leader: LeaderLabel, instructions: string | undefined): string {
  return [
    `Start initialization for your leader ${label(leader)}: sort its recent work into topics and write each topic's page, as the Initialization part of your brief describes.`,
    ...(instructions ? ["", `The user's instructions: "${instructions}"`] : []),
  ].join("\n");
}

/** What changed for the leader since the Scribe's last message; null when nothing did. */
export function updateMessage(
  leader: LeaderLabel,
  content: UpdateContent,
  sessionNum: (sessionId: string) => number | null,
): string | null {
  const { topics, unsorted, instructions, forced, rewritePages, consolidate } = content;
  const settledThreads = content.settledThreads ?? [];
  const newTopics = content.newTopics ?? [];
  const joinChecks = content.joinChecks?.threads.length ? content.joinChecks : undefined;
  const newThreads = content.newThreads ?? [];
  if (
    !topics.length &&
    !unsorted.length &&
    !settledThreads.length &&
    !newThreads.length &&
    !joinChecks &&
    !instructions &&
    !forced.length &&
    !rewritePages &&
    !newTopics.length &&
    !consolidate &&
    // A new result alone is news: its thread's line, and whether it is the user's move.
    !content.results?.length &&
    !content.waiting
  ) {
    return null;
  }
  const lines = [
    `What changed for your leader ${label(leader)} since my last message (work through it as your brief describes):`,
  ];
  // New threads come first: their names show in the leader's first answer, its alert and lists.
  if (newThreads.length) {
    lines.push("", "Threads the user just started (name each):");
    for (const thread of newThreads) lines.push(...threadLines(thread));
  }
  if (rewritePages) {
    lines.push(
      "",
      "Your brief changed, and this asks for one change on each of your leader's topics (`takode topic list` lists them); change nothing else. The Now lists are retired: they went stale and asked the user to tick items off. For each topic, run `takode scribe changes <topic>`, then write where it stands with `takode scribe stands <topic>`: one to three short lines on what is open or waiting now, folding in whatever of its old Now entries (listed there) is still open and true; leave out what a quest or Takode already shows. Then remove History lines that only restate a finished quest (Takode lists finished quests in a quest log) and save the page; if its History has none, mark it `--unchanged`.",
    );
  }
  if (instructions) lines.push("", `The user's instructions changed: "${instructions}"`);
  if (forced.length) lines.push("", `The user asked to update now: ${forced.map((name) => `"${name}"`).join(", ")}`);
  const elsewhere = content.elsewhere ?? [];
  if (elsewhere.length) {
    lines.push("", "What the user told other leaders meanwhile:");
    for (const message of elsewhere) {
      const time = new Date(message.at).toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
      const num = message.sessionNum ?? "?";
      lines.push(
        `- ${time} · to #${num} in ${threadAddress(message.threadKey)} ([message](session:${num}:${message.index})): "${message.text}"`,
      );
    }
  }
  for (const topic of topics) {
    lines.push("", `"${topic.name}" (${topic.id.slice(0, 8)}):`);
    for (const event of topic.events.slice(-MAX_EVENTS_PER_TOPIC)) lines.push(`- ${describeEvent(event, sessionNum)}`);
    const hidden = topic.events.length - MAX_EVENTS_PER_TOPIC;
    if (hidden > 0) lines.push(`- and ${hidden} earlier (\`takode scribe changes ${topic.id.slice(0, 8)}\`)`);
  }
  if (joinChecks) lines.push(...joinCheckLines(joinChecks));
  if (settledThreads.length) {
    lines.push("", "Threads that settled under no topic (file or leave each):");
    for (const thread of settledThreads) {
      lines.push(
        `- ${threadAddress(thread.key)} "${thread.name}"${thread.startedFrom ? `, started from ${threadAddress(thread.startedFrom)}` : ""}`,
      );
      if (thread.firstMessage) lines.push(`  It began: "${thread.firstMessage.replace(/\s+/g, " ")}"`);
    }
  }
  if (newTopics.length) {
    lines.push("", "New topics your leader started (check each is distinct):");
    for (const topic of newTopics) {
      lines.push(`- "${topic.name}" (${topic.id.slice(0, 8)}), with ${topic.questIds.join(", ") || "no quests yet"}`);
    }
  }
  if (consolidate) {
    lines.push(
      "",
      `Too many topics: ${consolidate.count}, over the target of ${consolidate.target}. Quietest first (quests your leader filed since the topic's last activity; quests in it):`,
    );
    for (const topic of consolidate.quiet) {
      lines.push(`- "${topic.name}" (${topic.id.slice(0, 8)}): ${topic.questsSince} since, ${topic.quests} in it`);
    }
  }
  if (unsorted.length) {
    lines.push("", "New quests with no topic (file each):");
    for (const quest of unsorted.slice(0, MAX_UNSORTED)) lines.push(`- ${quest.questId} ${quest.title}`);
    if (unsorted.length > MAX_UNSORTED) lines.push(`- and ${unsorted.length - MAX_UNSORTED} more`);
  }
  if (content.results?.length) {
    lines.push(
      "",
      content.labelResults
        ? "New results (write each thread's Home line, label each thread, and mark the ones that are the user's move):"
        : "New results (write each thread's Home line, and mark the ones that are the user's move):",
    );
    for (const thread of content.results) lines.push(...resultLines(thread));
  }
  if (content.waiting) lines.push(...waitingLines(content.waiting));
  if (content.yourMove?.length) {
    lines.push(
      "",
      "Threads marked as the user's move (clear any that this message or other work shows the user settled):",
    );
    for (const mark of content.yourMove) lines.push(`- ${mark.address} since ${shortTime(mark.setAt)}: ${mark.note}`);
  }
  return lines.join("\n");
}

/** One thread's new results: one line for a single result, else the thread and one line each. */
function resultLines(thread: NonNullable<UpdateContent["results"]>[number]): string[] {
  const name = thread.name ? ` "${thread.name}"` : "";
  const kind = (result: { kind: string }) => RESULT_KIND[result.kind] ?? result.kind;
  const request = (result: { request?: string }, indent: string) =>
    result.request ? [`${indent}In answer to the user's request: ${result.request}`] : [];
  if (thread.results.length === 1) {
    const [result] = thread.results;
    return [`- ${thread.address}${name}, ${kind(result!)}: ${result!.text}`, ...request(result!, "  ")];
  }
  return [
    `- ${thread.address}${name}, ${thread.results.length} results, oldest first:`,
    ...thread.results.flatMap((result) => [`  - ${kind(result)}: ${result.text}`, ...request(result, "    ")]),
  ];
}

/** What waits on the user to label, by ref (see Sorting what waits on the user in the brief). */
/** The board's fact about a question, for its `waits`: pausing a quest means an agent waits on it. */
function boardLine(board: string): string {
  if (board.startsWith("pauses ")) return `${board.slice(7)} is paused until the user answers (waits: agent)`;
  return `${board.slice(8)} goes on while it is open`;
}

function waitingLines(waiting: NonNullable<UpdateContent["waiting"]>): string[] {
  const lines: string[] = [];
  if (waiting.questions.length) {
    lines.push("", "Questions your leader asked the user (label each by its ref):");
    for (const question of waiting.questions) {
      lines.push(`- ${question.ref} in ${question.thread}: ${question.summary}`);
      for (const prompt of question.prompts) lines.push(`  - ${prompt}`);
      if (question.board) lines.push(`  Board: ${boardLine(question.board)}`);
      if (question.context) lines.push(`  Context: ${question.context}`);
    }
  }
  if (waiting.threads.length) {
    lines.push("", "Threads waiting on the user without a label (label each):");
    for (const thread of waiting.threads) lines.push(`- ${thread.ref}: ${thread.what}`);
  }
  if (waiting.again.length) {
    lines.push("", "Label these again:");
    for (const item of waiting.again) {
      lines.push(`- ${item.ref}: ${item.why}${item.label ? `; your label was ${item.label}` : ""}`);
    }
  }
  return lines;
}

/** The reminder after the Scribe stopped with work of the last message left. */
export function reminderMessage(left: string[]): string {
  return [
    "You stopped before finishing what my last message asked for; finish these (see A reminder in your brief):",
    ...left.map((item) => `- ${item}`),
  ].join("\n");
}

/** The last message again, after the turn that took it was interrupted or failed. */
export function retryMessage(text: string): string {
  return `Your last turn was interrupted or failed before you finished, so here is my last message again:\n\n${text}`;
}

/** For the leader: loose ends its Scribe noticed, one line each, for the leader to act on or ask about. */
export function looseEndsNotice(scribeNum: number | null, lines: readonly string[]): string {
  return [
    `Your Scribe #${scribeNum ?? "?"} noticed loose ends:`,
    ...lines.map((line) => `- ${line}`),
    "",
    "Act on them or ask the user; skip any that are already handled. You need not reply to the Scribe.",
  ].join("\n");
}

/** For the leader: its Scribe joined a thread onto the earlier conversation it continues. */
export function threadJoinedNotice(
  scribeNum: number | null,
  thread: { key: string; name: string },
  into: { key: string; name?: string },
  movedFrom?: string,
): string {
  const onto = into.name ? `${threadAddress(into.key)} "${into.name}"` : threadAddress(into.key);
  const moved = movedFrom ? `, moving it from ${threadAddress(movedFrom)} where it was joined by mistake` : "";
  return `Your Scribe #${scribeNum ?? "?"} joined the thread "${thread.name}" (${threadAddress(thread.key)}) onto ${onto}${moved}: it continues that conversation, so answer there. The user can undo it.`;
}

/**
 * For the leader: a join was undone, by the user or by the Scribe that found it wrong, so the thread
 * is a conversation of its own again (the Scribe may join it where it belongs next).
 */
export function threadUnjoinedNotice(
  thread: { key: string; name: string },
  from: string,
  scribe?: { scribeNum: number | null; reason: string },
): string {
  const who = scribe ? `Your Scribe #${scribe.scribeNum ?? "?"} undid its join of` : "The user undid joining";
  const why = scribe ? ` (${scribe.reason})` : "";
  return `${who} the thread "${thread.name}" (${threadAddress(thread.key)}) onto ${from}${why}: it is a conversation of its own again.`;
}

/**
 * For the leader: another agent cleared one of its threads' Your move marks, on the user's word or
 * clear evidence that the step was taken elsewhere.
 */
export function yourMoveClearedNotice(cleared: {
  thread: string;
  title: string;
  note: string;
  by: string;
  why: string;
}): string {
  const title = cleared.title ? ` "${cleared.title}"` : "";
  return `${cleared.by} cleared the Your move mark on ${cleared.thread}${title} ("${cleared.note}"): "${cleared.why}". Nothing to do unless the user still needs to come back to it.`;
}

/** For a leader whose item another leader put off for the user (`takode attention later`). */
export function putOffForUserNotice(putOff: { thread: string; by: string; why: string; until?: number }): string {
  const until = putOff.until
    ? `until ${new Date(putOff.until).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" })}`
    : "until something new arrives there";
  return `${putOff.by} put ${putOff.thread} in the user's Later, ${until}: "${putOff.why}". Nothing to do; it comes back by itself.`;
}

/** For the leader, once, when its Scribe's turns keep failing (often its login or the model service). */
export function failureNotice(scribeNum: number | null, failures: number, retryAt: number): string {
  const scribe = `#${scribeNum ?? "?"}`;
  const at = new Date(retryAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return [
    `Your Scribe ${scribe}'s last ${failures} turns failed, so Takode stopped sending it page updates. It tries again later, waiting longer each time up to 30 minutes (next at ${at}), and resumes as soon as a turn finishes.`,
    `Turns that fail at once usually mean its backend can't run (an expired login, an outage): look with \`takode peek ${scribeNum ?? "<scribe>"}\`, and tell the user if it needs them.`,
  ].join("\n");
}

/** For the leader, when its Scribe stopped again after the reminder. */
export function leaderNotice(scribeNum: number | null, left: string[]): string {
  const scribe = `#${scribeNum ?? "?"}`;
  return [
    `Your Scribe ${scribe} stopped twice, after a reminder, without finishing its topic pages:`,
    ...left.map((item) => `- ${item}`),
    "",
    `Look at what it did (\`takode peek ${scribeNum ?? "<scribe>"}\`) and steer it with \`takode send\`, or tell the user if it needs them.`,
  ].join("\n");
}

function describeEvent(event: TopicEvent, sessionNum: (sessionId: string) => number | null): string {
  const time = new Date(event.at).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  const num = event.sessionId ? sessionNum(event.sessionId) : null;
  const link =
    num !== null && event.messageIndex !== undefined ? ` ([message](session:${num}:${event.messageIndex}))` : "";
  const quest = event.questId ?? "";
  const text = event.text ?? "";
  switch (event.kind) {
    case "message":
      if (!quest) return `${time} · the user wrote in the topic's conversation${link}: "${text}"`;
      return `${time} · the user wrote in ${quest}${link}: "${text}"`;
    case "quest_filed":
      return `${time} · ${quest} was put under this topic${text ? `: ${text}` : ""}`;
    case "quest_done":
      return `${time} · ${quest} finished: ${text}`;
    case "artifact":
      return `${time} · ${text} was saved in ${quest || "the topic's conversation"}`;
    case "undone":
      return `${time} · ${text}`;
    case "check":
      return `${time} · in ${quest}, a check for the user was ticked: "${text}"`;
    case "note":
      return `${time} · note on ${quest}: "${text}"`;
    case "now_done":
    case "page_request":
    case "picture":
      return `${time} · ${text}`;
  }
}

function shortTime(at: number): string {
  return new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function label(leader: LeaderLabel): string {
  return `#${leader.sessionNum ?? "?"} "${leader.name}"`;
}

/** A thread's line and its first words. */
function threadLines(thread: { key: string; name: string; firstMessage?: string }, extra = ""): string[] {
  const lines = [`- ${threadAddress(thread.key)} "${thread.name}"${extra}`];
  if (thread.firstMessage) lines.push(`  It began: "${thread.firstMessage.replace(/\s+/g, " ")}"`);
  return lines;
}

/**
 * Settled threads to check for continuing an earlier conversation, with where each was opened
 * (not what it continues) and where its requests went (the only quests it may join); how is in the
 * Scribe's brief (Naming and joining threads).
 */
function joinCheckLines(joinChecks: NonNullable<UpdateContent["joinChecks"]>): string[] {
  const lines = ["", "Threads that settled (check whether each continues an earlier conversation):"];
  for (const thread of joinChecks.threads) {
    const facts = [
      thread.openedFrom ? `opened while viewing ${threadAddress(thread.openedFrom)}` : null,
      thread.wentTo?.length ? `its requests went to ${thread.wentTo.join(", ")}` : null,
    ].filter(Boolean);
    lines.push(...threadLines(thread, facts.length ? `; ${facts.join("; ")}` : ""));
  }
  if (joinChecks.earlier.length) {
    // Its own heading, apart from the threads' list (it read as part of the last one's bullet).
    lines.push("", "Earlier threads they might continue:");
    for (const thread of joinChecks.earlier) lines.push(`- ${threadAddress(thread.key)} "${thread.name}"`);
  }
  return lines;
}
