import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { RouteContext } from "./context.js";
import type { TopicService } from "../topic-service.js";
import { setTopicService } from "./topics.js";
import { assistantKeptReason, createAssistantRoutes, setAssistantService } from "./assistant.js";
import { setupAssistant } from "../test-fixtures/assistant-service-fixture.js";

/**
 * The assistant's API on disposable state: writes about a leader's items name that leader, threads
 * are named and joined by their own address, and the user's instructions reach the assistant unless
 * it saved them itself.
 */

vi.mock("../settings-manager.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../settings-manager.js")>();
  return { ...original, getSettings: () => ({ ...original.getSettings(), assistantOrderEnabled: true }) };
});

let root: string;
let flushes: Array<() => Promise<void>> = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "assistant-routes-"));
  flushes = [];
});

afterEach(async () => {
  vi.useRealTimers();
  setTopicService(null);
  setAssistantService(null);
  await Promise.all(flushes.map((flush) => flush()));
  await rm(root, { recursive: true, force: true });
});

async function setup() {
  const env = await setupAssistant(root, { assistantOrder: true });
  flushes.push(
    () => env.store.flush(),
    () => env.threads.flush(),
  );
  setTopicService({ store: env.threads } as unknown as TopicService);
  let caller: string | null = null;
  const ctx = {
    resolveId: (raw: string) => ({ "7": "leader", "9": "other" })[raw] ?? (env.sessions.has(raw) ? raw : null),
    authenticateCompanionCallerOptional: () => (caller ? { callerId: caller, caller: {} } : null),
    launcher: {
      getSession: (id: string) => ({ isOrchestrator: id === "leader" || id === "other" }),
      getSessionNum: (id: string) => ({ leader: 7, other: 9 })[id] ?? null,
    },
    wsBridge: {
      getSession: (id: string) => env.sessions.get(id),
      persistSessionById: () => {},
      broadcastToSession: () => {},
      broadcastGlobal: () => {},
    },
  } as unknown as RouteContext;
  const app = createAssistantRoutes(ctx, () => env.service);
  const post = async (path: string, body: object) => {
    const response = await app.request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  return { ...env, app, post, setCaller: (id: string | null) => (caller = id) };
}

describe("assistant routes", () => {
  it("writes lines for the named leader's threads, and needs the leader", async () => {
    const { post, store } = await setup();
    expect(await post("/assistant/lines", { lines: [{ key: "q-1", text: "T7 is live." }] })).toMatchObject({
      status: 404,
      body: { error: "Name the leader (--leader <N>)." },
    });
    expect(await post("/assistant/lines", { leader: "#7", lines: [{ key: "q-1", text: "T7 is live." }] })).toEqual({
      status: 200,
      body: { saved: 1 },
    });
    expect(store.homeLines("leader")["q-1"]?.text).toBe("T7 is live.");
    expect(store.homeLines("other")).toEqual({});
    expect((await post("/assistant/lines", { leader: "9", lines: [{ key: "main", text: "x" }] })).status).toBe(400);
    expect((await post("/assistant/lines", { leader: "3", lines: [{ key: "q-1", text: "x" }] })).body).toEqual({
      error: 'No leader "3".',
    });
  });

  it("labels the named leader's items and marks its thread as the user's turn", async () => {
    const { post, leader, sessions } = await setup();
    leader.notifications = [
      {
        id: "n-4",
        category: "needs-input",
        summary: "Ship?",
        timestamp: 1,
        messageId: null,
        threadKey: "q-1",
        done: false,
      },
    ] as never;
    const labelled = await post("/assistant/triage", {
      leader: "7",
      lines: [{ ref: "n-4", effort: "quick", waits: "agent", step: "Say go" }],
    });
    expect(labelled).toEqual({ status: 200, body: { saved: ["n-4"], skipped: [] } });
    expect(leader.state.leaderTriage?.["n-4"]?.label).toMatchObject({ effort: "quick", step: "Say go" });
    // The same ref under the other leader is that leader's: its question doesn't exist there.
    expect(
      (
        await post("/assistant/triage", {
          leader: "9",
          lines: [{ ref: "n-4", effort: "quick", waits: "agent", step: "Go" }],
        })
      ).body.skipped,
    ).toEqual([{ ref: "n-4", why: "that question was answered or is gone" }]);
    expect(await post("/assistant/your-turn", { leader: "9", thread: "q-8", note: "Read the audit" })).toEqual({
      status: 200,
      body: { thread: "q-8", note: "Read the audit" },
    });
    expect(sessions.get("other")!.state.leaderYourTurn?.["q-8"]?.note).toBe("Read the audit");
    expect(leader.state.leaderYourTurn).toBeUndefined();
  });

  // An ask made only in an answer's text: the leader is told to ask it, unless a question there already
  // does (or the user settled it, as for a mark), so the assistant can't nag about what is handled.
  it("tells a leader of an ask only in its text, but not when a question already asks it", async () => {
    const { post, leader, service } = await setup();
    const answer = { id: "n-3", category: "review", timestamp: 1, messageId: "m-1", threadKey: "q-1", done: true };
    leader.notifications = [answer] as never;
    const unasked = { leader: "7", thread: "q-1", ask: "Publish it?" };
    expect(await post("/assistant/unasked", unasked)).toEqual({ status: 200, body: { told: true } });
    expect((await post("/assistant/unasked", unasked)).body).toEqual({ told: false });
    expect(service.rideAlongNotes().take("leader")).toContain("Publish it?");

    const question = { ...answer, id: "n-4", category: "needs-input", messageId: null, done: false };
    leader.notifications = [answer, question] as never;
    expect((await post("/assistant/unasked", unasked)).status).toBe(400);
  });

  it("names a thread by its address, but keeps a name the user gave it", async () => {
    const { post, threads } = await setup();
    const thread = threads.startThread({ space: "Acme", name: "The sidebar is slow to", leaderId: "leader" });
    expect(
      (await post("/assistant/name", { thread: thread.address, name: "Sidebar slow on phones" })).body,
    ).toMatchObject({
      name: "Sidebar slow on phones",
    });
    threads.rename(thread.id, "My own name", "user", false);
    expect((await post("/assistant/name", { thread: thread.address, name: "Other" })).body).toEqual({
      skipped: `The user named ${thread.address} "My own name" themselves, so it keeps that name.`,
    });
    expect((await post("/assistant/name", { thread: "t-999", name: "X" })).status).toBe(404);
  });

  it("reminds the named leader, a few times a day at most", async () => {
    const { post, service } = await setup();
    for (let day = 0; day < 3; day += 1) {
      expect((await post("/assistant/remind", { leader: "7", lines: ["The S1 ask keeps waiting."] })).body).toEqual({
        sent: true,
      });
    }
    expect((await post("/assistant/remind", { leader: "7", lines: ["Again"] })).body).toEqual({ sent: false });
    expect(service.rideAlongNotes().take("leader")).toContain("The S1 ask keeps waiting.");
  });

  it("saves the user's instructions and tells the assistant, unless it saved them itself", async () => {
    const { post, store, setCaller, app, injected } = await setup();
    await post("/assistant/instructions", { text: "Drafts I asked for are my move." });
    await vi.advanceTimersByTimeAsync(0);
    expect(injected.at(-1)?.text).toContain('User instructions: "Drafts I asked for are my move."');
    setCaller("assistant-1");
    await post("/assistant/instructions", { text: "Drafts I asked for are my move until posted." });
    expect(store.instructionsSent()).toBe(true);
    const status = await (await app.request("/assistant/status")).json();
    expect(status).toMatchObject({ paused: false, instructions: "Drafts I asked for are my move until posted." });
    expect((await post("/assistant/pause", { paused: true })).body).toEqual({ paused: true });
    // For one leader's items only, shown with the status by the leader's number.
    expect((await post("/assistant/instructions", { leader: "9", text: "Drafts to post are my move." })).body).toEqual({
      instructions: "Drafts to post are my move.",
    });
    expect(store.leaderInstructionsSent("other")).toBe(true);
    expect((await (await app.request("/assistant/status")).json()).leaderInstructions).toEqual([
      { leaderNum: 9, text: "Drafts to post are my move." },
    ]);
  });

  it("starts it fresh in a new session, and names only the current one as kept", async () => {
    // The archive and delete routes refuse what `assistantKeptReason` names: the assistant now, but
    // not an earlier one, whose archived conversation the user may delete.
    const { post, app, service, injected } = await setup();
    setAssistantService(service);
    await post("/assistant/instructions", { text: "Keep my list short." });
    await vi.advanceTimersByTimeAsync(0);
    expect(injected).toHaveLength(1);
    expect(assistantKeptReason("assistant-1")).toMatch(/always keeps one assistant/);
    expect(assistantKeptReason("leader")).toBeUndefined();
    expect((await post("/assistant/start-fresh", {})).body).toEqual({
      sessionId: "assistant-2",
    });
    expect(assistantKeptReason("assistant-1")).toBeUndefined();
    expect(assistantKeptReason("assistant-2")).toBeDefined();
    const status = await (await app.request("/assistant/status")).json();
    expect(status).toMatchObject({
      status: { paused: false },
      instructions: "Keep my list short.",
    });
  });
});
