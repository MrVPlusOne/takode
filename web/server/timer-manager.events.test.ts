import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionTimerFile } from "./timer-types.js";
import type { TimerEventReading } from "./timer-event-reader.js";
import type { TimerCondition } from "../shared/timer-events.js";

// Timers that wait for events (`--when`): every sweep reads where the events stand and wakes the
// session once, when all of them hold together. What each event means is tested with its reader.

const mockFiles = new Map<string, SessionTimerFile>();

// Keep timer persistence in memory so these tests never touch disk.
vi.mock("./timer-store.js", () => ({
  loadTimers: vi.fn(async (sessionId: string) => mockFiles.get(sessionId) ?? { sessionId, nextId: 1, timers: [] }),
  saveTimers: vi.fn(async (data: SessionTimerFile) => {
    mockFiles.set(data.sessionId, JSON.parse(JSON.stringify(data)));
  }),
  deleteTimers: vi.fn(async (sessionId: string) => {
    mockFiles.delete(sessionId);
  }),
  listTimerSessions: vi.fn(async () => [...mockFiles.keys()]),
  getTimerDir: vi.fn(() => "/tmp/mock-timers"),
}));

import { TimerManager } from "./timer-manager.js";
import { isTimerReminderFiring } from "./bridge/adapter-browser-routing-timer.js";

const START = new Date("2026-12-21T12:00:00Z").getTime();
const HOUR = 3_600_000;

