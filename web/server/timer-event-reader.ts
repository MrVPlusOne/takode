import type { TimerCondition, TimerWaitStep } from "../shared/timer-events.js";

/** Sessions cut off by a restart get their continuation within this time; until then none counts as finished. */
const IDLE_SETTLE_AFTER_START_MS = 2 * 60_000;

/** Where an awaited event stands now. */
export interface TimerEventReading {
  steps: TimerWaitStep[];
  /** Why the event can no longer happen, as a sentence without its period; the wait then ends. */
  impossible?: string;
}

/** Where a quest's commits are: in the running server, only on its branch, on neither, or not known now. */
export type CommitLocation = "running" | "landed" | "absent" | "unknown";

export interface TimerEventReaderDeps {
  serverStartedAt: number;
  getQuest(questId: string): Promise<{ status: string; cancelled?: boolean; commitShas?: string[] } | null>;
  locateCommits(shas: readonly string[]): Promise<CommitLocation>;
  /** A session by number; `finished` when it is between turns and nothing will start its next one. */
  getSession(sessionNum: number): { id: string; archived: boolean; finished: boolean } | null;
  getMachine(name: string): Promise<{ online: boolean } | null>;
  now?: () => number;
}

/**
 * Reads the events timers wait for. Each event is one question about the
 * present ("does it hold now?"), asked again at every timer sweep, so nothing
 * is missed while the server is down and a new event needs only its own case.
 */
export class TimerEventReader {
  constructor(private readonly deps: TimerEventReaderDeps) {}

  /** `wait` names the waiting session and when its wait began, which `restart` counts from. */
  async read(condition: TimerCondition, wait: { sessionId: string; since: number }): Promise<TimerEventReading> {
    const target = condition.target ?? "";
    switch (condition.event) {
      case "restart":
        return this.deps.serverStartedAt > wait.since ? done("Takode restarted") : missing("your next Restart Server");
      case "done":
        return this.readDone(target);
      case "live":
        return this.readLive(target);
      case "idle":
        return this.readIdle(target, wait.sessionId);
      case "online": {
        const machine = await this.deps.getMachine(target);
        if (!machine) return impossible(`No machine is named ${target}`);
        return machine.online ? done(`${target} is online`) : missing(`${target} to come online`);
      }
    }
  }

  private async readDone(questId: string): Promise<TimerEventReading> {
    const quest = await this.deps.getQuest(questId);
    if (!quest) return impossible(`${questId} does not exist`);
    if (quest.cancelled) return done(`${questId} was cancelled`);
    return quest.status === "done" ? done(`${questId} is done`) : missing(`${questId} to finish`);
  }

  private async readLive(questId: string): Promise<TimerEventReading> {
    const restart = { text: "your next Restart Server", done: false };
    const quest = await this.deps.getQuest(questId);
    if (!quest) return impossible(`${questId} does not exist`);
    if (quest.cancelled) return impossible(`${questId} was cancelled`);
    // A quest still open can land more, so only a finished one's change is complete.
    if (quest.status !== "done") return { steps: [{ text: `${questId} to land`, done: false }, restart] };
    switch (await this.deps.locateCommits(quest.commitShas ?? [])) {
      case "running":
        return done(`${questId} is live`);
      case "landed":
        return { steps: [{ text: `${questId} landed`, done: true }, restart] };
      case "absent":
        return impossible(`${questId} is done, but none of its commits are on the branch this Takode server runs`);
      case "unknown":
        return missing(`Takode to find ${questId}'s commits on its branch`);
    }
  }

  private readIdle(target: string, waiterId: string): TimerEventReading {
    const session = this.deps.getSession(Number(target.slice(1)));
    if (!session) return impossible(`Session ${target} does not exist`);
    if (session.id === waiterId) return impossible("A session cannot wait for itself to finish");
    if (session.archived) return done(`${target} was archived`);
    const settled = (this.deps.now ?? Date.now)() - this.deps.serverStartedAt >= IDLE_SETTLE_AFTER_START_MS;
    return settled && session.finished ? done(`${target} finished its work`) : missing(`${target} to finish its work`);
  }
}

function done(text: string): TimerEventReading {
  return { steps: [{ text, done: true }] };
}

function missing(text: string): TimerEventReading {
  return { steps: [{ text, done: false }] };
}

function impossible(reason: string): TimerEventReading {
  return { steps: [], impossible: reason };
}
