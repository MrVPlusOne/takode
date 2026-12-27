import { type Batch, type BatchItem, FINISHED_ITEM_STATES } from "../shared/batches.js";
import {
  COUNCIL_ANSWER_NAMES,
  COUNCIL_ROUNDS,
  COUNCIL_MESSAGE_SOURCE,
  COUNCIL_MESSAGE_TAG,
  type Council,
  type CouncilAddition,
  type CouncilAdditionEffect,
  type CouncilAdditionResult,
  type CouncilAnswerKind,
  type CouncilMember,
  type CouncilMemberProgress,
  type CouncilRound,
  councilMemberName,
  isCouncilRunning,
} from "../shared/council.js";
import type { CouncilAnswers } from "./council-answers.js";
import {
  ANSWER_ROUND_TASK,
  additionMessage,
  answerInReply,
  continueMessage,
  councilBrief,
  critiqueRoundMessage,
  followUpMessage,
  handInReminder,
  stoppedMemberMessage,
  mergeRoundMessage,
  missingLines,
  type NamedAnswer,
  resultMessage,
  reviseFinalMessage,
  takeOverMessage,
  unreadAdditionError,
} from "./council-messages.js";

/** A member that handed in but keeps its turn open (a command it left running) is stopped after this long. */
export const HAND_IN_GRACE_MS = 20_000;

/**
 * How long a member that has not handed in must be quiet before it counts as idle. A resumed Claude
 * session first ends turns of its own (over commands that stopped with its process) and may be
 * taken for idle for a moment while it already works on the round.
 */
export const IDLE_GRACE_MS = 60_000;
/** Without any sign of life for this long, an idle member counts as stuck, whatever it still waits for. */
const STUCK_MS = 15 * 60_000;
/** An idle member may wait for commands and timers of its own this long before it is asked about it again. */
const OWN_WAIT_MS = 30 * 60_000;
const MAX_REMINDERS = 2;
/** Waits before a member whose turn failed goes on, by how many failed in a row soon after starting. */
const RETRY_WAITS_MS = [0, 2 * 60_000, 10 * 60_000];
/** A turn that ran this long was work, not a glance at a timer that has nothing yet. */
const WORK_TURN_MS = 2 * 60_000;
/** A turn that ran this long before it failed had made progress. */
const QUICK_FAILURE_MS = 5 * 60_000;
const MAX_FAILURES = 8;
/** An idle member whose process has been gone this long without its turn ending had a failed turn. */
const PROCESS_GONE_MS = 2 * 60_000;
/** The asker hears of a member stopped by hand after this long, unless it goes on before. */
const STOPPED_TELL_MS = 2 * 60_000;

/** A member's session as the runner reads it. */
interface MemberView {
  archived: boolean;
  generating: boolean;
  pendingPermissions: number;
  lastActivityAt: number;
  /** A message to it has not reached its backend yet. */
  queuedInput?: boolean;
  /** It waits in line for a lease or a pool slot. */
  queuedForSlot?: boolean;
  processRunning: boolean;
  /** When the user or another session last wrote to it. */
  writtenToAt?: number;
  /** The latest sign of work from its sub-agents. */
  subagentsActiveAt?: number;
}

