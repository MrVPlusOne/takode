import type { StalledAttentionItem } from "../shared/working-ahead.js";
import { threadAddress } from "../shared/topic-thread-key.js";

/**
 * The messages Takode sends the assistant by itself (what changed, a reminder, the same message
 * again) and the notes leaders get about its work. Each is built from data, so it says exactly what
 * happened; what to do with each part is in the brief (`assistant-brief.ts`), not repeated here.
 */

const RESULT_KIND: Record<string, string> = { answer: "answer", report: "report", "quest-complete": "finished" };

export interface LeaderLabel {
  sessionNum: number | null;
  name: string;
}

/** What changed for one leader since the assistant's last message. */
export interface LeaderChanges {
  leader: LeaderLabel;
  /** The user's instructions for this leader's items, when this session hasn't had them yet or they changed. */
  instructions?: string;
  /** Threads the user just started, still called by their first words: name them now. */
  newThreads?: Array<{ key: string; name: string; firstMessage?: string }>;
  /**
   * Threads that settled: join each onto the earlier conversation it plainly continues. `earlier`
   * lists the leader's other recent threads.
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
  /** Threads with new results (answers, reports, a finished quest), each with every one, oldest first. */
  results?: Array<{ address: string; name: string; results: Array<{ kind: string; text: string; request?: string }> }>;
  /** The leader's open Your move marks: what this message carries may settle one. */
  yourMove?: Array<{ address: string; note: string; setAt: number }>;
  /**
   * Items Takode found stalled on the user (waited through hours of their online time, or put off
   * twice): the leader may want a reminder. Each thread comes at most once a day, twice in all.
   */
  stalled?: StalledAttentionItem[];
  /**
   * What else waits on the user without a current label, and labelled items to judge again (with the
   * assistant order on).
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
    /** `looks`: how often the user looked at it and left it unanswered since its label, and since when. */
    again: Array<{ ref: string; why: string; label?: string; looks?: { count: number; since: number } }>;
  };
}

export interface UpdateContent {
  leaders: LeaderChanges[];
  /** The assistant order is on: new results are labelled too. */
  labelResults: boolean;
  /** The user's instructions, when they changed since this session was last told. */
  instructions?: string;
  /** What the user told any leader since the last message; it may settle a mark. Never news by itself. */
  userSaid?: Array<{ sessionNum: number | null; at: number; index: number; threadKey: string; text: string }>;
}

/** What changed since the assistant's last message; null when nothing did. */
export function updateMessage(content: UpdateContent): string | null {
  const leaders = content.leaders.filter(hasNews);
  if (!leaders.length && !content.instructions) return null;
  const lines = ["What changed since my last message (work through it as your brief describes):"];
  if (content.instructions) lines.push("", `The user's instructions changed: "${content.instructions}"`);
  const said = content.userSaid ?? [];
  if (said.length) {
    lines.push("", "What the user told the leaders meanwhile:");
    for (const message of said) {
      const num = message.sessionNum ?? "?";
      lines.push(
        `- ${shortTime(message.at)} · to #${num} in ${threadAddress(message.threadKey)} ([message](session:${num}:${message.index})): "${message.text}"`,
      );
    }
  }
  for (const changes of leaders) lines.push(...leaderLines(changes, content.labelResults));
  return lines.join("\n");
}

function hasNews(changes: LeaderChanges): boolean {
  return !!(
    changes.instructions ||
    changes.newThreads?.length ||
    changes.joinChecks?.threads.length ||
    changes.results?.length ||
    changes.waiting ||
    changes.stalled?.length
  );
}

/** One leader's part, under its heading (refs in it belong to that leader). */
function leaderLines(changes: LeaderChanges, labelResults: boolean): string[] {
  const lines = ["", `## ${label(changes.leader)}`];
  if (changes.instructions) {
    lines.push("", `The user's instructions for this leader's items: "${changes.instructions}"`);
  }
  // New threads come first: their names show in the leader's first answer, its alert and lists.
  if (changes.newThreads?.length) {
    lines.push("", "Threads the user just started (name each):");
    for (const thread of changes.newThreads) lines.push(...threadLines(thread));
  }
  if (changes.results?.length) {
    lines.push(
      "",
      labelResults
        ? "New results (write each thread's line, label each thread, and mark the ones that are the user's move):"
        : "New results (write each thread's line, and mark the ones that are the user's move):",
    );
    for (const thread of changes.results) lines.push(...resultLines(thread));
  }
  if (changes.waiting) lines.push(...waitingLines(changes.waiting));
  if (changes.yourMove?.length) {
    lines.push("", "Threads marked as the user's move (clear any that this message shows the user settled):");
    for (const mark of changes.yourMove) lines.push(`- ${mark.address} since ${shortTime(mark.setAt)}: ${mark.note}`);
  }
  if (changes.joinChecks?.threads.length) lines.push(...joinCheckLines(changes.joinChecks));
  if (changes.stalled?.length) {
    lines.push("", "Stalled on the user (remind the leader with --stalled if a reminder would help; see your brief):");
    for (const item of changes.stalled) lines.push(stalledLine(item));
  }
  return lines;
}

