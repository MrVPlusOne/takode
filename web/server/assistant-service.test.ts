import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { BrowserIncomingMessage, SessionNotification } from "./session-types.js";
import { questSources } from "./quest-source-index.js";
import { DAY, NOW, setupAssistant, userMessage, type Quest } from "./test-fixtures/assistant-service-fixture.js";

/**
 * The assistant on disposable state: one agent for every leader, told what changed as soon as it is
 * idle (each leader's news under its own heading), started only when there is something to tell;
 * its turns, reminders and failures; its notes for leaders; and, with the assistant order on, the
 * labels it is asked for. (Its store: assistant-store.test.ts. Its commands: routes/assistant.test.ts.)
 */

let root: string;
let flushes: Array<() => Promise<void>> = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "assistant-"));
  flushes = [];
});

afterEach(async () => {
  vi.useRealTimers();
  // Saves run in the background; let them finish before the folder goes.
  await Promise.all(flushes.map((flush) => flush()));
  await rm(root, { recursive: true, force: true });
});

async function setup(options: Parameters<typeof setupAssistant>[1] = {}) {
  const env = await setupAssistant(root, options);
  flushes.push(
    () => env.store.flush(),
    () => env.threads.flush(),
  );
  return env;
}

/** An open question of a leader to the user, in a quest's thread. */
function question(id: string, threadKey: string, at = Date.now()): SessionNotification {
  return {
    id,
    category: "needs-input",
    summary: `Question ${id}`,
    timestamp: at,
    messageId: null,
    threadKey,
    done: false,
  } as SessionNotification;
}