/** What the runner needs of the batch manager, which runs the members' sessions as the batch's items. */
export interface CouncilControl {
  now: () => number;
  send: (sessionId: string, text: string, source: { sessionId: string; sessionLabel?: string }) => void;
  lastReply: (sessionId: string) => string | null;
  hasResumeSource: (sessionId: string) => boolean;
  /** When the session last completed a message or tool call; 0 when unknown. */
  lastProgressAt: (sessionId: string) => number;
  interrupt: (sessionId: string) => Promise<unknown>;
  finish: (batch: Batch, item: BatchItem, state: "done" | "failed", report: string) => Promise<void>;
  /** Give a finished member its next message, in its own conversation. */
  queueRound: (batch: Batch, item: BatchItem, message: string) => void;
  /** Archive the item's session and start a fresh one, which gets `opening` first (default: the brief). */
  startOver: (batch: Batch, item: BatchItem, opening?: string) => Promise<void>;
  /** Archive the item's session: it takes no further part. */
  archive: (batch: Batch, item: BatchItem) => Promise<void>;
  /** Whether the session that asked can take a message now (idle, not just interrupted). */
  askerCanHear: (batch: Batch) => boolean;
  tellAsker: (batch: Batch, text: string) => void;
  sessionLabel: (item: BatchItem) => string | undefined;
  /** Save the batch and start whatever it now has queued. */
  savedAndPump: (batch: Batch) => Promise<void>;
  /** Look at the item again after `ms`. */
  checkLater: (batch: Batch, item: BatchItem, ms: number) => void;
}

/**
 * Moves AI councils through their rounds. A council is a batch whose items are
 * its members: the batch manager starts, watches and stops their sessions, and
 * this decides what an ended turn means, when a round is over, what the next
 * one says, and what the session that asked hears.
 */
export class CouncilRunner {
  /** One step at a time per council: turn ends and sweeps overlap. */
  private readonly steps = new Map<string, Promise<void>>();

  constructor(
    private readonly control: CouncilControl,
    private readonly answers: CouncilAnswers,
  ) {}

  /** Keep the answer a member owes. Throws when it owes none, or another one. */
  handIn(batch: Batch, item: BatchItem, kind: CouncilAnswerKind, text: string): Promise<{ answer: string }> {
    return this.enqueue(batch, () => this.keep(batch, item, kind, text));
  }

  private async keep(batch: Batch, item: BatchItem, kind: CouncilAnswerKind, text: string) {
    const council = batch.council!;
    const key = item.key;
    const member = council.members[key]!;
    const due = this.owed(council, key);
    if (!due) throw new Error("No answer is due from you now: end your turn.");
    if (member.current?.unread) {
      const unread = member.current.unread;
      delete member.current.unread;
      await this.control.savedAndPump(batch);
      throw new Error(unreadAdditionError(unread));
    }
    if (kind !== due) {
      // Filed under the wrong name, a late final would pass for the merged answer.
      throw new Error(
        `The council takes your "${COUNCIL_ANSWER_NAMES[due]}" answer now, not "${COUNCIL_ANSWER_NAMES[kind]}". Do what its latest message to you asks.`,
      );
    }
    if (item.state !== "running" && item.state !== "starting")
      throw new Error("You have handed in this answer already.");
    await this.answers.write(batch.id, key, due, text);
    const at = this.control.now();
    if (due === "reply") member.asked!.answeredAt = at;
    else member.answers[due] = { at, ms: at - (member.current?.since ?? item.startedAt ?? at), chars: text.length };
    if (due === "critique") delete member.earlierFinal;
    await this.control.savedAndPump(batch);
    this.control.checkLater(batch, item, HAND_IN_GRACE_MS);
    return { answer: COUNCIL_ANSWER_NAMES[due] };
  }

  /**
   * What an idle or handed-in member's session means for it. Returns false when the batch manager's
   * own rules apply: its session is gone, or it waits for an answer to a prompt.
   */
  async settleMember(batch: Batch, item: BatchItem, view: MemberView | null): Promise<boolean> {
    const council = batch.council!;
    const key = item.key;
    const member = council.members[key]!;
    const due = this.owed(council, key);
    const handedInAt = due === "reply" ? member.asked!.answeredAt : due && member.answers[due]?.at;
    const live = !!view && !view.archived;
    if (due && handedInAt !== undefined) {
      // Handing in ends the round for a member, whatever it left running.
      if (live && view.generating) {
        if (this.control.now() - handedInAt! < HAND_IN_GRACE_MS) return true;
        await this.control.interrupt(item.sessionId!).catch(() => undefined);
      }
      await this.control.finish(batch, item, "done", await this.answers.read(batch.id, key, due));
      return true;
    }
    if (!live || view.pendingPermissions > 0) return false;
    const { current } = member;
    if (current?.stopped && (view.writtenToAt ?? 0) > current.stopped.at) delete current.stopped;
    if (current?.waitingSince !== undefined) {
      // Not for a turn its own timer or command started: one that keeps waking it would never let it be due.
      current.waitingSince = Math.max(current.waitingSince, view.writtenToAt ?? 0, view.subagentsActiveAt ?? 0);
    }
    if (view.generating) return true;
    if (due) await this.settleIdle(batch, item, member, due, view);
    // It owes nothing: someone talked to it, or a timer of its own fired, which is not for the asker.
    else if ((item.turnEndedAt ?? 0) >= (item.sentAt ?? 0)) await this.control.finish(batch, item, "done", "");
    return true;
  }

