/**
 * AI councils: one question answered by several members, each a model with its own effort and
 * perhaps a focus (see `council-members.ts` for who they are). Each member answers alone, then reads the others and writes a final answer,
 * and one member merges the finals. The server moves the rounds forward (they
 * run as a batch, see `shared/batches.ts`) and wakes the session that asked
 * once, with the merged answer. Shared by the server, `takode council` and the
 * council card in the feed.
 */

/** Sender of a council's messages to the session that asked; the feed shows them as collapsed chips. */
export const COUNCIL_MESSAGE_SOURCE = { sessionId: "ai-council", sessionLabel: "AI council" } as const;
/** Every message a council sends starts with this tag. */
export const COUNCIL_MESSAGE_TAG = "[AI council]";

/** The backends a council can have a member of, in the app's usual order. */
export const COUNCIL_BACKENDS = ["claude", "codex", "antigravity"] as const;
export type CouncilBackend = (typeof COUNCIL_BACKENDS)[number];

export const COUNCIL_BACKEND_LABELS: Record<CouncilBackend, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Gemini",
};

export function isCouncilBackend(value: unknown): value is CouncilBackend {
  return COUNCIL_BACKENDS.includes(value as CouncilBackend);
}

/** The rounds in order: every member answers alone, every member writes a final, one member merges. */
export const COUNCIL_ROUNDS = ["answer", "critique", "merge"] as const;
export type CouncilRound = (typeof COUNCIL_ROUNDS)[number];

/** What a member can owe an answer to: the round, or a follow-up question after the council. */
export type CouncilAnswerKind = CouncilRound | "reply";

/** What members call each answer when they hand it in, so a late one is never taken for another. */
export const COUNCIL_ANSWER_NAMES: Record<CouncilAnswerKind, string> = {
  answer: "first",
  critique: "final",
  merge: "merged",
  reply: "reply",
};

/** What an answer name stands for, else null. */
export function councilAnswerKindOf(name: unknown): CouncilAnswerKind | null {
  return (
    (Object.keys(COUNCIL_ANSWER_NAMES) as CouncilAnswerKind[]).find((kind) => COUNCIL_ANSWER_NAMES[kind] === name) ??
    null
  );
}

/**
 * Where a council stands: the round it is in, or how it ended. `failed` means it could not merge
 * (fewer than two members answered, or none could merge); `stopped` that someone ended it early.
 */
export type CouncilPhase = CouncilRound | "done" | "failed" | "stopped";

export function isCouncilRunning(phase: CouncilPhase): phase is CouncilRound {
  return (COUNCIL_ROUNDS as readonly string[]).includes(phase);
}

/** An answer a member handed in; its text is kept in a file on the server. */
export interface CouncilAnswerMeta {
  /** When it was handed in. */
  at: number;
  /** How long the member took, from the round's message to it. */
  ms: number;
  chars: number;
}

/** What happened since a member was last asked for an answer. */
export interface CouncilMemberProgress {
  /** When it was asked. */
  since: number;
  /** How often it was told that it ended its turn without handing in. */
  reminders?: number;
  /** Since when it has been idle, waiting for a command or timer of its own. */
  waitingSince?: number;
  /** When it was last seen waiting in line for a lease or a pool slot, which is nobody's stall. */
  queuedUntil?: number;
  /** Its last turn failed: it goes on in the same session, after `retryAt`. */
  failed?: { reason: string; retryAt: number };
  /** Turns that failed soon after they started, in a row, and all failed turns. */
  quickFailures?: number;
  failures?: number;
  /** It made no progress and did not come back: a fresh session is due. */
  stuck?: boolean;
  /** Someone stopped its turn by hand; it stays stopped until they write to it or the caller continues it. */
  stopped?: { at: number; told?: boolean };
  /** What the caller added while it worked: its next hand-in is refused once with this, so it has surely seen it. */
  unread?: string[];
}

export interface CouncilMember {
  /** What it is called everywhere; councils called before members had names are known by their backend. */
  name?: string;
  /** What it is told to pay most attention to, as `CouncilMemberChoice.focus`. */
  focus?: string;
  answers: Partial<Record<CouncilRound, CouncilAnswerMeta>>;
  /** A fresh session took over from this member's first one, which had got stuck or failed. */
  replaced?: boolean;
  /** How it stands with the answer it owes now; replaced by a fresh one with every message asking for one. */
  current?: CouncilMemberProgress;
  /** The follow-up question it was asked after the council ended. */
  asked?: {
    question: string /** Set once it handed in its reply. */;
    answeredAt?: number /** Why there is none. */;
    failed?: string;
  };
  /** Its final from before the caller added something: it counts again when the member fails to revise it. */
  earlierFinal?: CouncilAnswerMeta;
  /** The round it dropped out in, and why: the council goes on without it. */
  missing?: { round: CouncilRound; reason: string };
}

