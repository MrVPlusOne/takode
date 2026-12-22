import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AssistantStore } from "./assistant-store.js";

/**
 * The assistant's state on disk (`assistant.json` beside the topics): what carries over from the
 * leaders' retired Scribes the first time, what survives a restart, and the per-leader records.
 */

let root: string;
let now = 1_000;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "assistant-store-"));
  now = 1_000;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function load(carryOver?: Parameters<AssistantStore["load"]>[0]) {
  const store = new AssistantStore(root, () => now);
  await store.load(carryOver);
  return store;
}

describe("assistant store", () => {
  it("carries over each retired Scribe's pending results and lines the first time only", async () => {
    // The Threads list keeps the lines the Scribes wrote, and results they were never sent still go
    // to the assistant. A result saved the old way (one per thread) reads as a list.
    const store = await load(() => ({
      leader: {
        instructions: { text: "A draft for the user to post is the user's move.", at: 3 },
        resultsToLine: {
          "q-1": { kind: "answer", text: "Old.", at: 5 },
          "q-2": [{ kind: "report", text: "R", at: 6 }],
        },
        linedResults: { "q-3": 4 },
        homeLines: { "q-3": { text: "T7 holds at 0.02.", at: 7, about: 4 } },
      },
      empty: {},
    }));
    expect(store.resultsToLine("leader").map((thread) => thread.key)).toEqual(["q-1", "q-2"]);
    expect(store.resultsToLine("leader")[0]!.results).toEqual([{ kind: "answer", text: "Old.", at: 5 }]);
    expect(store.homeLines("leader")).toEqual({ "q-3": { text: "T7 holds at 0.02.", at: 7, about: 4 } });
    // The user's words saved for the Scribe become instructions for that leader's items, not yet sent.
    expect(store.leaderInstructions("leader")?.text).toBe("A draft for the user to post is the user's move.");
    expect(store.leaderInstructionsSent("leader")).toBe(false);
    expect(store.leaderInstructions("empty")).toBeUndefined();
    await store.flush();
    const saved = JSON.parse(await readFile(join(root, "assistant.json"), "utf-8"));
    expect(Object.keys(saved.leaders)).toEqual(["leader"]);

    // Its own file wins from then on: nothing is carried over again.
    const again = await load(() => ({ leader: { homeLines: { "q-9": { text: "New", at: 9 } } } }));
    expect(again.homeLines("leader")).toEqual({ "q-3": { text: "T7 holds at 0.02.", at: 7, about: 4 } });
  });

  it("keeps an unreadable file aside and starts fresh", async () => {
    await writeFile(join(root, "assistant.json"), "{not json");
    const store = await load();
    expect(store.sessionId()).toBeUndefined();
    expect(store.resultsToLine("leader")).toEqual([]);
  });

  it("keeps the session, pause and instructions across a restart, and the instructions as sent once", async () => {
    const store = await load();
    store.setSessionId("assistant-1");
    store.setPaused(true);
    store.setInstructions("  A draft I asked for is my move until I post it.  ");
    expect(store.instructionsSent()).toBe(false);
    store.markInstructionsSent();
    expect(store.instructionsSent()).toBe(true);
    await store.flush();
    const reloaded = await load();
    expect(reloaded.sessionId()).toBe("assistant-1");
    expect(reloaded.isPaused()).toBe(true);
    expect(reloaded.instructions()?.text).toBe("A draft I asked for is my move until I post it.");
    expect(reloaded.instructionsSent()).toBe(true);
    // At each server start they go again (what a failing assistant set aside is not kept), the
    // leaders' instructions too.
    reloaded.setLeaderInstructions("leader", "Drafts count as my move.");
    reloaded.markLeaderInstructionsSent("leader");
    reloaded.resendInstructions();
    expect(reloaded.instructionsSent()).toBe(false);
    expect(reloaded.leaderInstructionsSent("leader")).toBe(false);
    reloaded.markInstructionsSent();
    // A new session has been sent nothing yet.
    reloaded.setSessionId("assistant-2");
    expect(reloaded.instructionsSent()).toBe(false);
    reloaded.setInstructions("");
    expect(reloaded.instructions()).toBeUndefined();
    expect(reloaded.instructionsSent()).toBe(true);
  });

  it("keeps results that arrive while a message is out, and a line asked for a result is about it", async () => {
    const store = await load();
    store.noteResult("leader", "q-1", { kind: "answer", text: "First." });
    const sentAt = now;
    now += 1000;
    store.noteResult("leader", "q-1", { kind: "quest-complete", text: "Finished." });
    // The message carried the answer only: the completion stays for the next one.
    store.markResultsLined("leader", ["q-1"], sentAt);
    expect(store.resultsToLine("leader")).toEqual([
      { key: "q-1", at: sentAt + 1000, results: [{ kind: "quest-complete", text: "Finished.", at: sentAt + 1000 }] },
    ]);
    now += 1000;
    store.setHomeLines("leader", [{ key: "q-1", text: "T7 is live." }]);
    expect(store.homeLines("leader")["q-1"]).toEqual({ text: "T7 is live.", at: now, about: sentAt });
    expect(store.newestHomeLine("q-1")?.text).toBe("T7 is live.");
    expect(store.homeLines("other")).toEqual({});
  });

  it("counts a leader's reminders per day", async () => {
    const store = await load();
    expect([1, 2, 3, 4].map(() => store.countReminder("leader", 3))).toEqual([true, true, true, false]);
    expect(store.countReminder("other", 3)).toBe(true);
    now += 24 * 60 * 60_000;
    expect(store.countReminder("leader", 3)).toBe(true);
  });
});
