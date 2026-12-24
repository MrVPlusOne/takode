import { mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Batch, BatchItem } from "../shared/batches.js";
import { COUNCIL_BACKEND_LABELS, type CouncilBackend, type CouncilRound } from "../shared/council.js";
import { BatchManager, type BatchManagerDeps, type BatchSessionView, COUNCIL_FOLLOW_UP_MS } from "./batch-manager.js";
import { BatchStore } from "./batch-store.js";
import { CouncilAnswers } from "./council-answers.js";
import { closingSection } from "./council-messages.js";
import { HAND_IN_GRACE_MS, IDLE_GRACE_MS } from "./council-runner.js";

/**
 * AI councils on the real batch manager with fake sessions: members are sessions the fake starts,
 * whose turns the tests end, and every message a session gets is recorded. Answers and the store
 * live in a temporary folder.
 */

const ASKER = "asker-session";
const MINUTE = 60_000;

let root: string;
let now: number;
let sessions: Map<string, BatchSessionView & { reply: string | null }>;
let askerView: BatchSessionView;
let askerLive: boolean;
let sent: { to: string; text: string; thread?: string }[];
let started: { sessionId: string; key: string; model?: string }[];
let stopped: string[];
let interrupted: string[];
let archivedWith: Record<string, string>;
let resumes: Set<string>;
let timersCancelled: string[];
/** Holds back the creation of member sessions until it resolves. */
let holdStart: Promise<void> | null;
/** Runs inside every archive, for checks that land while one is under way. */
let whileArchiving: (() => Promise<void>) | null;
let manager: BatchManager;

function idleView(): BatchSessionView {
  return { archived: false, generating: false, pendingPermissions: 0, processRunning: true, lastActivityAt: 0 };
}

async function newManager(): Promise<BatchManager> {
  const deps: BatchManagerDeps = {
    store: new BatchStore("test", root),
    councilAnswers: new CouncilAnswers(join(root, "councils")),
    now: () => now,
    questOwner: async () => null,
    leaderOf: (sessionId) => (sessionId === "worker" ? "leader" : undefined),
    sessionLive: (sessionId) => (sessionId === ASKER ? askerLive : sessions.has(sessionId)),
    sessionNum: () => 7,
    startItemSession: async (_batch, item) => {
      await holdStart;
      const sessionId = `${item.key}-${started.length}`;
      started.push({ sessionId, key: item.key, model: item.model });
      sessions.set(sessionId, { ...idleView(), generating: true, reply: null });
      return { sessionId, sessionNum: 100 + started.length };
    },
    send: (to, text, _source, thread) => {
      sent.push({ to, text, thread });
      const session = sessions.get(to);
      if (session) Object.assign(session, { generating: true, reply: null });
    },
    ownerBranch: () => null,
    itemSessions: () => [],
    afterTurnEnd: () => {},
    sessionView: (sessionId) => (sessionId === ASKER ? askerView : (sessions.get(sessionId) ?? null)),
    lastReply: (sessionId) => sessions.get(sessionId)?.reply ?? null,
    hasResumeSource: (sessionId) => resumes.has(sessionId),
    cancelTimers: async (sessionId) => {
      timersCancelled.push(sessionId);
      resumes.delete(sessionId);
    },
    readCheckout: async () => null,
    preserveTranscript: async () => undefined,
    stopSession: async (sessionId) => {
      stopped.push(sessionId);
    },
    retireSession: async (sessionId, summary) => {
      archivedWith[sessionId] = summary;
      const during = whileArchiving;
      whileArchiving = null;
      await during?.();
      const session = sessions.get(sessionId);
      if (session) session.archived = true;
    },
    interrupt: async (sessionId) => {
      interrupted.push(sessionId);
      const session = sessions.get(sessionId);
      if (session) session.generating = false;
    },
  };
  const next = new BatchManager(deps);
  await next.start();
  return next;
}

const asker = { sessionId: ASKER, isLeader: true };

/** A provider's only member, called by its provider. */
const named = (backend: CouncilBackend) => ({ key: backend, name: COUNCIL_BACKEND_LABELS[backend], backend });

async function call(backends: CouncilBackend[] = ["claude", "codex", "antigravity"]): Promise<Batch> {
  const council = await manager.createCouncil(
    {
      title: "Where next",
      brief: "THE BRIEF",
      threadKey: "topic:12345678",
      members: backends.map((backend) => ({ ...named(backend), model: `${backend}-model` })),
      cwd: "/repo",
    },
    asker,
  );
  await manager._flushForTest();
  return council;
}

const item = (council: Batch, key: string): BatchItem => council.items.find((candidate) => candidate.key === key)!;

/** The member hands in and its turn ends; the sweep then moves the council on. */
async function answer(council: Batch, key: string, text: string) {
  const sessionId = item(council, key).sessionId!;
  await manager.handIn(sessionId, council.council!.phase as CouncilRound, text);
  endTurn(sessionId);
  await tick();
}

function endTurn(sessionId: string, reply: string | null = null, outcome: { durationMs?: number } = {}) {
  Object.assign(sessions.get(sessionId)!, { generating: false, reply, lastActivityAt: now, lastProgressAt: now });
  manager.onTurnEnded(sessionId, { unfinished: false, ...outcome });
}