/** Something the caller added while the council ran: to the question, or for one member only. */
export interface CouncilAddition {
  text: string;
  /** The key of the member it is for. */
  member?: string;
}

/** The council a batch runs; the batch's items are its members, by the same keys and in the same order. */
export interface Council {
  title: string;
  phase: CouncilPhase;
  members: Record<string, CouncilMember>;
  /** What the caller added while the council ran. */
  additions?: CouncilAddition[];
  /** The member that merges, from the merge round on. */
  merger?: string;
  endedAt?: number;
  /** Why it failed. */
  failure?: string;
  /** The result has not been sent to the session that asked yet (it is busy). */
  resultPending?: boolean;
}

/**
 * What an addition to a running council does for one member: it is at work and gets it `now`; its
 * first answer is in, so it counts in its `final`; it `revises` the final it had handed in; it was
 * `stopped` by hand and gets it when it goes on; or it had `dropped` out.
 */
export type CouncilAdditionEffect = "now" | "final" | "revises" | "stopped" | "dropped";

/** Where the council was when something was added, and what that does for each member. */
export interface CouncilAdditionResult {
  round: CouncilRound;
  members: Record<string, CouncilAdditionEffect>;
}

/** A council as the API shows it. */
export interface CouncilView {
  id: string;
  title: string;
  /** The thread it was asked in: a quest's, a plain thread's, or `main` outside leaders. */
  threadKey: string;
  askerSessionId: string;
  askerNum: number | null;
  phase: CouncilPhase;
  failure?: string;
  createdAt: number;
  endedAt?: number;
  /** Its members' sessions are archived; their answers stay readable. */
  closed?: boolean;
  merger?: string;
  /** How many messages the caller added while it ran. */
  additions?: number;
  members: CouncilMemberView[];
}

export interface CouncilMemberView extends Omit<CouncilMember, "current" | "asked" | "earlierFinal"> {
  /** What commands call it. */
  key: string;
  name: string;
  backend: CouncilBackend;
  model?: string;
  effort?: string;
  sessionId?: string;
  sessionNum: number | null;
  /** It is working on the current round (or waits to start it). */
  working: boolean;
  /** When its current round's message was sent, while it works. */
  since?: number;
  /** What it waits for, when not its own work. */
  waiting?: string;
}

/** A member as its council's card names it before the card has read the council. */
export interface CouncilCardMember {
  /** Missing, with the name, on cards from when a council had one member per backend. */
  key?: string;
  name?: string;
  backend: CouncilBackend;
  model?: string;
}

/** The feed row that shows a council, in the thread it was asked in; the card reads the rest live. */
export interface CouncilCardMessage {
  type: "council_card";
  id: string;
  timestamp: number;
  councilId: string;
  title: string;
  /** Who takes part, so the card has its full height before it has read the council. */
  members: CouncilCardMember[];
  threadKey: string;
  questId?: string;
}

/** What a member is called, also in councils from before members had names. */
export function councilMemberName(council: Pick<Council, "members">, key: string): string {
  return council.members[key]?.name ?? COUNCIL_BACKEND_LABELS[key as CouncilBackend] ?? key;
}

/** The members in order, each with its key and name. */
export function councilMemberList(
  council: Pick<Council, "members">,
): (CouncilMember & { key: string; name: string })[] {
  return Object.entries(council.members).map(([key, member]) => ({
    ...member,
    key,
    name: councilMemberName(council, key),
  }));
}

/** "Round 1 of 3: answering, 2 of 3 done", or how it ended. */
export function councilProgressText(council: {
  phase: CouncilPhase;
  merger?: string;
  members: readonly (Pick<CouncilMember, "answers" | "missing"> & { key: string; name: string })[];
}): string {
  const { phase, merger } = council;
  if (phase === "done") return "Merged";
  if (phase === "failed") return "Could not finish";
  if (phase === "stopped") return "Stopped";
  if (phase === "merge") {
    return `Round 3 of 3: ${council.members.find((member) => member.key === merger)?.name ?? "a member"} merges`;
  }
  const taking = council.members.filter((member) => !member.missing);
  const done = taking.filter((member) => member.answers[phase]).length;
  const what = phase === "answer" ? "Round 1 of 3: answering" : "Round 2 of 3: reading each other";
  return `${what}, ${done} of ${taking.length} done`;
}

/** The file an answer is kept in: `claude-first.md`, `codex-final.md`, `merged.md`. */
export function councilFileName(member: string, round: CouncilAnswerKind): string {
  if (round === "reply") return `${member}-reply.md`;
  return round === "merge" ? "merged.md" : `${member}-${round === "answer" ? "first" : "final"}.md`;
}