describe("TimerManager event waits", () => {
  let bridge: any;
  let paused: boolean;
  /** What each event reads as now, by target; anything else is still missing. */
  let readings: Record<string, TimerEventReading | Promise<TimerEventReading>>;
  let read: ReturnType<typeof vi.fn<(condition: TimerCondition, wait: object) => Promise<TimerEventReading>>>;
  let manager: TimerManager;

  const missing = (text: string): TimerEventReading => ({ steps: [{ text, done: false }] });
  const holds = (text: string): TimerEventReading => ({ steps: [{ text, done: true }] });

  beforeEach(() => {
    // Only Date is faked: reads settle through real microtasks and setImmediate.
    vi.useFakeTimers({ now: START, toFake: ["Date"] });
    mockFiles.clear();
    paused = false;
    readings = {};
    bridge = {
      injectUserMessage: vi.fn(() => "sent"),
      broadcastToSession: vi.fn(),
      isSessionPaused: () => paused,
    };
    read = vi.fn(async ({ target = "restart" }) => readings[target] ?? missing(`${target} to finish`));
    manager = new TimerManager(bridge, null, { read });
  });

  afterEach(() => {
    manager.destroy();
    vi.useRealTimers();
  });

  async function sweep(afterMs = 0): Promise<void> {
    vi.setSystemTime(Date.now() + afterMs);
    await manager.sweepDueTimersNow();
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
  }

  const messages = () => bridge.injectUserMessage.mock.calls.map((call: unknown[]) => call[1] as string);

  it("wakes the session once, with its note and thread, when the event happens", async () => {
    const timer = await manager.createTimer("s1", {
      title: "Check it live",
      description: "Open a long thread.",
      threadKey: "q-9",
      when: ["done:q-1"],
    });
    expect(timer).toMatchObject({ id: "t1", type: "event", nextFireAt: null, originalSpec: "done:q-1" });
    // `restart` counts from when the wait began.
    expect(read).toHaveBeenCalledWith({ event: "done", target: "q-1" }, { sessionId: "s1", since: START });

    await sweep(48 * HOUR);
    expect(messages()).toEqual([]);

    readings["q-1"] = holds("q-1 is done");
    await sweep();
    await sweep();
    expect(messages()).toHaveLength(1);
    expect(messages()[0]).toMatch(/^\[⏰ Timer t1 reminder\] Check it live\n\nWhat this timer waited for has happened/);
    expect(messages()[0]).toContain("q-1 is done.");
    expect(messages()[0]).toContain("Earlier note:\nOpen a long thread.");
    // Delivery, routing and quiet-turn rules treat it as an ordinary timer firing.
    const [, content, agentSource, , route, extra] = bridge.injectUserMessage.mock.calls[0]!;
    expect(isTimerReminderFiring({ content, agentSource, timerFiring: extra.timerFiring })).toBe(true);
    expect(route).toMatchObject({ threadKey: "q-9" });
    expect(manager.listTimers("s1")).toEqual([]);
    expect(mockFiles.get("s1")!.timers).toEqual([]);
  });

  it("waits until all events hold together, and shows and saves each one's progress", async () => {
    readings["laptop"] = holds("laptop is online");
    await manager.createTimer("s1", { title: "Copy", when: ["done:q-1,online:laptop"] });

    // The laptop leaves before the quest is done: one event that held earlier is not enough.
    readings["laptop"] = missing("laptop to come online");
    readings["q-1"] = holds("q-1 is done");
    bridge.broadcastToSession.mockClear();
    await sweep();
    expect(messages()).toEqual([]);
    expect(mockFiles.get("s1")!.timers[0]!.waitsFor!.map(({ steps }) => steps[0]!.done)).toEqual([true, false]);
    expect(bridge.broadcastToSession).toHaveBeenCalledTimes(1);
    // Nothing new, nothing sent to browsers.
    await sweep();
    expect(bridge.broadcastToSession).toHaveBeenCalledTimes(1);

    readings["laptop"] = holds("laptop is online");
    await sweep();
    expect(messages()[0]).toContain("q-1 is done; laptop is online.");
  });

  it("creates nothing for events that already hold, and refuses one that can never happen", async () => {
    readings["q-1"] = holds("q-1 is done");
    const held = await manager.createTimer("s1", { title: "x", when: ["done:q-1"] });
    expect(held.waitsFor![0]!.steps).toEqual([{ text: "q-1 is done", done: true }]);

    readings["q-2"] = { steps: [], impossible: "q-2 does not exist" };
    await expect(manager.createTimer("s1", { title: "x", when: ["done:q-2"] })).rejects.toThrow("q-2 does not exist");
    await expect(manager.createTimer("s1", { title: "x", when: ["done:q-3"], check: "true" })).rejects.toThrow(
      "--check",
    );
    expect(manager.listTimers("s1")).toEqual([]);
  });

  it("keeps a timer created while the session's only other wait ends", async () => {
    // The ending wait empties the session's timers, which drops them from memory while the new one is still read.
    await manager.createTimer("s1", { title: "first", when: ["done:q-1"] });
    let finish!: (reading: TimerEventReading) => void;
    readings["q-2"] = new Promise((resolve) => (finish = resolve));
    const created = manager.createTimer("s1", { title: "second", when: ["done:q-2"] });
    readings["q-1"] = holds("q-1 is done");
    await sweep();
    finish(missing("q-2 to finish"));
    await created;
    expect(manager.listTimers("s1").map(({ title }) => title)).toEqual(["second"]);
  });

  it("ends the wait and says why when its event can no longer happen", async () => {
    await manager.createTimer("s1", { title: "Check it live", when: ["live:q-1"] });
    readings["q-1"] = { steps: [], impossible: "q-1 was cancelled" };
    await sweep();
    expect(messages()[0]).toContain("can no longer happen, so the timer has ended: q-1 was cancelled.");
    expect(manager.listTimers("s1")).toEqual([]);
  });

  it("reminds only when asked to, after twice as long each time", async () => {
    await manager.createTimer("s1", { title: "Copy", when: ["online:laptop"], remindAfter: "6h" });
    await sweep(6 * HOUR);
    expect(messages()).toHaveLength(1);
    expect(messages()[0]).toContain("still waits for laptop to finish");
    expect(messages()[0]).toContain("next reminder comes in 12h");
    await sweep(11 * HOUR);
    expect(messages()).toHaveLength(1);
    await sweep(HOUR);
    expect(messages()).toHaveLength(2);
    expect(manager.listTimers("s1")).toHaveLength(1);
  });

  it("keeps waiting through a restart, and fires for what happened while the server was down", async () => {
    await manager.createTimer("s1", { title: "After restart", when: ["restart"] });
    manager.destroy();

    manager = new TimerManager(bridge, null, { read });
    await manager.startAll();
    readings["restart"] = holds("Takode restarted");
    // A wait has no due time, so startup recovery does not relaunch the session for it.
    expect(manager.getDueTimerSessionIds()).toEqual([]);
    await sweep();
    expect(messages()[0]).toContain("Takode restarted");
  });

  it("holds a paused session's wake until it resumes, and drops one for a timer cancelled during the read", async () => {
    await manager.createTimer("s1", { title: "x", when: ["done:q-1"] });
    readings["q-1"] = holds("q-1 is done");
    paused = true;
    await sweep();
    expect(messages()).toEqual([]);

    paused = false;
    let finish!: (reading: TimerEventReading) => void;
    readings["q-1"] = new Promise((resolve) => (finish = resolve));
    await sweep();
    await manager.cancelTimer("s1", "t1", { notify: false });
    finish(holds("q-1 is done"));
    await sweep();
    expect(messages()).toEqual([]);
  });

  it("goes on with other waits when reading one fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await manager.createTimer("s1", { title: "a", when: ["done:q-1"] });
    await manager.createTimer("s1", { title: "b", when: ["done:q-2"] });
    readings["q-1"] = Promise.reject(new Error("quest store unreadable"));
    readings["q-2"] = holds("q-2 is done");
    await sweep();
    expect(messages()).toHaveLength(1);
    expect(manager.listTimers("s1").map(({ title }) => title)).toEqual(["a"]);
  });
});