describe("assistant service", () => {
  it("starts no assistant until there is news, and none on a server without leaders", async () => {
    // A server with no leaders never runs one; with leaders, it starts with the first message.
    const empty = await setup({ leaders: [], assistantOrder: true });
    empty.service.labelBacklog();
    expect(await empty.service.deliver()).toBe("nothing");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(empty.created).toEqual([]);
    vi.useRealTimers();

    const { service, created, injected } = await setup();
    expect(await service.deliver()).toBe("nothing");
    expect(created).toEqual([]);
    service.resultArrived({ leaderId: "leader", threadKey: "q-1", kind: "answer", text: "T7 is live." });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(created).toEqual(["assistant-1"]);
    expect(injected).toEqual([{ sessionId: "assistant-1", text: expect.stringContaining("T7 is live.") }]);
  });

  it("sends every leader's news in one message under its heading, and holds later news until its turn ends", async () => {
    // One agent for all leaders: the refs under a heading belong to that leader. While it works, news
    // waits for its turn to end instead of interrupting it.
    const { service, injected, busy } = await setup();
    service.resultArrived({ leaderId: "leader", threadKey: "q-1", kind: "answer", text: "T7 is live." });
    service.resultArrived({ leaderId: "other", threadKey: "q-2", kind: "report", text: "PV v4 audit." });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(injected).toHaveLength(1);
    const text = injected[0]!.text;
    expect(text).toMatch(/^Update:\n/);
    expect(text.indexOf('## #7 "Daily Leader"')).toBeLessThan(text.indexOf("T7 is live."));
    expect(text.indexOf('## #9 "Data Leader"')).toBeLessThan(text.indexOf("PV v4 audit."));
    expect(text.indexOf("T7 is live.")).toBeLessThan(text.indexOf('## #9 "Data Leader"'));

    busy.add("assistant-1");
    service.resultArrived({ leaderId: "other", threadKey: "q-3", kind: "answer", text: "Third." });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(injected).toHaveLength(1);
    busy.clear();
    await service.turnEnded("assistant-1");
    expect(injected).toHaveLength(2);
    // Only the leader with news gets a heading.
    expect(injected[1]!.text).toContain('## #9 "Data Leader"');
    expect(injected[1]!.text).not.toContain("Daily Leader");
  });

  it("asks it to name a thread the user just started at once, and reminds it once until named", async () => {
    // The leader answers a new thread right away, so its name has to come quickly.
    const { service, injected, threads, leader } = await setup();
    const fresh = threads.startThread({
      space: "Acme",
      name: "Sidebar is slow",
      leaderId: "leader",
      firstMessage: "The sidebar is slow to open on my phone.",
    });
    leader.messageHistory.push(userMessage("The sidebar is slow to open on my phone.", fresh.address!, Date.now()));
    // As the topic service records the user's first message in it, which runs first on each save.
    threads.threadWritten(fresh.id, Date.now());
    service.sessionSaved("leader");
    await vi.advanceTimersByTimeAsync(0);
    const text = injected.at(-1)!.text;
    expect(text).toContain(`New threads:\n- ${fresh.address}: "The sidebar is slow to open on my phone."`);
    // A turn that ends without naming it gets one reminder; once named, nothing is left.
    await service.turnEnded("assistant-1");
    expect(injected.at(-1)!.text).toContain(`${fresh.address} has no name yet`);
    threads.rename(fresh.id, "Sidebar slow to open on the phone", "agent", true);
    await service.turnEnded("assistant-1");
    injected.length = 0;
    expect(await service.deliver()).toBe("nothing");
  });

  it("asks once a thread settled whether it continues an earlier one, with where it was opened", async () => {
    // Joins wait until the thread settles, when where its request went is known, and the assistant
    // hears where it was opened (not what it continues). Earlier threads are the candidates.
    const { service, injected, threads } = await setup();
    const earlier = threads.startThread({ space: "Acme", name: "Collapsed composer sits low", leaderId: "leader" });
    threads.threadWritten(earlier.id, Date.now());
    threads.markThreadsJoinChecked([earlier.id]);
    const fresh = threads.startThread({
      space: "Acme",
      name: "Composer height",
      leaderId: "leader",
      startedFrom: "q-2938",
      firstMessage: "The composer is a little high now when the keyboard is closed.",
    });
    threads.threadWritten(fresh.id, Date.now() + 1);
    threads.rename(fresh.id, "Composer height with the keyboard closed", "agent", true);
    questSources.record([
      {
        questId: "q-5",
        relationships: { startedFrom: { sessionId: "leader", messageId: "m", threadKey: fresh.key, timestamp: 1 } },
      },
    ]);
    service.threadRead("leader", fresh.address!);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const text = injected.at(-1)!.text;
    expect(text).toContain(
      `Settled threads:\n- ${fresh.address} "Composer height with the keyboard closed"; opened while viewing q-2938; its requests went to q-5`,
    );
    expect(text.split("Earlier threads:")[1]).toContain(`- ${earlier.address} "Collapsed composer sits low"`);
    await service.turnEnded("assistant-1");
    injected.length = 0;
    expect(await service.deliver()).toBe("nothing");
  });

  it("lists each thread's new results once, with the request they answer and the open Your turn marks", async () => {
    // Every result since the last message, oldest first, so an answer that leaves a step to the user
    // still reaches the assistant when its quest finishes a minute later; the request tells it whether
    // the step is the user's, and the open marks come along so other work can settle one.
    const { service, injected, store, leader } = await setup();
    leader.messageHistory.push({
      ...userMessage("Research the landscape first, then we brainstorm milestones together", "q-1", Date.now()),
      leaderUserMessageId: "u7",
    } as unknown as BrowserIncomingMessage);
    const index = leader.messageHistory.length - 1;
    leader.state.leaderYourTurn = {
      "q-2": { note: "Choose a first milestone", setAt: Date.now() },
      "q-3": { note: "Pick a flight", setAt: Date.now(), endedAt: Date.now(), endedBy: "done" },
    } as never;
    // Work still running in a thread goes with its results and its mark: a step there waits unless
    // the assistant labels it `ready`, so it needs to know.
    leader.state.leaderThreadStatuses = {
      "q-1": { kind: "waiting", summary: "ep11 recording" },
      "q-2": { kind: "waiting", summary: "captions being fixed" },
    } as never;
    service.resultArrived({ leaderId: "leader", threadKey: "q-1", kind: "answer", text: "First answer." });
    service.resultArrived({
      leaderId: "leader",
      threadKey: "Q-1",
      kind: "report",
      text: "Roadmap: three milestones.",
      answerTo: ["u7"],
    });
    // Main has no line of its own.
    service.resultArrived({ leaderId: "leader", threadKey: "main", kind: "answer", text: "Log answer." });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(injected).toHaveLength(1);
    const text = injected[0]!.text;
    expect(text).toContain(
      "New results:\n- q-1 (still working: ep11 recording), 2 results, oldest first:\n  - answer: First answer.\n  - report: Roadmap: three milestones.",
    );
    expect(text).toContain(
      `    Request: "Research the landscape first, then we brainstorm milestones together" ([message](session:7:${index}))`,
    );
    expect(text).not.toContain("Log answer.");
    expect(text).toContain("Your turn:\n");
    expect(text).toMatch(/- q-2 since .*: Choose a first milestone \(still working: captions being fixed\)/);
    expect(text).not.toContain("q-3");
    expect(store.resultsToLine("leader")).toEqual([]);
  });

  it("shows a long answer's beginning and end, and a finished quest's wrap-up", async () => {
    // Leaders put the step that is the user's at the end ("Scaling it up is your call").
    const { service, injected, quests } = await setup();
    const findings = Array.from({ length: 80 }, (_, row) => `Row ${row} lands in stretch.`).join(" ");
    service.resultArrived({
      leaderId: "leader",
      threadKey: "q-90",
      kind: "answer",
      text: `**Real software is the hard form.** ${findings}\n\nScaling it up is your call.`,
    });
    quests.push({
      ...{ questId: "q-90", title: "Spec-writing pilot", createdAt: NOW, leaderSessionId: "leader", status: "done" },
      debriefTldr: "Stretch-heavy; gate on fairness first.",
    } as Quest);
    service.resultArrived({ leaderId: "leader", threadKey: "q-90", kind: "quest-complete", text: "q-90 ready" });
    await vi.advanceTimersByTimeAsync(30_000);
    const text = injected.at(-1)!.text;
    expect(text).toContain('- q-90 "Spec-writing pilot", 2 results, oldest first:');
    expect(text).toContain("  - answer: **Real software is the hard form.** Row 0 lands in stretch.");
    expect(text).toMatch(/ … .*Row 79 lands in stretch\. Scaling it up is your call\.\n/);
    expect(text).not.toContain("Row 20 lands");
    expect(text).toContain("  - finished: Stretch-heavy; gate on fairness first.");
  });

  it("tells it what the user told any leader since its last message, once, and never as news alone", async () => {
    // What the user said elsewhere may settle a mark; it comes with other news, not on its own.
    const { service, injected, sessions } = await setup();
    const other = sessions.get("other")!;
    other.messageHistory.push(userMessage("Republish the Lean tutorial with slides: true", "q-9", Date.now() - 1000));
    expect(await service.deliver()).toBe("nothing");
    service.resultArrived({ leaderId: "leader", threadKey: "q-1", kind: "answer", text: "T7 is live." });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(injected).toHaveLength(1);
    // Shown in the machine's own time zone.
    const said = new Date(NOW - 1000).toLocaleString("en-US", {
      ...{ month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
    });
    expect(injected[0]!.text).toContain(
      `User said:\n- ${said}, #9 q-9 ([message](session:9:0)): "Republish the Lean tutorial with slides: true"`,
    );
    await service.turnEnded("assistant-1");
    vi.advanceTimersByTime(60_000);
    other.messageHistory.push(userMessage("Thanks", "main", Date.now()));
    service.resultArrived({ leaderId: "other", threadKey: "q-9", kind: "answer", text: "Republished." });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(injected).toHaveLength(2);
    expect(injected[1]!.text).toContain('"Thanks"');
    expect(injected[1]!.text).not.toContain("Republish the Lean tutorial");
  });

  // Leaders close a quest a few minutes after its final answer. While the user has yet to read that
  // answer, the quest finishing changes neither its label nor its mark, so it costs no turn of its
  // own: it goes with the next update, 10 minutes later at most. Once the answer was read, the finished
  // quest is what the row stands for, and goes at once like any result.
  it("lets a finished quest whose answer is still unread go along with the next update", async () => {
    const { service, injected, leader } = await setup();
    const answer = {
      id: "n-1",
      category: "review",
      unreadReason: "answer",
      threadKey: "q-1",
      timestamp: Date.now(),
      done: false,
    } as SessionNotification;
    leader.notifications = [answer];
    const finished = () =>
      service.resultArrived({ leaderId: "leader", threadKey: "q-1", kind: "quest-complete", text: "q-1 ready" });
    finished();
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(injected).toEqual([]);
    service.resultArrived({ leaderId: "leader", threadKey: "q-2", kind: "answer", text: "T7 is live." });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(injected).toHaveLength(1);
    expect(injected[0]!.text).toContain("- q-1, finished: q-1 ready");
    expect(injected[0]!.text).toContain("- q-2, answer: T7 is live.");
    await service.turnEnded("assistant-1");

    finished();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(injected).toHaveLength(2);
    await service.turnEnded("assistant-1");

    answer.done = true;
    finished();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(injected).toHaveLength(3);
  });

  it("leaves out archived leaders", async () => {
    const { service, injected, archivedLeaders } = await setup();
    service.resultArrived({ leaderId: "other", threadKey: "q-2", kind: "answer", text: "Before." });
    archivedLeaders.add("other");
    service.resultArrived({ leaderId: "other", threadKey: "q-3", kind: "answer", text: "After." });
    service.resultArrived({ leaderId: "leader", threadKey: "q-1", kind: "answer", text: "Live." });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(injected).toHaveLength(1);
    expect(injected[0]!.text).not.toContain("Data Leader");
    expect(injected[0]!.text).not.toContain("After.");
  });

  it("sends a message again after a failed turn, waiting longer each time, and tells one leader", async () => {
    // A backend that fails at once (no login, an outage) is not sent its message over and over: each
    // failure in a row doubles the wait and other news waits too. One leader hears (the one the user
    // worked with last, not every leader), and a finished turn ends it.
    const { service, injected, notices, sessions } = await setup();
    sessions.get("other")!.messageHistory.push(userMessage("Anything new?", "q-9", Date.now()));
    service.resultArrived({ leaderId: "leader", threadKey: "q-1", kind: "answer", text: "First." });
    await vi.advanceTimersByTimeAsync(30_000);
    const request = injected.at(-1)!.text;
    await service.turnEnded("assistant-1", { unfinished: true });
    expect(service.activity().text).toMatch(/^Its last turn failed; trying again at/);
    service.resultArrived({ leaderId: "leader", threadKey: "q-2", kind: "answer", text: "Second." });
    await vi.advanceTimersByTimeAsync(29_000);
    expect(injected).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(injected).toHaveLength(2);
    expect(injected[1]!.text).toContain("Your last turn was interrupted or failed");
    expect(injected[1]!.text).toContain(request);

    await service.turnEnded("assistant-1", { unfinished: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(injected).toHaveLength(3);
    expect(notices).toEqual([]);
    await service.turnEnded("assistant-1", { unfinished: true });
    expect(notices).toEqual([{ leaderId: "other", text: expect.stringContaining("had its last 3 turns fail") }]);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await service.turnEnded("assistant-1", { unfinished: true });
    expect(notices).toHaveLength(1);

    // A finished turn ends the wait, and what waited goes, "First." included.
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    await service.turnEnded("assistant-1", { unfinished: true });
    await vi.advanceTimersByTimeAsync(8 * 60_000);
    const before = injected.length;
    await service.turnEnded("assistant-1");
    expect(service.activity().text).not.toMatch(/failed/);
    const after = injected
      .slice(before - 1)
      .map((message) => message.text)
      .join("\n");
    expect(after).toContain("First.");
    expect(after).toContain("Second.");
  });

  it("loses nothing through a long outage: given-up messages go again, smaller, once turns work", async () => {
    // Every turn fails for ten hours (an expired login) while results and the user's instructions
    // arrive. A message given up after three sends is unsent again and split; a message of one item
    // is set aside until a turn works. Once turns work, every result and both instructions reach a
    // turn that finished.
    const { service, injected, store } = await setup();
    store.setInstructions("Keep my list short.");
    store.setLeaderInstructions("other", "A draft to post counts as my turn.");
    let failing = true;
    let ended = 0;
    const finished: string[] = [];
    const endTurns = async () => {
      while (ended < injected.length) {
        const message = injected[ended]!;
        ended += 1;
        if (!failing) finished.push(message.text);
        await service.turnEnded(message.sessionId, { unfinished: failing });
      }
    };
    for (let minute = 0; minute < 12 * 60; minute += 1) {
      if (minute < 10 * 60 && minute % 20 === 0) {
        const n = minute / 20 + 1;
        service.resultArrived({
          leaderId: n % 2 ? "leader" : "other",
          threadKey: `q-${n}`,
          kind: "answer",
          text: `R${n}.`,
        });
      }
      if (minute === 10 * 60) failing = false;
      await vi.advanceTimersByTimeAsync(60_000);
      await endTurns();
    }
    const delivered = finished.join("\n");
    for (let n = 1; n <= 30; n += 1) expect(delivered).toContain(`R${n}.`);
    expect(delivered).toContain("Keep my list short.");
    expect(delivered).toContain("A draft to post counts as my turn.");
    expect(store.instructionsSent()).toBe(true);
    expect(service.activity().state).toBe("idle");
  });

  it("drops a message of one item only when it fails alone a second time, after a turn worked", async () => {
    // An item that fails on its own may be what fails: set aside once, tried again after a working
    // turn, and dropped when it fails alone again, so it can't hold the rest back.
    const { service, injected } = await setup();
    service.resultArrived({ leaderId: "leader", threadKey: "q-1", kind: "answer", text: "Poison." });
    await vi.advanceTimersByTimeAsync(30_000);
    const failAll = async (minutes: number) => {
      for (let minute = 0; minute < minutes; minute += 1) {
        const sent = injected.length;
        await vi.advanceTimersByTimeAsync(60_000);
        if (injected.length > sent && injected.at(-1)!.text.includes("Poison.")) {
          await service.turnEnded("assistant-1", { unfinished: true });
        }
      }
    };
    await service.turnEnded("assistant-1", { unfinished: true });
    await failAll(10);
    // Set aside: another result goes and works, which brings Poison. back.
    service.resultArrived({ leaderId: "leader", threadKey: "q-2", kind: "answer", text: "Fine." });
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(injected.at(-1)!.text).toContain("Fine.");
    expect(injected.at(-1)!.text).not.toContain("Poison.");
    await service.turnEnded("assistant-1");
    expect(injected.at(-1)!.text).toContain("Poison.");
    await service.turnEnded("assistant-1", { unfinished: true });
    await failAll(10);
    // Failed alone again: dropped, and news flows.
    const sent = injected.length;
    await service.turnEnded("assistant-1");
    service.resultArrived({ leaderId: "leader", threadKey: "q-3", kind: "answer", text: "Later." });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(injected.length).toBeGreaterThan(sent);
    expect(injected.at(-1)!.text).toContain("Later.");
    expect(injected.at(-1)!.text).not.toContain("Poison.");
  });

  it("carries the newest threads' results first when many wait, and the rest with the next message", async () => {
    // After a long pause one message must stay bounded: the newest 15 threads go (each with its
    // newest 3 results), older threads with the next message.
    const { service, injected, store } = await setup();
    store.setPaused(true);
    for (let thread = 1; thread <= 20; thread += 1) {
      for (let result = 1; result <= 4; result += 1) {
        service.resultArrived({
          leaderId: "leader",
          threadKey: `q-${thread}`,
          kind: "answer",
          text: `R${thread}.${result}`,
        });
        await vi.advanceTimersByTimeAsync(1_000);
      }
    }
    store.setPaused(false);
    await service.setPaused(false);
    await vi.advanceTimersByTimeAsync(0);
    const first = injected.at(-1)!.text;
    expect(first).toContain("R20.4");
    expect(first).toContain("R6.2");
    expect(first).not.toContain("R6.1");
    expect(first).not.toContain("R5.4");
    await service.turnEnded("assistant-1");
    const second = injected.at(-1)!.text;
    expect(second).toContain("R5.4");
    expect(second).toContain("R1.2");
    expect(second).not.toContain("R20.4");
  });

  it("reports a failed start like a failed turn, and starts on a new backend when the setting changes", async () => {
    // A backend that can't start (Codex-only users on Claude) must not fail silently.
    const { service, injected, notices, created, startFailure, setBackend, backends } = await setup();
    startFailure.error = new Error("Claude is not logged in");
    service.resultArrived({ leaderId: "leader", threadKey: "q-1", kind: "answer", text: "First." });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(service.activity().text).toMatch(/^Could not start; trying again at/);
    await vi.advanceTimersByTimeAsync(30_000 + 60_000);
    expect(notices).toEqual([
      { leaderId: "leader", text: expect.stringContaining("could not start on claude (Claude is not logged in)") },
    ]);
    // Starting works again: what waited goes.
    startFailure.error = undefined;
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(created).toEqual(["assistant-1"]);
    expect(injected.at(-1)!.text).toContain("First.");
    await service.turnEnded("assistant-1");

    // A backend change replaces the session with its next message.
    setBackend("codex");
    service.resultArrived({ leaderId: "leader", threadKey: "q-2", kind: "answer", text: "Second." });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(created).toEqual(["assistant-1", "assistant-2"]);
    expect(backends.get("assistant-2")).toBe("codex");
    expect(injected.at(-1)).toEqual({ sessionId: "assistant-2", text: expect.stringContaining("Second.") });
    await service.turnEnded("assistant-2");

    // With no backend named in Settings, leaders coming and going don't replace a working assistant,
    // but one that keeps failing moves to the leaders' backend.
    setBackend("claude", false);
    service.resultArrived({ leaderId: "leader", threadKey: "q-3", kind: "answer", text: "Third." });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(created).toEqual(["assistant-1", "assistant-2"]);
    expect(injected.at(-1)).toEqual({ sessionId: "assistant-2", text: expect.stringContaining("Third.") });
    await service.turnEnded("assistant-2", { unfinished: true });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(created).toEqual(["assistant-1", "assistant-2", "assistant-3"]);
    expect(backends.get("assistant-3")).toBe("claude");
  });

  it("waits while paused and catches up when resumed", async () => {
    const { service, injected, store } = await setup();
    store.setPaused(true);
    service.resultArrived({ leaderId: "leader", threadKey: "q-1", kind: "answer", text: "T7 is live." });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(injected).toHaveLength(0);
    expect(service.activity().state).toBe("paused");
    store.setPaused(false);
    expect(await service.deliver()).toBe("sent");
    expect(injected.at(-1)!.text).toContain("T7 is live.");
  });

  it("restarts with changed instructions and hears them once, at once", async () => {
    // It starts with the user's instructions in its brief, so a change restarts it: a compaction then
    // finds the current ones. The message lets it fix what it already marked.
    const { service, injected, store, relaunched } = await setup();
    service.resultArrived({ leaderId: "leader", threadKey: "q-1", kind: "answer", text: "First." });
    await vi.advanceTimersByTimeAsync(30_000);
    store.setInstructions("A draft I asked for is my turn until I post it.");
    await service.instructionsChanged();
    // A message is out: the restart waits for that turn, and the change goes to the restarted process.
    expect(relaunched).toEqual([]);
    expect(injected).toHaveLength(1);
    await service.turnEnded("assistant-1");
    expect(relaunched).toEqual(["assistant-1"]);
    expect(injected.at(-1)!.text).toContain('User instructions: "A draft I asked for is my turn until I post it."');
    await service.turnEnded("assistant-1");
    expect(await service.deliver()).toBe("nothing");
    // What it saved itself it knows: it only restarts.
    store.setInstructions("Drafts are never my turn.");
    store.markInstructionsSent();
    await service.instructionsChanged();
    expect(relaunched).toHaveLength(2);
    expect(injected).toHaveLength(2);
  });

  it("tells it a leader's own instructions once, at once, under that leader's heading", async () => {
    // Saved for the leader's retired Scribe (the user's own words), they carry over for that leader's
    // items. A new session starts with them, so it isn't sent them.
    const { service, injected, store } = await setup();
    store.setLeaderInstructions("other", "A draft for the user to post is the user's turn.");
    await service.instructionsChanged();
    const text = injected.at(-1)!.text;
    expect(text).toContain(
      '## #9 "Data Leader"\n\nUser instructions: "A draft for the user to post is the user\'s turn."',
    );
    expect(text).not.toContain("Daily Leader");
    await service.turnEnded("assistant-1");
    expect(await service.deliver()).toBe("nothing");
    store.setLeaderInstructions("other", "Drafts are never the user's turn.");
    store.setSessionId("assistant-2");
    expect(store.leaderInstructionsSent("other")).toBe(true);
  });

  it("passes its reminders to a leader with the leader's next delivery, a few a day at most", async () => {
    // Reminders reach the leader, never the user, and never interrupt it: they ride along with its
    // next herd delivery, or go on their own after two hours. A failed delivery puts them back.
    const { service, notices } = await setup();
    const notes = service.rideAlongNotes();
    expect(() => service.remind("leader", ["x".repeat(201)])).toThrow(/one line/);
    expect(() => service.remind("leader", ["a", "b", "c", "d", "e", "f"])).toThrow(/At most 5/);
    expect(service.remind("leader", ["- The S1 question was opened 22 times without an answer. A smaller ask?"])).toBe(
      true,
    );
    expect(service.remind("leader", ["two"])).toBe(true);
    const taken = notes.take("leader")!;
    expect(taken).toContain("noticed:\n- The S1 question was opened 22 times without an answer. A smaller ask?");
    expect(taken).toContain("two");
    expect(notes.take("other")).toBeNull();
    expect(service.remind("leader", ["three"])).toBe(true);
    expect(service.remind("leader", ["four"])).toBe(false);
    // Each leader has its own count, and a new day starts it again.
    expect(service.remind("other", ["one for the other leader"])).toBe(true);
    notes.restore("leader", notes.take("leader")!);
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
    expect(notices.map((notice) => notice.leaderId).sort()).toEqual(["leader", "other"]);
    vi.setSystemTime(NOW + DAY);
    expect(service.remind("leader", ["next day"])).toBe(true);
  });

  // An ask left in an answer's text shows the user no question anywhere, so its leader hears within a
  // minute, outside the few reminders a day, once per result, taking along notes already waiting.
  it("tells a leader soon, and once, of an ask only in a result's text", async () => {
    const { service, notices } = await setup();
    for (const line of ["one", "two", "three"]) service.remind("leader", [line]);
    const unasked = { thread: "q-9", ask: "Publish it?", resultId: "m-1" };
    expect(service.remindUnasked("leader", unasked)).toBe(true);
    expect(service.remindUnasked("leader", unasked)).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(notices).toHaveLength(1);
    expect(notices[0]!.text).toContain("three");
    expect(notices[0]!.text).toContain("q-9 asks the user something only in its text: Publish it?");
    expect(service.remindUnasked("leader", { ...unasked, resultId: "m-2" })).toBe(true);
  });

  it("restarts the running assistant for new settings: now when idle, at its turn end when busy", async () => {
    const { service, relaunched, busy, stopped } = await setup();
    await service.restart();
    expect(relaunched).toEqual([]);
    service.resultArrived({ leaderId: "leader", threadKey: "q-1", kind: "answer", text: "T7 is live." });
    await vi.advanceTimersByTimeAsync(30_000);
    busy.add("assistant-1");
    await service.restart();
    expect(relaunched).toEqual([]);
    busy.clear();
    await service.turnEnded("assistant-1");
    expect(relaunched).toEqual(["assistant-1"]);
    await service.restart();
    expect(relaunched).toEqual(["assistant-1", "assistant-1"]);
    // One that isn't running takes the settings at its next start.
    stopped.add("assistant-1");
    await service.restart();
    expect(relaunched).toHaveLength(2);
  });

  it("starts fresh in a new session that has the instructions from its start and gets the unfinished message again", async () => {
    // Only the conversation is replaced. The new session starts with the user's saved instructions, so
    // no message repeats them; it does get what the old one had been sent and not finished, or that
    // news would never be labelled.
    const { service, injected, store, created, archived } = await setup();
    store.setInstructions("Keep my list short.");
    service.resultArrived({
      leaderId: "leader",
      threadKey: "q-1",
      kind: "answer",
      text: "T7 is live.",
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(injected).toHaveLength(1);
    expect(await service.startFresh()).toBe("assistant-2");
    await vi.advanceTimersByTimeAsync(0);
    expect(archived).toEqual(["assistant-1"]);
    expect(created).toEqual(["assistant-1", "assistant-2"]);
    expect(injected).toHaveLength(2);
    expect(injected[1]).toMatchObject({
      sessionId: "assistant-2",
      text: expect.stringContaining("T7 is live."),
    });
    expect(store.instructionsSent()).toBe(true);
    expect(injected[1]!.text).not.toContain("Keep my list short.");
    // The turn that archiving ended belongs to no assistant any more, so it isn't a failure.
    await service.turnEnded("assistant-1", { unfinished: true });
    expect(service.status()).toEqual({ paused: false });
  });

  it("starts fresh while failing or paused, and keeps the old session when it can't be archived", async () => {
    // A failing assistant is the main reason to start fresh, so its waiting retry must not hold the new one.
    const { service, injected, created, archiveFailure, store } = await setup();
    service.resultArrived({
      leaderId: "leader",
      threadKey: "q-1",
      kind: "answer",
      text: "T7 is live.",
    });
    await vi.advanceTimersByTimeAsync(30_000);
    await service.turnEnded("assistant-1", { unfinished: true });
    expect(service.status()).toEqual({
      paused: false,
      failing: { retryAt: Date.now() + 30_000, started: true },
    });
    // Instructions the old session hasn't heard yet are still owed to it when it stays.
    store.setInstructions("Keep my list short.");
    archiveFailure.error = new Error("still running");
    await expect(service.startFresh()).rejects.toThrow("still running");
    expect(store.sessionId()).toBe("assistant-1");
    expect(store.instructionsSent()).toBe(false);
    archiveFailure.error = undefined;
    await service.setPaused(true);
    await service.startFresh();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(created).toHaveLength(2);
    expect(service.status()).toEqual({ paused: true });
    expect(injected).toHaveLength(1);
    await service.setPaused(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(injected.at(-1)).toMatchObject({
      sessionId: "assistant-2",
      text: expect.stringContaining("T7 is live."),
    });
  });

  it("says it isn't started when starting it is what fails, and counts a pause of its session as paused", async () => {
    // Either pause stops its updates, so its place says Paused for both and Resume ends both.
    const { service, startFailure, held } = await setup();
    startFailure.error = new Error("not signed in");
    service.resultArrived({
      leaderId: "leader",
      threadKey: "q-1",
      kind: "answer",
      text: "T7 is live.",
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(service.status().failing).toMatchObject({ started: false });
    startFailure.error = undefined;
    await vi.advanceTimersByTimeAsync(30_000);
    await service.turnEnded("assistant-1");
    held.add("assistant-1");
    expect(service.status()).toEqual({ paused: true });
    await service.setPaused(false);
    expect(held.size).toBe(0);
    expect(service.status()).toEqual({ paused: false });
  });

  it("ignores turn ends of other sessions", async () => {
    const { service, injected } = await setup();
    service.resultArrived({ leaderId: "leader", threadKey: "q-1", kind: "answer", text: "T7 is live." });
    await vi.advanceTimersByTimeAsync(30_000);
    await service.turnEnded("leader", { unfinished: true });
    expect(service.activity().text).toBe("Message sent; waiting for it");
    expect(injected).toHaveLength(1);
  });
});

describe("assistant service with the assistant order on", () => {
  it("sends results half a minute after the first, never later, and a question takes them at once", async () => {
    // Deadlines, not a sliding pause: a burst of results never pushes the assistant back.
    const { service, injected, leader } = await setup({ assistantOrder: true });
    service.resultArrived({ leaderId: "leader", threadKey: "q-1", kind: "report", text: "Sweep report." });
    await vi.advanceTimersByTimeAsync(20_000);
    service.resultArrived({ leaderId: "other", threadKey: "q-2", kind: "answer", text: "See the report." });
    await vi.advanceTimersByTimeAsync(9_000);
    expect(injected).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(injected).toHaveLength(1);
    expect(injected[0]!.text).toContain("New results:");
    expect(injected[0]!.text).toContain("Sweep report.");
    expect(injected[0]!.text).toContain("See the report.");
    await service.turnEnded("assistant-1");
    await service.turnEnded("assistant-1");

    service.resultArrived({ leaderId: "leader", threadKey: "q-3", kind: "answer", text: "Third answer." });
    await vi.advanceTimersByTimeAsync(5_000);
    leader.notifications = [question("n-4", "q-3")];
    service.labelNow("leader");
    await vi.advanceTimersByTimeAsync(0);
    expect(injected.at(-1)!.text).toContain("Third answer.");
    expect(injected.at(-1)!.text).toContain("- n-4 in q-3: Question n-4");
  });

  it("asks for each new question's label at once, reminds once about skipped labels, and tells no one", async () => {
    const { service, injected, leader, notices } = await setup({ assistantOrder: true });
    leader.notifications = [
      { ...question("n-4", "q-1"), questions: [{ prompt: "Ship it?", suggestedAnswers: ["Yes", "Wait"] }] },
    ] as SessionNotification[];
    leader.state.leaderYourTurn = { "q-2": { note: "Choose a milestone", setAt: Date.now() } } as never;
    service.labelNow("leader");
    await vi.advanceTimersByTimeAsync(0);
    expect(injected).toHaveLength(1);
    expect(injected[0]!.text).toContain("Questions:\n- n-4 in q-1: Question n-4\n  - Ship it? [replies: Yes / Wait]");
    expect(injected[0]!.text).toContain("No label yet:\n- q-2: Your turn: Choose a milestone");
    await service.turnEnded("assistant-1");
    expect(injected).toHaveLength(2);
    expect(injected[1]!.text).toContain("no label yet for #7: n-4, q-2");
    // Skipped again after the reminder: no third message, and no leader is told.
    await service.turnEnded("assistant-1");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(injected).toHaveLength(2);
    expect(notices).toEqual([]);
    expect(service.rideAlongNotes().take("leader")).toBeNull();
  });

  it("keeps the first send time as the labels' cutoff through a reminder", async () => {
    const { service, leader } = await setup({ assistantOrder: true });
    leader.notifications = [question("n-4", "q-1")];
    service.labelNow("leader");
    await vi.advanceTimersByTimeAsync(0);
    const sentAt = service.messageSentAt();
    expect(sentAt).toBe(NOW);
    await vi.advanceTimersByTimeAsync(5_000);
    await service.turnEnded("assistant-1");
    expect(service.messageSentAt()).toBe(sentAt);
  });

  it("wakes it once for the unlabelled backlog when the assistant order starts", async () => {
    // On its own, an unlabelled thread rides along with other news; turning the order on (or starting
    // the server with it on) sends every leader's backlog once, half a minute later.
    const { service, injected, leader, sessions } = await setup({ assistantOrder: true });
    leader.state.leaderYourTurn = { "q-2": { note: "Choose a milestone", setAt: Date.now() - DAY } } as never;
    sessions.get("other")!.state.leaderYourTurn = {
      "q-8": { note: "Read the audit", setAt: Date.now() - DAY },
    } as never;
    expect(await service.deliver()).toBe("nothing");
    service.labelBacklog();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(injected).toHaveLength(1);
    expect(injected[0]!.text).toContain("- q-2: Your turn: Choose a milestone");
    expect(injected[0]!.text).toContain("- q-8: Your turn: Read the audit");
    await service.turnEnded("assistant-1");
    await service.turnEnded("assistant-1");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(injected).toHaveLength(2);
  });

  it("asks for no labels while the assistant order is off", async () => {
    const { service, injected, leader, setAssistantOrder } = await setup();
    leader.notifications = [question("n-4", "q-1")];
    service.labelNow("leader");
    service.labelBacklog();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(injected).toHaveLength(0);
    service.resultArrived({ leaderId: "leader", threadKey: "q-1", kind: "answer", text: "T7 is live." });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(injected).toHaveLength(1);
    expect(injected[0]!.text).not.toContain("label");
    await service.turnEnded("assistant-1");
    setAssistantOrder(true);
    service.labelNow("leader");
    await vi.advanceTimersByTimeAsync(0);
    expect(injected.at(-1)!.text).toContain("- n-4 in q-1");
  });

  it("looks again when the user writes in a question's thread or the board changes, ten minutes at most", async () => {
    const { service, injected, leader } = await setup({ assistantOrder: true });
    leader.notifications = [question("n-4", "q-1", Date.now() - 60_000)];
    leader.state.leaderTriage = {
      "n-4": { label: { effort: "quick", waits: "agent", step: "Say go", at: Date.now() - 30_000 } },
    };
    leader.messageHistory.push(userMessage("I haven't read the reports yet", "q-1", Date.now()));
    service.sessionSaved("leader");
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(injected).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(injected).toHaveLength(1);
    expect(injected[0]!.text).toContain("n-4: the user wrote in its thread without answering it");
  });
});