  /** A turn of a member ended, perhaps because the user, the asker or its leader stopped it (`byHand`). */
  turnEnded(batch: Batch, item: BatchItem, outcome: { byHand?: boolean; durationMs?: number }): void {
    const council = batch.council!;
    const key = item.key;
    const due = this.owed(council, key);
    if (!due || this.handedIn(council, key, due)) return;
    const progress = this.progressOf(council.members[key]!, item);
    if (outcome.byHand) progress.stopped = { at: this.control.now() };
    // It worked this long, whatever started the turn, so its wait for its own things starts again.
    if ((outcome.durationMs ?? 0) >= WORK_TURN_MS) delete progress.waitingSince;
  }

  /** The batch manager gave a member up for lack of progress, not for a failed turn. */
  noteStuck(batch: Batch, item: BatchItem): void {
    this.progressOf(batch.council!.members[item.key]!, item).stuck = true;
  }

  /**
   * A member whose session looks idle has not handed in. A turn that ended says nothing about this
   * answer (it may have been about something else), so only a reply marked as the answer counts;
   * otherwise the member is reminded, and a fresh session is due when that does not help.
   */
  private async settleIdle(
    batch: Batch,
    item: BatchItem,
    member: CouncilMember,
    due: CouncilAnswerKind,
    view: MemberView,
  ): Promise<void> {
    const sessionId = item.sessionId!;
    const progress = this.progressOf(member, item);
    if (progress.stopped) return;
    const now = this.control.now();
    const reply = answerInReply(this.control.lastReply(sessionId) ?? "", due);
    if (reply) {
      // It answers in words because it cannot hand in, so it could not be told of an addition that way.
      delete progress.unread;
      await this.handIn(batch, item, due, reply);
      await this.control.finish(batch, item, "done", reply);
      return;
    }
    const sentAt = item.sentAt ?? item.startedAt ?? now;
    const turnEnded = (item.turnEndedAt ?? 0) >= sentAt;
    const quietMs = now - Math.max(sentAt, item.turnEndedAt ?? 0, view.lastActivityAt, progress.queuedUntil ?? 0);
    if (turnEnded && item.turnFailed) return this.failedTurn(batch, item, progress, "its turn failed");
    if (!turnEnded && !view.processRunning && quietMs >= PROCESS_GONE_MS) {
      return this.failedTurn(batch, item, progress, "its process stopped before its turn ended");
    }
    if (view.queuedForSlot) {
      // Others hold what it waits for: its own clocks start once it is through.
      progress.queuedUntil = now;
      delete progress.waitingSince;
      return;
    }
    const ownWait = !!view.queuedInput || this.control.hasResumeSource(sessionId);
    if (ownWait) progress.waitingSince ??= now;
    else delete progress.waitingSince;
    const verdict = idleVerdict({
      turnEnded,
      quietMs,
      reminders: progress.reminders ?? 0,
      ...(ownWait ? { ownWaitMs: now - Math.max(progress.waitingSince!, sentAt) } : {}),
    });
    if (verdict === "wait") return;
    if (verdict === "remind") {
      progress.reminders = (progress.reminders ?? 0) + 1;
      item.sentAt = now;
      this.control.send(sessionId, handInReminder(due, ownWait), COUNCIL_MESSAGE_SOURCE);
      return;
    }
    progress.stuck = true;
    item.note = "did not hand in an answer after being reminded";
    await this.control.finish(batch, item, "failed", "");
  }