/** The turn ends in a provider error, or because someone (`byHand`) or Takode interrupted it. */
function failTurn(sessionId: string, byHand = false) {
  Object.assign(sessions.get(sessionId)!, { generating: false, reply: "API Error" });
  manager.onTurnEnded(sessionId, { unfinished: true, interrupted: byHand, byHand });
}

async function tick() {
  await manager.sweep();
  await manager._flushForTest();
}

/** The member's turn makes no progress: the stall alert fires for its current session. */
async function stall(council: Batch, key: string) {
  await manager.onItemStalled(item(council, key).sessionId!, "no tool call running");
  await manager._flushForTest();
}

const toAsker = () => sent.filter((message) => message.to === ASKER);
const lastTo = (sessionId: string) => sent.filter((message) => message.to === sessionId).at(-1)!.text;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "council-"));
  now = 1_000_000;
  sessions = new Map();
  askerView = idleView();
  askerLive = true;
  sent = [];
  started = [];
  stopped = [];
  interrupted = [];
  archivedWith = {};
  resumes = new Set();
  timersCancelled = [];
  holdStart = null;
  whileArchiving = null;
  manager = await newManager();
});

afterEach(async () => {
  await manager._flushForTest();
  rmSync(root, { recursive: true, force: true });
});

describe("AI council rounds", () => {
  it("runs answers, critique and merge by itself and wakes the asker once", async () => {
    const council = await call();
    expect(started.map((start) => start.model)).toEqual(["claude-model", "codex-model", "antigravity-model"]);
    for (const { sessionId } of started) expect(lastTo(sessionId)).toContain("THE BRIEF");

    now += 60_000;
    await answer(council, "codex", "CODEX FIRST");
    await answer(council, "claude", "CLAUDE FIRST");
    // Nobody sees another answer before everyone has handed in.
    expect(council.council!.phase).toBe("answer");
    expect(sent.some((message) => message.text.includes("CODEX FIRST"))).toBe(false);
    await answer(council, "antigravity", "GEMINI FIRST");

    expect(council.council!.phase).toBe("critique");
    const critique = lastTo(item(council, "claude").sessionId!);
    expect(critique).toContain("CODEX FIRST");
    expect(critique).toContain("GEMINI FIRST");
    expect(critique).not.toContain("CLAUDE FIRST");

    await answer(council, "claude", "CLAUDE FINAL");
    await answer(council, "codex", "# Codex\n\nCODEX FINAL\n\n## After reading the others\n\nI disagree on cost.");
    await answer(council, "antigravity", "GEMINI FINAL");
    expect(council.council!).toMatchObject({ phase: "merge", merger: "claude" });
    const merge = lastTo(item(council, "claude").sessionId!);
    expect(merge).toContain("CODEX FINAL");
    expect(merge).not.toContain("CLAUDE FINAL");
    expect(toAsker()).toEqual([]);

    await answer(council, "claude", "THE MERGED ANSWER");
    expect(council.council!.phase).toBe("done");
    // The same three sessions did all rounds, and the asker heard in the thread it asked in.
    expect(started).toHaveLength(3);
    expect(toAsker()).toHaveLength(1);
    expect(toAsker()[0]!.thread).toBe("topic:12345678");
    expect(toAsker()[0]!.text).toContain("THE MERGED ANSWER");
    expect(toAsker()[0]!.text).toContain("I disagree on cost.");
    await tick();
    expect(toAsker()).toHaveLength(1);
    expect(await readFile(join(root, "councils", council.id, "codex-first.md"), "utf-8")).toBe("CODEX FIRST");
  });

  it("takes an addition into round one: members at work get it at once, a finished one in its final", async () => {
    const council = await call(["claude", "codex"]);
    await answer(council, "claude", "Claude first");
    const added = await manager.addToCouncil(council.id, "all", "Cost matters most.", asker);
    expect(added).toEqual({ round: "answer", members: { claude: "final", codex: "now" } });
    const codex = item(council, "codex").sessionId!;
    expect(lastTo(codex)).toContain("Cost matters most.");
    // Claude's first answer is in: it is not disturbed, and hears with round two.
    expect(sent.some((message) => message.to === item(council, "claude").sessionId && /Cost/.test(message.text))).toBe(
      false,
    );

    // Codex may have been about to hand in when it came, so its first try shows it the addition once more.
    await expect(manager.handIn(codex, "answer", "Codex first")).rejects.toThrow(/Not handed in yet.*Cost matters/s);
    expect(council.council!.members.codex!.answers.answer).toBeUndefined();
    await answer(council, "codex", "Codex first, on cost");

    expect(council.council!.phase).toBe("critique");
    for (const key of ["claude", "codex"] as const) {
      expect(lastTo(item(council, key).sessionId!)).toContain("Cost matters most.");
      await answer(council, key, `${key} final`);
    }
    expect(council.council!.merger).toBe("claude");
    expect(lastTo(item(council, "claude").sessionId!)).toMatch(/you merge.*Cost matters most\..*codex final/s);
  });

  it("has a member revise a final that was in, and merges only then", async () => {
    const council = await call(["claude", "codex"]);
    await answer(council, "claude", "Claude first");
    await answer(council, "codex", "Codex first");
    await answer(council, "codex", "Codex final");
    const added = await manager.addToCouncil(council.id, "all", "Cost matters most.", asker);
    expect(added).toEqual({ round: "critique", members: { claude: "now", codex: "revises" } });
    await manager._flushForTest();
    expect(lastTo(item(council, "codex").sessionId!)).toMatch(/Cost matters most\..*Go over your final/s);
    await expect(manager.handIn(item(council, "claude").sessionId!, "critique", "x")).rejects.toThrow(/Not handed in/);
    await answer(council, "claude", "Claude final");
    expect(council.council!.phase).toBe("critique");
    await answer(council, "codex", "Codex final, on cost");
    expect(council.council!.phase).toBe("merge");
    expect(lastTo(item(council, "claude").sessionId!)).toContain("Codex final, on cost");
  });

  it("goes back from the merge for revised finals, then merges again", async () => {
    const council = await call(["claude", "codex"]);
    for (const key of ["claude", "codex", "claude", "codex"] as const) await answer(council, key, `${key} old`);
    expect(council.council!.phase).toBe("merge");
    const claude = item(council, "claude").sessionId!;
    const added = await manager.addToCouncil(council.id, "all", "Cost matters most.", asker);
    expect(added).toEqual({ round: "merge", members: { claude: "revises", codex: "revises" } });
    expect(council.council!.phase).toBe("critique");
    await manager._flushForTest();
    expect(lastTo(claude)).toContain("Stop merging");
    expect(lastTo(item(council, "codex").sessionId!)).toMatch(/^(?!.*Stop merging).*Go over your final/s);
    // A merged answer written before the addition is not taken, under any name.
    await expect(manager.handIn(claude, "merge", "merged without it")).rejects.toThrow(/Cost matters most/);
    await expect(manager.handIn(claude, "merge", "merged without it")).rejects.toThrow(/takes your "final" answer now/);
    await answer(council, "claude", "Claude new");
    await answer(council, "codex", "Codex new");
    expect(council.council!.phase).toBe("merge");
    expect(lastTo(claude)).toContain("Codex new");
    await manager.handIn(claude, "merge", "Merged on cost");
    // Too late now: the answer is on its way to the asker.
    await expect(manager.addToCouncil(council.id, "all", "More", asker)).rejects.toThrow(/merged answer is in/);
    endTurn(claude);
    await tick();
    expect(toAsker()).toHaveLength(1);
    expect(toAsker()[0]!.text).toContain("Merged on cost");
    await expect(manager.addToCouncil(council.id, "all", "More", asker)).rejects.toThrow(/council is over/);
  });

  it("counts a member's earlier final when it fails to revise it", async () => {
    const council = await call(["claude", "codex"]);
    for (const key of ["claude", "codex", "codex"] as const) await answer(council, key, `${key} old`);
    await manager.addToCouncil(council.id, "all", "Cost matters most.", asker);
    await manager._flushForTest();
    await stall(council, "codex");
    await stall(council, "codex");
    expect(council.council!.members.codex!.replaced).toBeUndefined();
    const claude = item(council, "claude").sessionId!;
    await manager.handIn(claude, "critique", "x").catch(() => undefined);
    await answer(council, "claude", "Claude final");
    expect(council.council!.phase).toBe("merge");
    expect(council.council!.members.codex!.missing).toBeUndefined();
    expect(lastTo(claude)).toMatch(/may have been written before that.*codex old/s);
  });

  it("steers one member alone, and tells no other", async () => {
    const council = await call(["claude", "codex"]);
    const added = await manager.addToCouncil(council.id, "codex", "Look at the server side.", asker);
    expect(added).toEqual({ round: "answer", members: { codex: "now" } });
    expect(lastTo(item(council, "codex").sessionId!)).toMatch(/to you alone.*Look at the server side/s);
    await manager.handIn(item(council, "codex").sessionId!, "answer", "x").catch(() => undefined);
    for (const key of ["claude", "codex", "claude", "codex"] as const) await answer(council, key, `${key} text`);

    // The merger alone: about the merge, so no final is revised.
    const claude = item(council, "claude").sessionId!;
    const merging = await manager.addToCouncil(council.id, "claude", "Keep it to one page.", asker);
    expect(merging).toEqual({ round: "merge", members: { claude: "now" } });
    expect(council.council!.phase).toBe("merge");
    expect(sent.filter((message) => message.to === claude && /server side/.test(message.text))).toEqual([]);

    // Another member's final: the merge waits for it and starts over with the revised one.
    now += MINUTE;
    await manager.addToCouncil(council.id, "codex", "Check the numbers.", asker);
    await manager._flushForTest();
    await tick();
    expect(interrupted).toContain(claude);
    expect(council.council!.phase).toBe("critique");
    await answer(council, "codex", "Codex, numbers checked");
    expect(council.council!.phase).toBe("merge");
    expect(lastTo(claude)).toMatch(/Keep it to one page.*Codex, numbers checked/s);
    await expect(manager.addToCouncil(council.id, "antigravity", "x", asker)).rejects.toThrow(/not in this council/);
    await expect(
      manager.addToCouncil(council.id, "all", "x", { sessionId: "stranger", isLeader: false }),
    ).rejects.toThrow(/Only the owner/);
  });

  it("gives an addition to a fresh session, and to a member stopped by hand only when it goes on", async () => {
    const council = await call(["claude", "codex"]);
    const codex = item(council, "codex").sessionId!;
    failTurn(codex, true);
    const added = await manager.addToCouncil(council.id, "all", "Cost matters most.", asker);
    expect(added.members).toEqual({ claude: "now", codex: "stopped" });
    expect(sent.some((message) => message.to === codex && /Cost/.test(message.text))).toBe(false);
    await manager.continueMember(council.id, "codex", asker);
    await manager._flushForTest();
    expect(lastTo(codex)).toContain("Cost matters most.");

    await manager.replaceMember(council.id, "claude", asker);
    await manager._flushForTest();
    expect(lastTo(item(council, "claude").sessionId!)).toMatch(/THE BRIEF.*Cost matters most\..*round one/s);
  });

  it("holds the result until the asker is idle", async () => {
    const council = await call(["claude", "codex"]);
    askerView.generating = true;
    for (const round of ["first", "final"]) {
      await answer(council, "claude", `claude ${round}`);
      await answer(council, "codex", `codex ${round}`);
    }
    await answer(council, "claude", "merged");
    expect(toAsker()).toEqual([]);
    askerView.generating = false;
    await tick();
    expect(toAsker()).toHaveLength(1);
  });

  it("goes on when a member handed in but a command it left running keeps its turn open", async () => {
    // The real case: an answer was written at 13:04, but a forgotten `du` held its turn until 13:32.
    const council = await call(["claude", "codex"]);
    await answer(council, "claude", "claude first");
    const codex = item(council, "codex").sessionId!;
    await manager.handIn(codex, "answer", "codex first");
    await tick();
    expect(council.council!.phase).toBe("answer");
    now += HAND_IN_GRACE_MS + 1;
    await tick();
    expect(interrupted).toEqual([codex]);
    expect(stopped).toContain(codex);
    expect(council.council!.phase).toBe("critique");
  });

  it("reminds an idle member, and takes only a reply marked as the round's answer", async () => {
    const council = await call(["claude", "codex"]);
    const claude = item(council, "claude").sessionId!;
    now += 1;
    endTurn(claude, "Here is a teaser.");
    await tick();
    expect(lastTo(claude)).not.toContain("have not handed in");
    now += IDLE_GRACE_MS;
    await tick();
    expect(lastTo(claude)).toContain("have not handed in");
    now += 1;
    endTurn(claude, "**Council answer (first):**\n\nThe complete answer.");
    await tick();
    expect(await manager.councilAnswers.read(council.id, "claude", "answer")).toBe("The complete answer.");
    // A later hand-in for a round it has finished is refused.
    await expect(manager.handIn(claude, "answer", "again")).rejects.toThrow(/already/);
  });

  it("replaces a member that keeps ending its turns without an answer", async () => {
    const council = await call(["claude", "codex"]);
    const claude = item(council, "claude").sessionId!;
    for (let turn = 0; turn < 3; turn += 1) {
      now += 1;
      endTurn(claude, "Done.");
      now += IDLE_GRACE_MS;
      await tick();
    }
    expect(item(council, "claude").sessionId).not.toBe(claude);
    expect(item(council, "claude").attempts![0]!.note).toMatch(/did not hand in/);
  });

  it("never takes a turn over something else, or a late hand-in, for the round's answer", async () => {
    // The real case: resumed for round two, Claude first ended turns about a background command that
    // had stopped with its process, while the round's message still waited to reach it. Its reply to
    // that was filed as its final, and its real final then as the merged answer.
    const council = await call(["claude", "codex"]);
    await answer(council, "claude", "claude first");
    await answer(council, "codex", "codex first");
    await answer(council, "codex", "codex final");
    const claude = item(council, "claude").sessionId!;
    sessions.get(claude)!.queuedInput = true;
    now += 1;
    endTurn(claude, "The background command stopped; I am not rerunning it.");
    now += IDLE_GRACE_MS * 3;
    await tick();
    expect(council.council!.phase).toBe("critique");
    expect(lastTo(claude)).toContain("Round two");
    sessions.get(claude)!.queuedInput = false;
    await expect(manager.handIn(claude, "answer", "late")).rejects.toThrow(
      /takes your "final" answer now, not "first"/,
    );
    await answer(council, "claude", "claude final");
    expect(council.council!.phase).toBe("merge");
    await expect(manager.handIn(claude, "critique", "claude final again")).rejects.toThrow(/takes your "merged"/);
  });

  it("survives a server restart between rounds", async () => {
    const council = await call(["claude", "codex"]);
    await answer(council, "claude", "claude first");
    manager = await newManager();
    const reloaded = manager.get(council.id)!;
    await answer(reloaded, "codex", "codex first");
    expect(reloaded.council!.phase).toBe("critique");
    expect(lastTo(item(reloaded, "codex").sessionId!)).toContain("claude first");
  });

  // Councils called before members had names of their own are still running when this build starts.
  it("carries on a council saved without members' names under its backends' names", async () => {
    const council = await call(["claude", "codex"]);
    for (const member of Object.values(council.council!.members)) delete member.name;
    await answer(council, "claude", "claude first");
    await answer(council, "codex", "codex first");
    expect(lastTo(item(council, "claude").sessionId!)).toContain("Codex's first answer");
    expect(manager.backgroundTasks(ASKER)[0]!.description).toContain("reading each other");
  });

  // Three members of one provider: each has its own focus, name and answers, and the user's order decides who merges.
  it("keeps members of one provider apart, tells each its focus, and has the first one merge", async () => {
    const council = await manager.createCouncil(
      {
        title: "Where next",
        brief: "THE BRIEF",
        threadKey: "main",
        members: [
          { key: "skeptical", name: "Skeptical Fable", backend: "claude", model: "fable", focus: "skeptical" },
          { key: "opus", name: "Opus", backend: "claude", model: "opus" },
          { key: "fable", name: "Fable", backend: "claude", model: "fable", focus: "Weigh the cost" },
        ],
        cwd: "/repo",
      },
      asker,
    );
    await manager._flushForTest();
    const text = (key: string) => lastTo(item(council, key).sessionId!);
    expect(text("skeptical")).toMatch(/THE BRIEF.*most experts would give is wrong.*round one/s);
    expect(text("fable")).toMatch(/Weigh the cost/);
    expect(text("opus")).not.toMatch(/focus/);
    for (const key of ["skeptical", "opus", "fable"]) await answer(council, key, `${key} first`);
    expect(text("opus")).toMatch(
      /Skeptical Fable's first answer:.*skeptical first.*Fable's first answer:.*fable first/s,
    );
    // A fresh session that takes a member's place keeps its focus.
    await manager.replaceMember(council.id, "skeptical", asker);
    await manager._flushForTest();
    expect(text("skeptical")).toMatch(/most experts would give is wrong.*Skeptical Fable's first answer/s);
    for (const key of ["skeptical", "opus", "fable"]) await answer(council, key, `${key} final`);
    expect(council.council!.merger).toBe("skeptical");
    await answer(council, "skeptical", "MERGED");
    expect(toAsker().at(-1)!.text).toMatch(/- Skeptical Fable.*- Opus.*- Fable.*MERGED/s);
  });
});

describe("a stuck council member", () => {
  it("is woken once, replaced once by the same model, then left out", async () => {
    const council = await call();
    const first = item(council, "antigravity").sessionId!;
    await stall(council, "antigravity");
    expect(started).toHaveLength(3);
    expect(lastTo(first)).toContain("made no progress for 15 minutes");

    await stall(council, "antigravity");
    const second = item(council, "antigravity").sessionId!;
    expect(second).not.toBe(first);
    expect(sessions.get(first)!.archived).toBe(true);
    expect(started[3]).toMatchObject({ key: "antigravity", model: "antigravity-model" });
    expect(lastTo(second)).toContain("THE BRIEF");

    await answer(council, "claude", "claude first");
    await answer(council, "codex", "codex first");
    expect(council.council!.phase).toBe("answer");
    await stall(council, "antigravity");
    await stall(council, "antigravity");
    expect(sessions.get(second)!.archived).toBe(true);
    // Two members go on without asking anyone; the asker has heard nothing so far.
    expect(started).toHaveLength(4);
    expect(council.council!.phase).toBe("critique");
    expect(toAsker()).toEqual([]);

    await answer(council, "claude", "claude final");
    await answer(council, "codex", "codex final");
    expect(lastTo(item(council, "claude").sessionId!)).toContain("Gemini dropped out in round one");
    await answer(council, "claude", "merged");
    expect(toAsker()[0]!.text).toContain("Gemini dropped out in round one");
  });

  it("is replaced in round two by a session that gets the brief and the member's first answer", async () => {
    const council = await call();
    await answer(council, "claude", "claude first");
    await answer(council, "codex", "codex first");
    await answer(council, "antigravity", "GEMINI FIRST");
    await stall(council, "antigravity");
    await stall(council, "antigravity");
    const opening = lastTo(item(council, "antigravity").sessionId!);
    for (const part of ["THE BRIEF", "GEMINI FIRST", "claude first", "codex first", "Round two"]) {
      expect(opening).toContain(part);
    }
    // It gets stuck too: the merge still weighs the answer it gave in round one.
    await answer(council, "claude", "claude final");
    await answer(council, "codex", "codex final");
    await stall(council, "antigravity");
    await stall(council, "antigravity");
    expect(council.council!.phase).toBe("merge");
    expect(lastTo(item(council, "claude").sessionId!)).toContain("GEMINI FIRST");
  });

  it("hands the merge to another member when the merger drops out", async () => {
    const council = await call(["claude", "codex"]);
    for (const round of ["first", "final"]) {
      await answer(council, "claude", `claude ${round}`);
      await answer(council, "codex", `codex ${round}`);
    }
    for (let round = 0; round < 4; round += 1) await stall(council, "claude");
    expect(council.council!.merger).toBe("codex");
    expect(lastTo(item(council, "codex").sessionId!)).toContain("claude final");
    await answer(council, "codex", "merged by codex");
    expect(toAsker()[0]!.text).toContain("merged by codex");
  });

  it("ends without a merge, with what there is, when fewer than two members answer", async () => {
    const council = await call(["claude", "codex"]);
    await answer(council, "claude", "claude first");
    for (let round = 0; round < 4; round += 1) await stall(council, "codex");
    expect(council.council!.phase).toBe("failed");
    expect(toAsker()).toHaveLength(1);
    expect(toAsker()[0]!.text).toContain("no merged answer. Only Claude answered.");
  });

  it("can be replaced by the asker at once, but only while it works", async () => {
    const council = await call(["claude", "codex"]);
    const before = item(council, "codex").sessionId;
    await manager.replaceMember(council.id, "codex", asker);
    await manager._flushForTest();
    expect(item(council, "codex").sessionId).not.toBe(before);
    await answer(council, "claude", "claude first");
    await expect(manager.replaceMember(council.id, "claude", asker)).rejects.toThrow(/not working/);
  });
});

describe("a council member that is not stuck", () => {
  it("goes on in its own session after a failed turn, and is replaced only when its turns keep failing", async () => {
    // One provider error 40 minutes in must not throw the member's work away.
    const council = await call(["claude", "codex"]);
    const claude = item(council, "claude").sessionId!;
    now += 40 * MINUTE;
    sessions.get(claude)!.lastProgressAt = now;
    failTurn(claude);
    await tick();
    expect(item(council, "claude").sessionId).toBe(claude);
    expect(lastTo(claude)).toContain("Go on from where you were");
    // It fails again at once: the next tries wait, and a fresh session comes only after them.
    for (const wait of [2, 10]) {
      now += 1_000;
      failTurn(claude);
      await tick();
      const before = sent.length;
      now += (wait - 1) * MINUTE;
      await tick();
      expect(sent).toHaveLength(before);
      now += 2 * MINUTE;
      await tick();
      expect(lastTo(claude)).toContain("Go on from where you were");
    }
    expect(started).toHaveLength(2);
    now += 1_000;
    failTurn(claude);
    await tick();
    expect(item(council, "claude").sessionId).not.toBe(claude);
  });

  it("gets the whole message again when its turn failed before the message reached it", async () => {
    const council = await call(["claude", "codex"]);
    const codex = item(council, "codex").sessionId!;
    now += 1_000;
    failTurn(codex);
    await tick();
    expect(lastTo(codex)).toContain("THE BRIEF");
  });

  it("stays stopped when someone stopped it by hand, until they write to it or the asker continues it", async () => {
    const council = await call(["claude", "codex"]);
    const claude = item(council, "claude").sessionId!;
    await answer(council, "codex", "codex first");
    now += MINUTE;
    failTurn(claude, true);
    const before = sent.filter((message) => message.to === claude).length;
    for (let hour = 0; hour < 5; hour += 1) {
      now += 60 * MINUTE;
      await tick();
    }
    expect(item(council, "claude").sessionId).toBe(claude);
    expect(sent.filter((message) => message.to === claude)).toHaveLength(before);
    // The asker hears once that the council waits for it.
    expect(toAsker()).toHaveLength(1);
    expect(toAsker()[0]!.text).toContain("Claude (#101) was stopped by hand");

    await manager.continueMember(council.id, "claude", asker);
    await manager._flushForTest();
    expect(sent.filter((message) => message.to === claude)).toHaveLength(before + 1);

    // Stopped again, it goes on when the user writes to it; then the ordinary rules apply.
    now += MINUTE;
    failTurn(claude, true);
    await tick();
    Object.assign(sessions.get(claude)!, { generating: true, writtenToAt: now + 1 });
    await tick();
    expect(council.council!.members.claude!.current!.stopped).toBeUndefined();
    await answer(council, "claude", "claude first");
    expect(council.council!.phase).toBe("critique");
    await expect(manager.continueMember(council.id, "codex", asker)).rejects.toThrow(/not stopped/);
  });

  it("may wait for its own command, but is asked about it, and replaced when nothing comes of it", async () => {
    // It ended its turn "waiting" for a command or timer that never ends, without handing in.
    const council = await call(["claude", "codex"]);
    const claude = item(council, "claude").sessionId!;
    resumes.add(claude);
    now += MINUTE;
    endTurn(claude, "Waiting for the server.");
    now += 14 * MINUTE;
    await tick();
    expect(lastTo(claude)).not.toContain("still open");
    now += 2 * MINUTE;
    await tick();
    expect(lastTo(claude)).toContain("a background command or a timer) is still open");
    now += 1_000;
    endTurn(claude, "Still waiting.");
    now += 16 * MINUTE;
    await tick();
    expect(item(council, "claude").sessionId).not.toBe(claude);
  });

  it("is waited for while it is in line for a slot, and gets its own time afterwards", async () => {
    // Others hold the slot, so neither asking it nor replacing it would help.
    const council = await call(["claude", "codex"]);
    const claude = item(council, "claude").sessionId!;
    resumes.add(claude);
    endTurn(claude, "Waiting for the build pool.");
    sessions.get(claude)!.queuedForSlot = true;
    for (let check = 0; check < 6; check += 1) {
      now += 20 * MINUTE;
      await tick();
    }
    expect(lastTo(claude)).not.toContain("still open");
    sessions.get(claude)!.queuedForSlot = false;
    now += 14 * MINUTE;
    await tick();
    expect(lastTo(claude)).not.toContain("still open");
    now += 2 * MINUTE;
    await tick();
    expect(lastTo(claude)).toContain("a background command or a timer) is still open");
    expect(item(council, "claude").sessionId).toBe(claude);
  });

  it("does not wait forever for one that a recurring timer keeps waking", async () => {
    const council = await call(["claude", "codex"]);
    const claude = item(council, "claude").sessionId!;
    resumes.add(claude);
    for (let firing = 0; firing < 30; firing += 1) {
      now += 5 * MINUTE;
      if (item(council, "claude").sessionId === claude) endTurn(claude, "Nothing yet.");
      await tick();
    }
    expect(item(council, "claude").sessionId).not.toBe(claude);
  });

  it("does not wait forever for one whose own timer turns a check sees running", async () => {
    // Every firing is a short "nothing yet" turn, and some check always lands during one.
    const council = await call(["claude", "codex"]);
    const claude = item(council, "claude").sessionId!;
    resumes.add(claude);
    now += MINUTE;
    endTurn(claude, "Timer set.");
    await tick();
    for (let firing = 0; firing < 24; firing += 1) {
      now += 10 * MINUTE;
      if (item(council, "claude").sessionId !== claude) break;
      sessions.get(claude)!.generating = true;
      await tick();
      endTurn(claude, "Nothing yet.", { durationMs: 20_000 });
      await tick();
    }
    expect(sent.some((message) => message.to === claude && message.text.includes("is still open"))).toBe(true);
    expect(item(council, "claude").sessionId).not.toBe(claude);
  });

  it("is left alone while its sub-agents work, or while its own turns do real work", async () => {
    const council = await call(["claude", "codex"]);
    const claude = item(council, "claude").sessionId!;
    resumes.add(claude);
    endTurn(claude, "Waiting for my sub-agent.");
    await tick();
    const messages = sent.filter((message) => message.to === claude).length;
    for (let minute = 0; minute < 120; minute += 5) {
      now += 5 * MINUTE;
      Object.assign(sessions.get(claude)!, { lastActivityAt: now, subagentsActiveAt: now });
      await tick();
    }
    for (let round = 0; round < 10; round += 1) {
      now += 12 * MINUTE;
      endTurn(claude, "Next experiment started.", { durationMs: 3 * MINUTE });
      await tick();
    }
    expect(item(council, "claude").sessionId).toBe(claude);
    expect(sent.filter((message) => message.to === claude)).toHaveLength(messages);
  });

  it("goes on after a stop by hand when the user's message was answered between two checks", async () => {
    const council = await call(["claude", "codex"]);
    const claude = item(council, "claude").sessionId!;
    now += MINUTE;
    failTurn(claude, true);
    now += MINUTE;
    sessions.get(claude)!.writtenToAt = now;
    endTurn(claude, "Fine, I will skip the web part.");
    now += IDLE_GRACE_MS;
    await tick();
    expect(lastTo(claude)).toContain("have not handed in");
    now += 10 * MINUTE;
    await tick();
    expect(toAsker()).toEqual([]);
  });

  it("stays stopped when only a turn of its own follows the stop", async () => {
    const council = await call(["claude", "codex"]);
    const claude = item(council, "claude").sessionId!;
    now += MINUTE;
    failTurn(claude, true);
    now += MINUTE;
    endTurn(claude, "A background command finished.");
    now += 30 * MINUTE;
    await tick();
    expect(lastTo(claude)).not.toContain("have not handed in");
    expect(council.council!.members.claude!.current!.stopped).toBeDefined();
  });

  it("replaced while its first session is still being made keeps the new session as its own", async () => {
    let release: () => void = () => {};
    const made = new Promise<void>((resolve) => (release = resolve));
    holdStart = made;
    const created = manager.createCouncil(
      {
        title: "Where next",
        brief: "THE BRIEF",
        threadKey: "main",
        members: [named("claude"), named("codex")],
        cwd: "/repo",
      },
      asker,
    );
    const council = await created;
    await new Promise((resolve) => setTimeout(resolve, 20));
    const replaced = manager.replaceMember(council.id, "claude", asker);
    await new Promise((resolve) => setTimeout(resolve, 20));
    holdStart = null;
    release();
    await replaced;
    await tick();
    expect(item(council, "claude").archived).toBeUndefined();
    const session = item(council, "claude").sessionId!;
    await answer(council, "claude", "claude first");
    await answer(council, "codex", "codex first");
    expect(item(council, "claude").sessionId).toBe(session);
    expect(lastTo(session)).toContain("codex first");
  });

  it("is not dropped when a check lands while the asker replaces it", async () => {
    const council = await call(["claude", "codex"]);
    const old = item(council, "codex").sessionId!;
    whileArchiving = async () => {
      manager.onTurnEnded(old, { unfinished: true });
      // Not awaited to its end: it waits for the replacement in the council's queue.
      void manager.sweep();
      await new Promise((resolve) => setTimeout(resolve, 20));
    };
    await manager.replaceMember(council.id, "codex", asker);
    await tick();
    expect(council.council!.members.codex!.missing).toBeUndefined();
    expect(item(council, "codex").sessionId).not.toBe(old);
    await answer(council, "codex", "codex first");
    await answer(council, "claude", "claude first");
    expect(council.council!.phase).toBe("critique");
  });

  it("loses its timers with its round, and what it says unasked never reaches the asker", async () => {
    const council = await call(["claude", "codex"]);
    const codex = item(council, "codex").sessionId!;
    for (const round of ["first", "final"]) {
      await answer(council, "claude", `claude ${round}`);
      resumes.add(codex);
      await answer(council, "codex", `codex ${round}`);
    }
    expect(timersCancelled).toContain(codex);
    await answer(council, "claude", "merged");
    now += 1_000;
    endTurn(codex, "My timer fired; nothing to do.");
    await tick();
    expect(toAsker()).toHaveLength(1);
    expect(await manager.askMembers(council.id, "codex", "Why?", asker)).toEqual(["codex"]);
  });
});

describe("a council around its rounds", () => {
  it("is called by leaders and top-level sessions, with at least two members", async () => {
    const input = {
      title: "T",
      brief: "b",
      threadKey: "main",
      members: [named("claude"), named("codex")],
      cwd: "/repo",
    };
    await expect(manager.createCouncil(input, { sessionId: "worker", isLeader: false })).rejects.toThrow(/leader/);
    await expect(manager.createCouncil({ ...input, members: input.members.slice(1) }, asker)).rejects.toThrow(/two/);
    const council = await call(["claude", "codex"]);
    const member = item(council, "claude").sessionId!;
    await expect(manager.createCouncil(input, { sessionId: member, isLeader: false })).rejects.toThrow(/member/);
  });

  it("stays out of batch lists and commands, and counts as the asker's running work", async () => {
    const council = await call(["claude", "codex"]);
    expect(manager.list({ includeClosed: true })).toEqual([]);
    await expect(manager.cancel(council.id, "all", asker)).rejects.toThrow(/takode council/);
    // Named with its thread, so that thread's end shows its card instead of the chip above the message box.
    expect(manager.backgroundTasks(ASKER)[0]!.council).toEqual({ id: council.id, threadKey: council.questId });
    expect(manager.backgroundTasks(ASKER)[0]!.description).toBe(
      'AI council "Where next": Round 1 of 3: answering, 0 of 2 done',
    );
  });

  it("passes a member's reply to a follow-up on, then closes after a day", async () => {
    const council = await call(["claude", "codex"]);
    await expect(manager.askMembers(council.id, "codex", "Why?", asker)).rejects.toThrow(/still running/);
    for (const round of ["first", "final"]) {
      await answer(council, "claude", `claude ${round}`);
      await answer(council, "codex", `codex ${round}`);
    }
    await answer(council, "claude", "merged");
    const codex = item(council, "codex").sessionId!;
    now += 1_000;
    await manager.askMembers(council.id, "codex", "Why the disk?", asker);
    await manager._flushForTest();
    expect(lastTo(codex)).toContain("Why the disk?");
    // Resumed for the question, it first ends a turn about a command that stopped with its process.
    now += 1_000;
    endTurn(codex, "The background command stopped.");
    await tick();
    expect(toAsker()).toHaveLength(1);
    now += 1_000;
    await manager.handIn(codex, "reply", "Because of the cache.");
    endTurn(codex, "Handed in.");
    await tick();
    expect(toAsker()).toHaveLength(2);
    expect(toAsker()[1]!.text).toContain("Codex (#102) replied.\n\nBecause of the cache.");

    now += COUNCIL_FOLLOW_UP_MS + 1;
    await tick();
    expect(council.closedAt).toBeDefined();
    expect([...sessions.values()].every((session) => session.archived)).toBe(true);
    // An archived member's conversation still shows its answers.
    expect(archivedWith[codex]).toContain("codex first");
    expect(archivedWith[codex]).toContain("codex final");
    // Closing an ended council does not turn its outcome into "stopped".
    expect(council.council!.phase).toBe("done");
  });

  it("stops when the session that asked is archived", async () => {
    const council = await call(["claude", "codex"]);
    askerLive = false;
    await tick();
    expect(council.council!.phase).toBe("stopped");
    expect([...sessions.values()].every((session) => session.archived)).toBe(true);
    expect(toAsker()).toEqual([]);
  });
});

describe("what the asker is shown of the finals", () => {
  it("shows a final's closing section whatever its heading level, keeping the end of a long one", () => {
    const long = "x".repeat(5_000);
    for (const heading of [
      "## After reading the others",
      "### After reading the others",
      "**After reading the others**",
    ]) {
      expect(closingSection(`# A\n\n${heading}\n\nWe differ.\n\n\`\`\`md\n# not this\n\`\`\``)).toContain("We differ.");
    }
    expect(closingSection(`# A\n\n## After reading the others\n\n${long}\n\nWe differ on cost.`)).toMatch(
      /We differ on cost\.$/,
    );
    expect(closingSection("# A\n\n## Costs\n\nNot a closing section.")).toBeNull();
  });

  it("names members whose part it cannot show", async () => {
    const council = await call();
    for (const key of ["claude", "codex", "antigravity"] as const) await answer(council, key, `${key} first`);
    await answer(council, "claude", "claude final");
    await answer(council, "codex", "codex final, with its disagreements anywhere");
    for (let round = 0; round < 4; round += 1) await stall(council, "antigravity");
    await answer(council, "claude", "merged");
    const text = toAsker()[0]!.text;
    expect(text).toContain("Codex's final has no closing section");
    expect(text).toContain("Gemini left only its first answer");
    expect(text).not.toContain("How Gemini's final ended");
  });
});
