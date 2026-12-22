import { threadAddress } from "../shared/topic-thread-key.js";

/**
 * The messages Takode sends the assistant by itself (what changed, a reminder, the same message
 * again) and the notes leaders get about its work. Each is built from data, so it says exactly what
 * happened. An update is only that data under short fixed headings (`HEADINGS`): what each heading
 * means and what to do with it is in the brief (`assistant-brief.ts`), once, because the assistant
 * gets hundreds of updates a day and keeps each in its context.
 */

/** An update's headings, as the brief explains them. */
export const HEADINGS = {
  instructions: "User instructions",
  userSaid: "User said",
  newThreads: "New threads",
  results: "New results",
  questions: "Questions",
  unlabeled: "No label yet",
  again: "Label again",
  /** Not the bare name: heading a message to the assistant, that would read as its own turn. */
  yourTurn: "Marked Your turn",
  settled: "Settled threads",
  earlier: "Earlier threads",
} as const;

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
  results?: Array<{
    address: string;
    name: string;
    results: Array<{ kind: string; text: string; request?: string }>;
    /** What agent work still runs in the thread (`threadWork`): its step waits unless labelled `ready`. */
    work?: string;
  }>;
  /** The leader's open Your turn marks: what this message carries may settle or change one. */
  yourTurn?: Array<{ address: string; note: string; setAt: number; work?: string }>;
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
    again: Array<{
      ref: string;
      why: string;
      label?: string;
      looks?: { count: number; since: number };
      /** Only refines a label: it goes along with other news and never starts a turn. */
      rides?: boolean;
    }>;
  };
}

export interface UpdateContent {
  leaders: LeaderChanges[];
  /** The user's instructions, when they changed since this session was last told. */
  instructions?: string;
  /** What the user told any leader since the last message; it may settle a mark. Never news by itself. */
  userSaid?: Array<{ sessionNum: number | null; at: number; index: number; threadKey: string; text: string }>;
}

/** What changed since the assistant's last message; null when nothing did. */
export function updateMessage(content: UpdateContent): string | null {
  const leaders = content.leaders.filter(hasNews);
  if (!leaders.length && !content.instructions) return null;
  const lines = ["Update:"];
  if (content.instructions) lines.push("", `${HEADINGS.instructions}: "${content.instructions}"`);
  const said = (content.userSaid ?? []).filter((message) => !shownBelow(message, leaders));
  if (said.length) {
    lines.push("", `${HEADINGS.userSaid}:`);
    for (const message of said) {
      const num = message.sessionNum ?? "?";
      lines.push(
        `- ${shortTime(message.at)}, #${num} ${threadAddress(message.threadKey)} ([message](session:${num}:${message.index})): "${message.text}"`,
      );
    }
  }
  for (const changes of leaders) lines.push(...leaderLines(changes));
  return lines.join("\n");
}

/**
 * Whether the update shows one of the user's messages in its place anyway: as the request a new
 * result in the same thread answers, or as the first words of the new thread it started.
 */