  /** A failed turn is not a stuck member: it goes on in the same session, after a while when it keeps failing. */
  private async failedTurn(batch: Batch, item: BatchItem, progress: CouncilMemberProgress, reason: string) {
    const now = this.control.now();
    const quick = now - (item.startedAt ?? now) < QUICK_FAILURE_MS;
    const wait = RETRY_WAITS_MS[quick ? (progress.quickFailures ?? 0) : 0];
    progress.quickFailures = quick ? (progress.quickFailures ?? 0) + 1 : 1;
    progress.failures = (progress.failures ?? 0) + 1;
    if (wait === undefined || progress.failures > MAX_FAILURES) progress.stuck = true;
    else progress.failed = { reason, retryAt: now + wait };
    item.note = progress.stuck ? "its turns kept failing" : reason;
    await this.control.finish(batch, item, "failed", "");
  }

  /** Continue, replace or drop members that failed, start the next round when this one is over, and deliver. */
  advance(batch: Batch): Promise<void> {
    return this.enqueue(batch, () => this.step(batch));
  }

  /** The caller wants a member that still owes its answer replaced now. */
  replace(batch: Batch, item: BatchItem): Promise<void> {
    return this.enqueue(batch, async () => {
      const round = this.unanswered(batch, item);
      if (round === "reply") throw new Error("The council is over; ask another member, or call a new council.");
      // Off the running items before anything waits, so a check of the old session does not count against the member.
      item.state = "cancelled";
      item.note = "replaced on request";
      if (item.sessionId) await this.control.interrupt(item.sessionId).catch(() => undefined);
      await this.takeOver(batch, item, round);
      await this.control.savedAndPump(batch);
    });
  }

  /** The caller wants a member that was stopped by hand, or waits after a failed turn, to go on now. */
  continueNow(batch: Batch, item: BatchItem): Promise<void> {
    return this.enqueue(batch, async () => {
      const due = this.unanswered(batch, item);
      const progress = this.progressOf(batch.council!.members[item.key]!, item);
      if (!progress.stopped && !progress.failed) throw new Error("It is not stopped: it is still working.");
      delete progress.stopped;
      await this.goOn(batch, item, due);
      await this.control.savedAndPump(batch);
    });
  }

  /**
   * The caller adds something while the council runs: to the question, or with `only` for one
   * member. Every message from now on carries it to whom it is for. A member at work also gets it
   * at once; one whose final is in revises it, for which a council that is merging goes back a
   * round. Only a message for the merger alone is about the merge itself.
   */
  add(batch: Batch, text: string, only?: string): Promise<CouncilAdditionResult> {
    return this.enqueue(batch, async () => {
      const council = batch.council!;
      const round = council.phase;
      if (!isCouncilRunning(round)) throw new Error("The council is over; ask members with `takode council ask`.");
      if (round === "merge" && council.members[council.merger!]!.answers.merge) {
        throw new Error(
          "The merged answer is in and reaches you in a moment. Add to it yourself, or ask members with `takode council ask` then.",
        );
      }
      if (only && council.members[only]!.missing) {
        throw new Error(`${councilMemberName(council, only)} dropped out of this council.`);
      }
      const added: CouncilAddition = { text, ...(only ? { member: only } : {}) };
      council.additions = [...(council.additions ?? []), added];
      const merger = council.merger;
      if (round === "merge" && only !== merger) {
        council.phase = "critique";
        delete council.merger;
      }
      const members: CouncilAdditionResult["members"] = {};
      for (const key of only ? [only] : keysOf(council))
        members[key] = await this.addFor(batch, key, round, added, key === merger);
      await this.control.savedAndPump(batch);
      return { round, members };
    });
  }

