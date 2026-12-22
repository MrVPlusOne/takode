import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockExecSync = vi.hoisted(() => vi.fn());
const mockExec = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", () => ({ execSync: mockExecSync, exec: mockExec }));
vi.mock("node:crypto", () => ({ randomUUID: () => "test-uuid" }));

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addSessionSaveListener } from "./artifact-library.js";
import { labelAttentionItems, putOffAttentionItem } from "./bridge/attention-triage.js";
import {
  HOLD_MAX_MS,
  reconsiderHeldResults,
  startResultAlertHold,
  stopResultAlertHold,
} from "./bridge/result-alert-hold.js";
import { recordAnswerUnreadNotifications } from "./bridge/session-registry-controller.js";
import { SessionStore } from "./session-store.js";
import { WsBridge, type SocketData } from "./ws-bridge.js";
import { createClaudeSdkTestBackend } from "./claude-sdk-test-helpers.js";
import type { AttentionTriageLine } from "../shared/attention-triage.js";

// With Assistant Order on, a leader's new result sounds only once its Scribe has labelled it, and
// not while it sits in FYI (labelled fyi, or unlabelled while its thread still works). These tests
// drive the real bridge: every session save re-decides held threads, as at server start.

addSessionSaveListener(reconsiderHeldResults);

let assistantOrder = true;

function makeBrowserSocket(sessionId: string) {
  return { data: { kind: "browser", sessionId } as SocketData, send: vi.fn(), close: vi.fn(), readyState: 1 } as any;
}

function alertsSent(socket: { send: ReturnType<typeof vi.fn> }) {
  return socket.send.mock.calls
    .map((call) => JSON.parse(String(call[0])))
    .filter((msg) => msg.type === "attention_alert")
    .map(({ kind, thread_key }) => ({ kind, thread_key }));
}

function setup() {
  const bridge = new WsBridge();
  bridge.store = new SessionStore(mkdtempSync(join(tmpdir(), "fyi-result-alerts-")));
  for (const id of ["leader", "solo"]) createClaudeSdkTestBackend(id).attach(bridge);
  const leader = bridge.getSession("leader")!;
  leader.state.isOrchestrator = true;
  const browser = makeBrowserSocket("solo");
  bridge.handleBrowserOpen(browser, "solo");
  browser.send.mockClear();
  const deps = {
    isHerdedWorkerSession: () => false,
    getLauncherSessionInfo: (sessionId: string) => ({ isOrchestrator: sessionId === "leader" }),
    broadcastToBrowsers: (session: any, msg: any) => bridge.broadcastToSession(session.id, msg),
    persistSession: (session: any) => bridge.persistSessionById(session.id),
  };
  const answer = (threadKey: string, id: string, options: { urgent?: boolean } = {}) =>
    recordAnswerUnreadNotifications(
      leader,
      [
        {
          type: "assistant",
          message: { id, content: [{ type: "text", text: `${threadKey} news` }] },
          parent_tool_use_id: null,
          timestamp: Date.now(),
          threadKey,
          questId: threadKey,
          threadAnswer: {
            version: 2,
            answerUserMessageIds: [],
            authoredThreadKey: threadKey,
            ...(options.urgent ? { urgent: true } : {}),
          },
        } as any,
      ],
      deps,
    );
  // The Scribe labels a thread with a message sent after its results arrived.
  const label = (ref: string, effort: AttentionTriageLine["effort"]) =>
    labelAttentionItems(
      leader,
      [{ ref, effort, waits: effort === "fyi" ? "none" : "next", step: "Read it" }],
      { through: Date.now(), now: Date.now() },
      { persistSession: () => bridge.persistSessionById("leader") },
    );
  const setWorking = (threadKey: string, working: boolean) => {
    leader.state.leaderThreadStatuses = working ? ({ [threadKey]: { kind: "waiting" } } as any) : {};
    bridge.persistSessionById("leader");
  };
  return { bridge, browser, leader, answer, label, setWorking };
}