function stalledLine(item: StalledAttentionItem): string {
  const where = item.thread ? `${threadAddress(item.thread)} ` : "";
  const what = item.kind === "question" ? "question" : "the user's move";
  const putOff = item.notNowCount ? `, put off ${item.notNowCount} times` : "";
  const step = item.step ? ` Next step: ${item.step}.` : "";
  return `- ${where}"${item.title}" (${what}): waiting ${item.waited}, ${item.onlineWaited} of it while the user was online${putOff}.${step}`;
}

/** One thread's new results: one line for a single result, else the thread and one line each. */
function resultLines(thread: NonNullable<LeaderChanges["results"]>[number]): string[] {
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

/** The board's fact about a question, for its `waits`: pausing a quest means an agent waits on it. */
function boardLine(board: string): string {
  if (board.startsWith("pauses ")) return `${board.slice(7)} is paused until the user answers (waits: agent)`;
  return `${board.slice(8)} goes on while it is open`;
}

function waitingLines(waiting: NonNullable<LeaderChanges["waiting"]>): string[] {
  const lines: string[] = [];
  if (waiting.questions.length) {
    lines.push("", "Questions the leader asked the user (label each by its ref):");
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
      const looks = item.looks ? ` (looked at ${item.looks.count} times since ${shortTime(item.looks.since)})` : "";
      lines.push(`- ${item.ref}: ${item.why}${looks}${item.label ? `; your label was ${item.label}` : ""}`);
    }
  }
  return lines;
}

/** The reminder after the assistant stopped with work of the last message left. */
export function reminderMessage(left: string[]): string {
  return [
    "You stopped before finishing what my last message asked for; finish these:",
    ...left.map((item) => `- ${item}`),
  ].join("\n");
}

/** The last message again, after the turn that took it was interrupted or failed. */
export function retryMessage(text: string): string {
  return `Your last turn was interrupted or failed before you finished, so here is my last message again:\n\n${text}`;
}

/** For a leader: what the assistant noticed slipping, one line each, for the leader to judge. */
export function remindersNotice(assistantNum: number | null, lines: readonly string[]): string {
  return [
    `The assistant (#${assistantNum ?? "?"}) noticed:`,
    ...lines.map((line) => `- ${line}`),
    "",
    "Decide whether anything needs doing; skip what is already handled. No reply needed.",
  ].join("\n");
}

/** For a leader: the assistant joined one of its threads onto the earlier conversation it continues. */
export function threadJoinedNotice(
  thread: { key: string; name: string },
  into: { key: string; name?: string },
  movedFrom?: string,
): string {
  const onto = into.name ? `${threadAddress(into.key)} "${into.name}"` : threadAddress(into.key);
  const moved = movedFrom ? `, moving it from ${threadAddress(movedFrom)} where it was joined by mistake` : "";
  return `The assistant joined the thread "${thread.name}" (${threadAddress(thread.key)}) onto ${onto}${moved}: it continues that conversation, so answer there. The user can undo it.`;
}

/**
 * For a leader: a join was undone, by the user or by the assistant that found it wrong, so the
 * thread is a conversation of its own again.
 */
export function threadUnjoinedNotice(thread: { key: string; name: string }, from: string, reason?: string): string {
  const who = reason !== undefined ? "The assistant undid its join of" : "The user undid joining";
  const why = reason !== undefined ? ` (${reason})` : "";
  return `${who} the thread "${thread.name}" (${threadAddress(thread.key)}) onto ${from}${why}: it is a conversation of its own again.`;
}

/**
 * For a leader: another agent cleared one of its threads' Your move marks, on the user's word or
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

/**
 * For every leader, once, when the assistant's turns keep failing (often its login or the model
 * service) or it stopped twice: thread names, lines and labels wait meanwhile.
 */
export function assistantTroubleNotice(assistantNum: number | null, what: string): string {
  const who = assistantNum === null ? "The assistant" : `The assistant (#${assistantNum})`;
  const look =
    assistantNum === null
      ? "Takode's server log has the error"
      : `Look at what it did (\`takode peek ${assistantNum}\`)`;
  return [
    `${who} ${what}, so new threads stay unnamed and new results unlabelled in the user's list for now.`,
    `${look} and tell the user if it needs them (an expired login, a backend that isn't set up, an outage); other leaders were not told. No reply needed.`,
  ].join("\n");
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
 * Settled threads to check for continuing an earlier conversation, with where each was opened (not
 * what it continues) and where its requests went (the only quests it may join).
 */
function joinCheckLines(joinChecks: NonNullable<LeaderChanges["joinChecks"]>): string[] {
  const lines = ["", "Threads that settled (check whether each continues an earlier conversation):"];
  for (const thread of joinChecks.threads) {
    const facts = [
      thread.openedFrom ? `opened while viewing ${threadAddress(thread.openedFrom)}` : null,
      thread.wentTo?.length ? `its requests went to ${thread.wentTo.join(", ")}` : null,
    ].filter(Boolean);
    lines.push(...threadLines(thread, facts.length ? `; ${facts.join("; ")}` : ""));
  }
  if (joinChecks.earlier.length) {
    lines.push("", "Earlier threads they might continue:");
    for (const thread of joinChecks.earlier) lines.push(`- ${threadAddress(thread.key)} "${thread.name}"`);
  }
  return lines;
}