  private async addFor(
    batch: Batch,
    key: string,
    round: CouncilRound,
    added: CouncilAddition,
    merging: boolean,
  ): Promise<CouncilAdditionEffect> {
    const member = batch.council!.members[key]!;
    const item = itemOf(batch, key);
    if (member.missing) return "dropped";
    if (round === "answer" && member.answers.answer) return "final";
    const revises = batch.council!.phase === "critique" && !!member.answers.critique;
    if (revises) {
      const stopped = member.current?.stopped;
      member.earlierFinal = member.answers.critique;
      delete member.answers.critique;
      member.current = { since: this.control.now(), ...(stopped ? { stopped } : {}) };
      if (!item.sessionId || item.state === "starting") {
        // A fresh session was about to merge.
        item.pendingMessage = await this.openingFor(batch, key, "critique");
        return "revises";
      }
      if (item.state !== "running") {
        this.control.queueRound(batch, item, reviseFinalMessage(added, merging));
        return "revises";
      }
    }
    const message = revises ? reviseFinalMessage(added, merging) : additionMessage(added, round);
    if (item.state === "running") {
      const progress = this.progressOf(member, item);
      progress.unread = [...(progress.unread ?? []), message];
      if (progress.stopped) return "stopped";
      item.sentAt = this.control.now();
      this.control.send(item.sessionId!, message, COUNCIL_MESSAGE_SOURCE);
    } else if (item.pendingMessage) {
      item.pendingMessage = `${item.pendingMessage}\n\n${message}`;
    }
    // Otherwise it has yet to start, or goes on after a failed turn: that message carries every addition.
    return revises ? "revises" : "now";
  }

  /** Asks a member a follow-up after the council ended; its reply reaches the asker when it is handed in. */
  ask(batch: Batch, item: BatchItem, question: string): void {
    const member = batch.council!.members[item.key]!;
    member.asked = { question };
    member.current = { since: this.control.now() };
    this.control.queueRound(batch, item, followUpMessage(question));
  }

  /** What a member is asked for now: the round's answer, or the reply to a follow-up; null for nothing. */
  private owed(council: Council, key: string): CouncilAnswerKind | null {
    const phase = council.phase;
    if (isCouncilRunning(phase)) return this.taking(council, phase).includes(key) ? phase : null;
    return council.members[key]!.asked ? "reply" : null;
  }

  private handedIn(council: Council, key: string, due: CouncilAnswerKind): boolean {
    const member = council.members[key]!;
    return due === "reply" ? member.asked?.answeredAt !== undefined : !!member.answers[due];
  }

  /** The answer a member still owes; throws when there is none. */
  private unanswered(batch: Batch, item: BatchItem): CouncilAnswerKind {
    const key = item.key;
    const due = this.owed(batch.council!, key);
    if (!due || this.handedIn(batch.council!, key, due)) {
      throw new Error(`${councilMemberName(batch.council!, key)} is not working on an answer now.`);
    }
    return due;
  }

  private progressOf(member: CouncilMember, item: BatchItem): CouncilMemberProgress {
    member.current ??= { since: item.startedAt ?? this.control.now() };
    return member.current;
  }

  private enqueue<T>(batch: Batch, run: () => Promise<T>): Promise<T> {
    const result = (this.steps.get(batch.id) ?? Promise.resolve()).then(run);
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    this.steps.set(batch.id, settled);
    void settled.then(() => {
      if (this.steps.get(batch.id) === settled) this.steps.delete(batch.id);
    });
    return result;
  }