/** Lets the held threads' decisions, queued after each save, run. */
const settle = () => new Promise<void>((resolve) => queueMicrotask(resolve));

describe("result sounds with the assistant order", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    assistantOrder = true;
    startResultAlertHold(() => assistantOrder);
  });
  afterEach(() => {
    stopResultAlertHold();
    vi.useRealTimers();
  });

  it("sounds a result once the Scribe labels it as needing reading", async () => {
    const { browser, answer, label } = setup();

    answer("q-1", "a1");
    await settle();
    expect(alertsSent(browser)).toEqual([]);

    vi.advanceTimersByTime(30_000);
    label("q-1", "quick");
    await settle();
    expect(alertsSent(browser)).toEqual([{ kind: "result", thread_key: "q-1" }]);
  });

  it("never sounds a result the Scribe labels FYI, and sounds the thread's next one that needs reading", async () => {
    const { browser, answer, label } = setup();

    answer("q-1", "a1");
    vi.advanceTimersByTime(30_000);
    label("q-1", "fyi");
    await settle();
    vi.advanceTimersByTime(HOLD_MAX_MS);
    await settle();
    expect(alertsSent(browser)).toEqual([]);

    // The thread still has an unread result, but it never sounded, so the next one may.
    vi.advanceTimersByTime(60_000);
    answer("q-1", "a2");
    vi.advanceTimersByTime(30_000);
    label("q-1", "think");
    await settle();
    expect(alertsSent(browser)).toEqual([{ kind: "result", thread_key: "q-1" }]);
  });

  it("keeps a result quiet while its thread works unlabelled, and sounds it once the work ends outside FYI", async () => {
    const { browser, answer, setWorking } = setup();
    setWorking("q-1", true);

    answer("q-1", "a1");
    vi.advanceTimersByTime(HOLD_MAX_MS);
    await settle();
    expect(alertsSent(browser)).toEqual([]);

    setWorking("q-1", false);
    await settle();
    expect(alertsSent(browser)).toEqual([{ kind: "result", thread_key: "q-1" }]);
  });

  // A result labelled as a step while its thread still works waits as still being worked on: it
  // sounds when the work settles and it comes up. One the assistant labels `ready` (a finished part
  // the user can take now) sounds at once.
  it("keeps a labelled result quiet while its thread works, unless it is ready", async () => {
    const { browser, leader, bridge, answer, label, setWorking } = setup();
    setWorking("q-1", true);
    answer("q-1", "a1");
    vi.advanceTimersByTime(30_000);
    label("q-1", "think");
    vi.advanceTimersByTime(HOLD_MAX_MS);
    await settle();
    expect(alertsSent(browser)).toEqual([]);
    setWorking("q-1", false);
    await settle();
    expect(alertsSent(browser)).toEqual([{ kind: "result", thread_key: "q-1" }]);

    leader.state.leaderThreadStatuses = { "q-2": { kind: "waiting" } } as any;
    answer("q-2", "b1");
    vi.advanceTimersByTime(30_000);
    labelAttentionItems(
      leader,
      [{ ref: "q-2", effort: "think", waits: "next", step: "Try episodes 1-10", ready: true }],
      { through: Date.now(), now: Date.now() },
      { persistSession: () => bridge.persistSessionById("leader") },
    );
    await settle();
    expect(alertsSent(browser)).toEqual([
      { kind: "result", thread_key: "q-1" },
      { kind: "result", thread_key: "q-2" },
    ]);
  });

  // An interim note in a thread its Scribe judged earlier stays in that judgment's place while its own
  // label is due; while the thread works it keeps waiting past HOLD_MAX_MS, as an FYI would.
  it("keeps an interim result quiet in a working thread its Scribe judged earlier", async () => {
    const { browser, leader, answer, label, setWorking } = setup();
    answer("q-1", "a1");
    vi.advanceTimersByTime(30_000);
    label("q-1", "think");
    await settle();
    expect(alertsSent(browser)).toEqual([{ kind: "result", thread_key: "q-1" }]);
    // The user read it; the thread's earlier label stays.
    for (const notification of leader.notifications) notification.done = true;

    vi.advanceTimersByTime(60_000);
    setWorking("q-1", true);
    answer("q-1", "a2");
    vi.advanceTimersByTime(HOLD_MAX_MS);
    await settle();
    expect(alertsSent(browser)).toHaveLength(1);
    setWorking("q-1", false);
    await settle();
    expect(alertsSent(browser)).toHaveLength(2);
  });

  // A second result within the first one's two minutes, while the thread works: the hold of the first
  // doesn't ring at its due time for want of a label.
  it("keeps quiet at the first result's due time when a second arrives while the thread works", async () => {
    const { browser, answer, setWorking } = setup();
    setWorking("q-1", true);
    answer("q-1", "a1");
    vi.advanceTimersByTime(90_000);
    answer("q-1", "a2");
    vi.advanceTimersByTime(HOLD_MAX_MS);
    await settle();
    expect(alertsSent(browser)).toEqual([]);
  });

  it("sounds an unlabelled result at the latest after HOLD_MAX_MS when it isn't FYI", async () => {
    const { browser, answer } = setup();

    answer("q-1", "a1");
    vi.advanceTimersByTime(HOLD_MAX_MS - 1);
    await settle();
    expect(alertsSent(browser)).toEqual([]);
    vi.advanceTimersByTime(1);
    await settle();
    expect(alertsSent(browser)).toEqual([{ kind: "result", thread_key: "q-1" }]);
  });

  // Put off (Later) before its label came: the user already chose not to deal with it now.
  it("keeps a result quiet that the user put off before its label", async () => {
    const { bridge, browser, leader, answer, label } = setup();

    answer("q-1", "a1");
    vi.advanceTimersByTime(10_000);
    putOffAttentionItem(leader, "q-1", { persistSession: () => bridge.persistSessionById("leader") });
    await settle();
    label("q-1", "think");
    vi.advanceTimersByTime(HOLD_MAX_MS);
    await settle();
    expect(alertsSent(browser)).toEqual([]);
  });

  // Labelled as a step that can only be done from a later time: nothing to do now, so no sound.
  it("keeps quiet a result labelled as only possible from a later time", async () => {
    const { bridge, browser, leader, answer } = setup();
    answer("q-1", "a1");
    vi.advanceTimersByTime(30_000);
    labelAttentionItems(
      leader,
      [{ ref: "q-1", effort: "errand", waits: "next", from: Date.now() + 20 * 3_600_000, step: "Keep it on" }],
      { through: Date.now(), now: Date.now() },
      { persistSession: () => bridge.persistSessionById("leader") },
    );
    vi.advanceTimersByTime(HOLD_MAX_MS);
    await settle();
    expect(alertsSent(browser)).toEqual([]);
  });

  it("drops the sound of a result read before its label", async () => {
    const { bridge, browser, leader, answer, label } = setup();

    answer("q-1", "a1");
    for (const notification of leader.notifications) notification.done = true;
    bridge.persistSessionById("leader");
    await settle();
    label("q-1", "quick");
    vi.advanceTimersByTime(HOLD_MAX_MS);
    await settle();
    expect(alertsSent(browser)).toEqual([]);
  });

  it("sounds once for a thread that already sounded, and an urgent answer at once", async () => {
    const { browser, answer, label } = setup();

    answer("q-1", "a1");
    vi.advanceTimersByTime(30_000);
    label("q-1", "quick");
    await settle();
    answer("q-1", "a2");
    vi.advanceTimersByTime(HOLD_MAX_MS);
    await settle();
    answer("q-2", "a3", { urgent: true });

    expect(alertsSent(browser)).toEqual([
      { kind: "result", thread_key: "q-1" },
      { kind: "result", thread_key: "q-2" },
    ]);
  });

  it("sounds at once with the assistant order off", () => {
    assistantOrder = false;
    const { browser, answer } = setup();

    answer("q-1", "a1");

    expect(alertsSent(browser)).toEqual([{ kind: "result", thread_key: "q-1" }]);
  });
});