function shownBelow(message: NonNullable<UpdateContent["userSaid"]>[number], leaders: LeaderChanges[]): boolean {
  const changes = leaders.find((candidate) => candidate.leader.sessionNum === message.sessionNum);
  if (!changes) return false;
  const thread = threadAddress(message.threadKey);
  const link = `(session:${message.sessionNum}:${message.index})`;
  const asked = changes.results?.some(
    (result) => result.address === thread && result.results.some((one) => one.request?.includes(link)),
  );
  if (asked) return true;
  const started = changes.newThreads?.find((candidate) => threadAddress(candidate.key) === thread)?.firstMessage;
  return !!started && oneLine(started).startsWith(oneLine(message.text).replace(/…$/, ""));
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function hasNews(changes: LeaderChanges): boolean {
  return !!(
    changes.instructions ||
    changes.newThreads?.length ||
    changes.joinChecks?.threads.length ||
    changes.results?.length ||
    changes.waiting
  );
}

/** One leader's part, under its heading (refs in it belong to that leader). */
function leaderLines(changes: LeaderChanges): string[] {
  const lines = ["", `## ${label(changes.leader)}`];
  if (changes.instructions) lines.push("", `${HEADINGS.instructions}: "${changes.instructions}"`);
  // New threads come first: their names show in the leader's first answer, its alert and lists.
  if (changes.newThreads?.length) {
    lines.push("", `${HEADINGS.newThreads}:`);
    // A new thread is still called by its first words, so those say it all.
    for (const thread of changes.newThreads)
      lines.push(`- ${threadAddress(thread.key)}: "${oneLine(thread.firstMessage ?? thread.name)}"`);
  }
  if (changes.results?.length) {
    lines.push("", `${HEADINGS.results}:`);
    for (const thread of changes.results) lines.push(...resultLines(thread));
  }
  if (changes.waiting) lines.push(...waitingLines(changes.waiting));
  if (changes.yourTurn?.length) {
    lines.push("", `${HEADINGS.yourTurn}:`);
    for (const mark of changes.yourTurn) {
      lines.push(`- ${mark.address} since ${shortTime(mark.setAt)}: ${mark.note}${workNote(mark.work)}`);
    }
  }
  if (changes.joinChecks?.threads.length) lines.push(...joinCheckLines(changes.joinChecks));
  return lines;
}

/** One thread's new results: one line for a single result, else the thread and one line each. */
function resultLines(thread: NonNullable<LeaderChanges["results"]>[number]): string[] {
  const name = `${thread.name ? ` "${thread.name}"` : ""}${workNote(thread.work)}`;
  const kind = (result: { kind: string }) => RESULT_KIND[result.kind] ?? result.kind;
  const request = (result: { request?: string }, indent: string) =>
    result.request ? [`${indent}Request: ${result.request}`] : [];
  if (thread.results.length === 1) {
    const [result] = thread.results;
    return [`- ${thread.address}${name}, ${kind(result!)}: ${result!.text}`, ...request(result!, "  ")];
  }
  return [
    `- ${thread.address}${name}, ${thread.results.length} results, oldest first:`,
    ...thread.results.flatMap((result) => [`  - ${kind(result)}: ${result.text}`, ...request(result, "    ")]),
  ];
}

/** Work still running in a thread, after its address: the brief says what that means for its label. */
function workNote(work: string | undefined): string {
  return work ? ` (still working: ${work})` : "";
}

/** The board's fact about a question, for its `waits`: pausing a quest means an agent waits on it. */
function boardLine(board: string): string {
  if (board.startsWith("pauses ")) return `${board.slice(7)} paused`;
  return `${board.slice(8)} goes on`;
}

function waitingLines(waiting: NonNullable<LeaderChanges["waiting"]>): string[] {
  const lines: string[] = [];
  if (waiting.questions.length) {
    lines.push("", `${HEADINGS.questions}:`);
    for (const question of waiting.questions) {
      lines.push(`- ${question.ref} in ${question.thread}: ${question.summary}`);
      for (const prompt of question.prompts) lines.push(`  - ${prompt}`);
      if (question.board) lines.push(`  Board: ${boardLine(question.board)}`);
      if (question.context) lines.push(`  Context: ${question.context}`);
    }
  }
  if (waiting.threads.length) {
    lines.push("", `${HEADINGS.unlabeled}:`);
    for (const thread of waiting.threads) lines.push(`- ${thread.ref}: ${thread.what}`);
  }
  if (waiting.again.length) {
    lines.push("", `${HEADINGS.again}:`);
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

/** For a leader: its newest result in a thread asks the user something only in the text. */
export function unaskedNotice(assistantNum: number | null, thread: string, ask: string): string {
  return [
    `The assistant (#${assistantNum ?? "?"}) noticed that your newest result in ${thread} asks the user something only in its text: ${ask}`,
    "",
    `If one reply settles it, ask it now with \`takode notify needs-input ... --thread ${thread}\`, saying what to look at first when there is something. Skip it when it is already settled or was only an offer. No reply needed.`,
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
 * For a leader: another agent cleared one of its threads' Your turn marks, on the user's word or
 * clear evidence that the step was taken elsewhere.
 */
export function yourTurnClearedNotice(cleared: {
  thread: string;
  title: string;
  note: string;
  by: string;
  why: string;
}): string {
  const title = cleared.title ? ` "${cleared.title}"` : "";
  return `${cleared.by} cleared the Your turn mark on ${cleared.thread}${title} ("${cleared.note}"): "${cleared.why}". Nothing to do unless the user still needs to come back to it.`;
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

/**
 * Settled threads to check for continuing an earlier conversation, with where each was opened (not
 * what it continues) and where its requests went (the only quests it may join).
 */
function joinCheckLines(joinChecks: NonNullable<LeaderChanges["joinChecks"]>): string[] {
  const lines = ["", `${HEADINGS.settled}:`];
  for (const thread of joinChecks.threads) {
    const facts = [
      thread.openedFrom ? `opened while viewing ${threadAddress(thread.openedFrom)}` : null,
      thread.wentTo?.length ? `its requests went to ${thread.wentTo.join(", ")}` : null,
    ].filter(Boolean);
    lines.push(`- ${threadAddress(thread.key)} "${thread.name}"${facts.length ? `; ${facts.join("; ")}` : ""}`);
    if (thread.firstMessage) lines.push(`  Began: "${oneLine(thread.firstMessage)}"`);
  }
  if (joinChecks.earlier.length) {
    lines.push("", `${HEADINGS.earlier}:`);
    for (const thread of joinChecks.earlier) lines.push(`- ${threadAddress(thread.key)} "${thread.name}"`);
  }
  return lines;
}