  /** What an archived member's conversation keeps beside the brief: its answers, which the user may open it for. */
  async archiveNote(batch: Batch, item: BatchItem): Promise<string> {
    const key = item.key;
    const answers = await Promise.all(
      COUNCIL_ROUNDS.filter((round) => batch.council!.members[key]!.answers[round]).map(async (round) => {
        const kind = { answer: "First answer", critique: "Final answer", merge: "Merged answer" }[round];
        return `# ${kind}\n\n${await this.answers.read(batch.id, key, round)}`;
      }),
    );
    return [
      `${COUNCIL_MESSAGE_TAG} ${councilMemberName(batch.council!, key)}'s answers in "${batch.council!.title}". Takode kept these and the brief when it archived this session.`,
      ...answers,
      ...(item.transcript
        ? [
            `The full transcript is in ${item.transcript} on the Takode server's machine, until the council has been over for a month.`,
          ]
        : []),
    ].join("\n\n");
  }

  private async step(batch: Batch): Promise<void> {
    const council = batch.council!;
    if (batch.closedAt) return;
    batch.pending = [];
    let changed = false;
    for (const key of keysOf(council)) {
      const due = this.owed(council, key);
      if (due && !this.handedIn(council, key, due)) changed = (await this.recover(batch, key, due)) || changed;
    }
    const round = council.phase;
    if (isCouncilRunning(round)) {
      const waiting = this.taking(council, round).some(
        (key) => !council.members[key]!.answers[round] || !FINISHED_ITEM_STATES.has(itemOf(batch, key).state),
      );
      if (!waiting) {
        await this.next(batch, round);
        changed = true;
      }
    }
    if (changed) await this.control.savedAndPump(batch);
    await this.deliver(batch);
  }

  /** What a member that owes an answer needs: to go on after a failed turn, a fresh session, or to be left out. */
  private async recover(batch: Batch, key: string, due: CouncilAnswerKind): Promise<boolean> {
    const council = batch.council!;
    const item = itemOf(batch, key);
    const member = council.members[key]!;
    const progress = this.progressOf(member, item);
    if (progress.stopped && !progress.stopped.told) {
      if (this.control.now() - progress.stopped.at < STOPPED_TELL_MS || !this.control.askerCanHear(batch)) return false;
      progress.stopped.told = true;
      const session = suffix(this.control.sessionLabel(item));
      this.control.tellAsker(batch, stoppedMemberMessage(batch.id, council, key, session));
      return true;
    }
    if (!FINISHED_ITEM_STATES.has(item.state)) return false;
    if (progress.failed && !progress.stuck && item.sessionId && !item.archived) {
      if (this.control.now() < progress.failed.retryAt) return false;
      await this.goOn(batch, item, due);
      return true;
    }
    if (due === "reply") {
      member.asked!.failed ??= item.note ?? "its session failed";
      return true;
    }
    if (due === "critique" && member.earlierFinal) {
      // Its final from before the addition is worth more than none; the merger knows of the addition.
      member.answers.critique = member.earlierFinal;
      delete member.earlierFinal;
      return true;
    }
    if (!member.replaced) {
      await this.takeOver(batch, item, due);
      return true;
    }
    member.missing = { round: due, reason: item.note ?? "its session failed" };
    // Or a request that comes back to life after a restart would answer long after it dropped out.
    await this.control.archive(batch, item);
    return true;
  }

  /** Let a member go on in its own session: from where it was, or with the whole message if that never reached it. */
  private async goOn(batch: Batch, item: BatchItem, due: CouncilAnswerKind): Promise<void> {
    const key = item.key;
    const progress = this.progressOf(batch.council!.members[key]!, item);
    delete progress.failed;
    delete progress.unread;
    const reached = this.control.lastProgressAt(item.sessionId!) >= progress.since;
    this.control.queueRound(
      batch,
      item,
      reached ? continueMessage(due, additionsFor(batch.council!, key)) : await this.messageFor(batch, key, due),
    );
  }

  /** The message that asks a member for an answer, as it was first sent. */
  private async messageFor(batch: Batch, key: string, due: CouncilAnswerKind): Promise<string> {
    const council = batch.council!;
    const added = additionsFor(council, key);
    if (due === "answer") return `${memberBrief(batch, key)}\n\n${ANSWER_ROUND_TASK}`;
    if (due === "critique") return critiqueRoundMessage(others(await this.read(batch, "answer"), key), added);
    if (due === "merge") return mergeRoundMessage(others(await this.finals(batch), key), missingLines(council), added);
    return followUpMessage(council.members[key]!.asked!.question);
  }

  /** The members whose answer a round waits for. */
  private taking(council: Council, round: CouncilRound): string[] {
    return keysOf(council).filter((key) => {
      const member = council.members[key]!;
      if (member.missing) return false;
      if (round === "answer") return true;
      return round === "critique" ? !!member.answers.answer : council.merger === key;
    });
  }

  private async next(batch: Batch, round: CouncilRound): Promise<void> {
    const council = batch.council!;
    if (round === "answer") {
      const first = await this.read(batch, "answer");
      if (first.length < 2) {
        const who = first[0] ? `Only ${councilMemberName(council, first[0].member)}` : "No member";
        return this.end(batch, "failed", `${who} answered`);
      }
      council.phase = "critique";
      for (const { member } of first) await this.startRound(batch, member, "critique");
      return;
    }
    if (round === "merge" && council.members[council.merger!]!.answers.merge) return this.end(batch, "done");
    // Round two is over, or the merger dropped out: a member with a final of its own merges.
    const able = keysOf(council).filter(
      (key) => !council.members[key]!.missing && council.members[key]!.answers.critique,
    );
    const merger = able[0];
    if (!merger) {
      return this.end(batch, "failed", round === "merge" ? "No member could merge" : "No member finished round two");
    }
    council.phase = "merge";
    council.merger = merger;
    await this.startRound(batch, merger, "merge");
  }

  private async startRound(batch: Batch, key: string, round: CouncilRound): Promise<void> {
    batch.council!.members[key]!.current = { since: this.control.now() };
    this.control.queueRound(batch, itemOf(batch, key), await this.messageFor(batch, key, round));
  }

  /** A fresh session of the same model takes the member's place, once per council. */
  private async takeOver(batch: Batch, item: BatchItem, round: CouncilRound): Promise<void> {
    const key = item.key;
    const member = batch.council!.members[key]!;
    await this.control.startOver(
      batch,
      item,
      round === "answer" ? undefined : await this.openingFor(batch, key, round),
    );
    // Only now: a server that stops before this finds the member not replaced yet, and does it again.
    member.replaced = true;
    member.current = { since: this.control.now() };
  }

  /** What a fresh session that joins after round one gets first. */
  private async openingFor(batch: Batch, key: string, round: "critique" | "merge"): Promise<string> {
    const pool = round === "critique" ? await this.read(batch, "answer") : await this.finals(batch);
    const own = pool.find((answer) => answer.member === key) ?? null;
    return takeOverMessage(
      councilBrief(batch.preamble, [], batch.council!.members[key]!.focus),
      own,
      await this.messageFor(batch, key, round),
    );
  }

  private end(batch: Batch, phase: "done" | "failed", failure?: string): void {
    const council = batch.council!;
    council.phase = phase;
    council.endedAt = this.control.now();
    if (failure) council.failure = failure;
    council.resultPending = true;
  }

  /** Send the asker the result, and what members reply to follow-ups. */
  private async deliver(batch: Batch): Promise<void> {
    const council = batch.council!;
    if (isCouncilRunning(council.phase)) return;
    const replied = keysOf(council).filter((key) => {
      const asked = council.members[key]!.asked;
      return asked && (asked.failed || asked.answeredAt) && FINISHED_ITEM_STATES.has(itemOf(batch, key).state);
    });
    if ((!council.resultPending && replied.length === 0) || !this.control.askerCanHear(batch)) return;
    if (council.resultPending) {
      const sessions = Object.fromEntries(batch.items.map((item) => [item.key, this.control.sessionLabel(item)]));
      this.control.tellAsker(
        batch,
        resultMessage({
          id: batch.id,
          council,
          sessions,
          merged: council.phase === "done" ? await this.answers.read(batch.id, council.merger!, "merge") : null,
          finals: await this.finals(batch),
        }),
      );
      council.resultPending = false;
    }
    for (const key of replied) {
      const member = council.members[key]!;
      const who = `${councilMemberName(council, key)}${suffix(this.control.sessionLabel(itemOf(batch, key)))}`;
      const reply = member.asked!.answeredAt
        ? `replied.\n\n${await this.answers.read(batch.id, key, "reply")}`
        : `did not reply (${member.asked!.failed}).`;
      this.control.tellAsker(batch, `${COUNCIL_MESSAGE_TAG} ${council.title}: ${who} ${reply}`);
      delete member.asked;
    }
    await this.control.savedAndPump(batch);
  }

  /** What each member handed in for a round. */
  private read(batch: Batch, round: CouncilRound): Promise<NamedAnswer[]> {
    const council = batch.council!;
    return Promise.all(
      keysOf(council)
        .filter((member) => council.members[member]!.answers[round])
        .map(async (member) => ({
          member,
          name: councilMemberName(council, member),
          round,
          text: await this.answers.read(batch.id, member, round),
        })),
    );
  }

  /** Every member's final, or the first answer of one that dropped out before its final. */
  private async finals(batch: Batch): Promise<NamedAnswer[]> {
    const finals = await this.read(batch, "critique");
    const first = await this.read(batch, "answer");
    return [...finals, ...first.filter((answer) => !finals.some((final) => final.member === answer.member))];
  }
}

/** Whether an idle member that has not handed in is waited for, reminded, or stuck. */
export function idleVerdict(member: {
  /** Its turn ended after the latest message to it. */
  turnEnded: boolean;
  /** How long nothing has come from it. */
  quietMs: number;
  /** How often it was reminded already. */
  reminders: number;
  /** How long it has waited for a command, timer or message of its own; absent when it waits for none. */
  ownWaitMs?: number;
}): "wait" | "remind" | "stuck" {
  const { turnEnded, quietMs, reminders, ownWaitMs } = member;
  if (ownWaitMs !== undefined) {
    // What it waits for may be needed, or be a command or timer it forgot.
    if (quietMs >= STUCK_MS) return reminders === 0 ? "remind" : "stuck";
    if (ownWaitMs < OWN_WAIT_MS) return "wait";
    return reminders < MAX_REMINDERS ? "remind" : "stuck";
  }
  // Nothing came back to the latest message at all.
  if (!turnEnded) return quietMs < STUCK_MS ? "wait" : "stuck";
  if (quietMs < IDLE_GRACE_MS) return "wait";
  return reminders < MAX_REMINDERS ? "remind" : "stuck";
}

/** The council's members in the user's order: the first one also merges when it can. */
function keysOf(council: Council): string[] {
  return Object.keys(council.members);
}

/** What the caller added that this member is to know of. */
function additionsFor(council: Council, key: string): CouncilAddition[] {
  return (council.additions ?? []).filter((added) => !added.member || added.member === key);
}

function itemOf(batch: Batch, key: string): BatchItem {
  return batch.items.find((item) => item.key === key)!;
}

function others(answers: readonly NamedAnswer[], member: string): NamedAnswer[] {
  return answers.filter((answer) => answer.member !== member);
}

function suffix(label: string | undefined): string {
  return label ? ` (${label})` : "";
}

/** The members of a new council by their keys, none of whom has answered yet. */
export function newCouncilMembers(
  members: readonly { key: string; name: string; focus?: string }[],
): Record<string, CouncilMember> {
  return Object.fromEntries(
    members.map(({ key, name, focus }) => [key, { name, ...(focus ? { focus } : {}), answers: {} }]),
  );
}

/** What a member starts from: the brief, what the caller added for it, and its own focus. */
export function memberBrief(batch: Batch, key: string): string {
  const council = batch.council!;
  return councilBrief(batch.preamble, additionsFor(council, key), council.members[key]!.focus);
}
