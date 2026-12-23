import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setQuietMode, type QuietMode } from "./quiet-mode.js";
import { PushoverNotifier, type PushoverNotifierOpts } from "./pushover.js";
import { QuestionRings, type RingingQuestion } from "./question-rings.js";
import type { WebPushAlert, WebPushDelivery } from "./web-push.js";

/**
 * Tests for Web Push delivery through the shared phone-alert scheduler: Web Push
 * works without Pushover, shares its delay and cancellation, and never sends any
 * follow-up push for an alert already shown. On iOS a follow-up "retraction" push
 * could not close the shown alert and only added another notification, so the
 * scheduler must not send one. The channel itself is faked; web-push.test.ts covers it.
 */

const PUSHOVER_API_URL = "https://api.pushover.net/1/messages.json";
class FakeWebPush implements WebPushDelivery {
  alerts: WebPushAlert[] = [];
  subscribed = true;

  hasSubscriptions() {
    return this.subscribed;
  }

  async sendAlert(alert: WebPushAlert) {
    this.alerts.push(alert);
  }
}

describe("PushoverNotifier with Web Push", () => {
  // A phone cannot show an alert silently, so in quiet mode it gets none; what still needs the user is
  // told once when quiet mode ends, which must not ring for what they have already dealt with.
  describe("in quiet mode", () => {
    let quiet: boolean;
    const ask = (sessionId: string, id: string, isStillOpen = () => true) =>
      notifier.scheduleNotification(sessionId, "question", `Question ${id}`, undefined, {
        notificationId: id,
        skipReadCheck: true,
        isStillOpen,
      });

    beforeEach(() => {
      quiet = true;
      setQuietMode({ current: () => (quiet ? { since: 0, by: "user" } : null) } as unknown as QuietMode);
    });
    afterEach(() => setQuietMode(null));

    const end = async () => {
      quiet = false;
      notifier.releaseHeld();
      await vi.advanceTimersByTimeAsync(0);
    };

    it("sends nothing while it is on, then one alert for everything still open", async () => {
      makeNotifier({ getSessionName: (id) => ({ a: "Training leader", b: "Takode" })[id] });
      ask("a", "n-1");
      let answered = false;
      ask("b", "n-2", () => !answered);
      notifier.scheduleNotification("b", "completed");
      await vi.advanceTimersByTimeAsync(3_600_000);
      expect(webPush.alerts).toEqual([]);
      answered = true;
      await end();
      expect(webPush.alerts).toEqual([
        expect.objectContaining({
          title: "Waiting for you: 1 question, 1 update",
          body: "My Server — Training leader, Takode",
        }),
      ]);
    });

    it("sends a single one as itself, none that is dealt with, and one the user may see in Takode after they leave", async () => {
      makeNotifier();
      ask("a", "n-1");
      await vi.advanceTimersByTimeAsync(60_000);
      await end();
      expect(webPush.alerts).toEqual([
        expect.objectContaining({ title: "Takode needs input", body: "My Server — Refactor auth\nQuestion n-1" }),
      ]);

      quiet = true;
      ask("b", "n-2");
      await vi.advanceTimersByTimeAsync(60_000);
      const left = Date.now() + 5 * 60_000;
      notifier.mayRingAt = (now) => Math.max(now, left);
      await end();
      expect(webPush.alerts).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(webPush.alerts).toHaveLength(2);
      quiet = true;
      ask("c", "n-3", () => false);
      await vi.advanceTimersByTimeAsync(60_000);
      await end();
      expect(webPush.alerts).toHaveLength(2);
    });

    // Questions wait in QuestionRings, everything else in the notifier. On Dec 23 quiet mode ended with
    // two alerts 14 s apart: an urgent answer, then the 8 questions still waiting from the night.
    it("sends questions and other held alerts as one, whichever of the two would ring first", async () => {
      makeNotifier({ getSessionName: (id) => ({ a: "Training leader", b: "Takode" })[id] });
      let due: RingingQuestion[] = [];
      const rings = new QuestionRings({
        dueQuestions: () => due,
        facts: () => ({ lastActiveAt: null, viewing: false }),
        delayMs: () => 30_000,
        isEnabled: () => true,
        send: (questions) => notifier.sendQuestions(questions),
        markRung: (rung) => {
          due = due.filter((question) => !rung.includes(question));
        },
      });
      notifier.takeDueQuestions = () => rings.takeDue();
      const night = async (urgentId: string) => {
        quiet = true;
        due = ["n-1", "n-2"].map((id) => ({ sessionId: "a", notificationId: id, summary: id, askedAt: Date.now() }));
        notifier.scheduleNotification("b", "urgent-result", "The build is broken", undefined, {
          notificationId: urgentId,
          isStillOpen: () => true,
        });
        await vi.advanceTimersByTimeAsync(3_600_000);
        rings.check();
      };
      const together = expect.objectContaining({
        title: "Waiting for you: 1 urgent result, 2 questions",
        body: "My Server — Takode, Training leader",
        url: "/#/attention",
      });

      await night("u-1");
      expect(webPush.alerts).toEqual([]);
      await end();
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      rings.check();
      expect(webPush.alerts).toEqual([together]);
      expect(webPush.alerts[0]!.subjects).toHaveLength(3);

      // The questions' own check can also come first, such as when the user leaves Takode later.
      await night("u-2");
      quiet = false;
      rings.check();
      await end();
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(webPush.alerts).toEqual([together, together]);

      // With nothing else held, the questions ring as they always do, at once when quiet mode ends.
      await night("u-3");
      notifier.cancelNotification("b", "u-3");
      await end();
      expect(webPush.alerts.at(-1)).toMatchObject({ title: "2 questions waiting for you" });

      // To-dos that became overdue meanwhile join it too, or ring as they always do.
      const todo = { id: "td-1", due: "2026-12-22", title: "Send the invoice" };
      await night("u-4");
      quiet = false;
      notifier.releaseHeld([todo]);
      expect(webPush.alerts.at(-1)).toMatchObject({
        title: "Waiting for you: 1 urgent result, 2 questions, 1 overdue to-do",
        body: "My Server — Takode, Training leader\nOverdue: Send the invoice",
      });
      notifier.releaseHeld([todo]);
      expect(webPush.alerts.at(-1)).toMatchObject({ title: "To-do overdue", body: "Send the invoice" });
      expect(webPush.alerts).toHaveLength(5);
    });

    it("leaves an alert that is not due yet when it ends to its own time", async () => {
      makeNotifier();
      ask("a", "n-1");
      await vi.advanceTimersByTimeAsync(10_000);
      await end();
      expect(webPush.alerts).toEqual([]);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(webPush.alerts).toHaveLength(1);
    });
  });

  let notifier: PushoverNotifier;
  let webPush: FakeWebPush;
  let lastReadAt: number;

  function makeNotifier(overrides?: Partial<PushoverNotifierOpts>) {
    notifier = new PushoverNotifier({
      // Pushover is off: Web Push alone must keep the scheduler running.
      getSettings: () => ({
        pushoverUserKey: "",
        pushoverApiToken: "",
        pushoverDelaySeconds: 30,
        pushoverEnabled: false,
      }),
      getBaseUrl: () => "http://localhost:3456",
      getServerName: () => "My Server",
      getSessionName: () => "Refactor auth",
      getSessionActivity: () => undefined,
      getLastReadAt: () => lastReadAt,
      webPush,
      ...overrides,
    });
    return notifier;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200 }));
    vi.spyOn(console, "log").mockImplementation(() => {});
    webPush = new FakeWebPush();
    lastReadAt = 0;
  });

  afterEach(() => {
    notifier?.destroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("delivers through Web Push after the shared delay when Pushover is not configured", async () => {
    makeNotifier().scheduleNotification("sess-1", "question", "Which approach?", undefined, {
      notificationId: "n-1",
      skipReadCheck: true,
    });

    await vi.advanceTimersByTimeAsync(29_999);
    expect(webPush.alerts).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);

    expect(webPush.alerts).toEqual([
      expect.objectContaining({
        title: "Takode needs input",
        body: "My Server — Refactor auth\nWhich approach?",
        url: "/#/session/sess-1",
      }),
    ]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not schedule anything when neither channel is available", async () => {
    webPush.subscribed = false;
    makeNotifier().scheduleNotification("sess-1", "question", "q", undefined, { notificationId: "n-1" });
    webPush.subscribed = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(webPush.alerts).toHaveLength(0);
  });

  it("sends to both channels when Pushover is also configured", async () => {
    makeNotifier({
      getSettings: () => ({
        pushoverUserKey: "user",
        pushoverApiToken: "token",
        pushoverDelaySeconds: 30,
        pushoverEnabled: true,
      }),
    }).scheduleNotification("sess-1", "permission", "Bash: npm test", "req-1");

    await vi.advanceTimersByTimeAsync(30_000);
    expect(webPush.alerts).toHaveLength(1);
    expect(vi.mocked(fetch).mock.calls[0]![0]).toBe(PUSHOVER_API_URL);
  });

  it("does not send an alert whose question was answered before the delay", async () => {
    makeNotifier().scheduleNotification("sess-1", "question", "q", undefined, { notificationId: "n-1" });
    await vi.advanceTimersByTimeAsync(10_000);
    notifier.cancelNotification("sess-1", "n-1");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(webPush.alerts).toHaveLength(0);
  });

  it("sends no follow-up push once a delivered question is answered", async () => {
    makeNotifier().scheduleNotification("sess-1", "question", "q", undefined, { notificationId: "n-1" });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(webPush.alerts).toHaveLength(1);

    notifier.cancelNotification("sess-1", "n-1");
    await vi.advanceTimersByTimeAsync(120_000);

    expect(webPush.alerts).toHaveLength(1);
  });

  it("sends no follow-up push when a delivered review alert's session is read", async () => {
    makeNotifier().scheduleNotification("sess-1", "completed");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(webPush.alerts).toHaveLength(1);

    lastReadAt = Date.now();
    await vi.advanceTimersByTimeAsync(120_000);

    expect(webPush.alerts).toHaveLength(1);
  });

  it("links a Notify Me alert to its thread", async () => {
    makeNotifier().scheduleNotification("sess-1", "monitored-result", "Result", undefined, {
      notificationId: "monitor:q-1:r1",
      monitoredResult: { threadKey: "q-1", resultId: "r1", isPending: () => true },
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(webPush.alerts[0]!.url).toBe("/#/session/sess-1?thread=q-1");
  });

  // Each alert names what it is about, so tapping any later alert can close it once that
  // is settled (phone-alert-status.ts judges the subjects). A batch names every item still
  // in it; an alert with nothing to answer is settled by reading the session after it.
  describe("alert subjects", () => {
    it("names each question and permission request still in the batch", async () => {
      makeNotifier();
      notifier.scheduleNotification("sess-1", "question", "First", undefined, { notificationId: "n-1" });
      notifier.scheduleNotification("sess-1", "question", "Second", undefined, { notificationId: "n-2" });
      notifier.scheduleNotification("sess-1", "question", "AskUserQuestion", "req-1");
      notifier.cancelNotification("sess-1", "n-1");
      await vi.advanceTimersByTimeAsync(30_000);

      expect(webPush.alerts[0]!.subjects).toEqual([
        { kind: "permission", sessionId: "sess-1", requestId: "req-1" },
        { kind: "question", sessionId: "sess-1", notificationId: "n-2" },
      ]);
    });

    it("names the Notify Me result by thread and result ID", async () => {
      makeNotifier().scheduleNotification("sess-1", "monitored-result", "Result", undefined, {
        notificationId: "monitor:q-1:r1",
        monitoredResult: { threadKey: "q-1", resultId: "r1", isPending: () => true },
      });
      await vi.advanceTimersByTimeAsync(30_000);

      expect(webPush.alerts[0]!.subjects).toEqual([
        { kind: "notify-me", sessionId: "sess-1", threadKey: "q-1", resultId: "r1" },
      ]);
    });

    it("settles a finished-turn alert by a read after the event", async () => {
      makeNotifier();
      const scheduledAt = Date.now();
      notifier.scheduleNotification("sess-1", "completed");
      await vi.advanceTimersByTimeAsync(30_000);

      expect(webPush.alerts[0]!.subjects).toEqual([{ kind: "unread", sessionId: "sess-1", since: scheduledAt }]);
    });

    it("passes a reminder's subjects through", async () => {
      makeNotifier();
      const subjects = [{ kind: "question" as const, sessionId: "sess-1", notificationId: "n-1" }];
      await notifier.sendReminder({ title: "1 question waiting", body: "A", path: "/#/attention", subjects });

      expect(webPush.alerts[0]!.subjects).toEqual(subjects);
    });
  });

  // A bare session link reopens whichever tab the app last showed, so an alert from a
  // leader thread must name that thread, Main included, for the tap to land on it.
  it("links a needs-input alert to the thread it came from, naming Main explicitly", async () => {
    makeNotifier().scheduleNotification("sess-1", "question", "Main question", undefined, {
      notificationId: "n-1",
      threadKey: "main",
    });
    await vi.advanceTimersByTimeAsync(30_000);
    makeNotifier().scheduleNotification("sess-2", "completed", "Quest done", undefined, { threadKey: "q-7" });
    await vi.advanceTimersByTimeAsync(30_000);

    expect(webPush.alerts.map((alert) => alert.url)).toEqual([
      "/#/session/sess-1?thread=main",
      "/#/session/sess-2?thread=q-7",
    ]);
  });

  it("links a batched alert to the oldest question still waiting", async () => {
    makeNotifier();
    notifier.scheduleNotification("sess-1", "question", "First", undefined, {
      notificationId: "n-1",
      threadKey: "q-1",
    });
    notifier.scheduleNotification("sess-1", "question", "Second", undefined, {
      notificationId: "n-2",
      threadKey: "q-2",
    });
    // The first question is answered before the batch fires: the link follows the one still waiting.
    notifier.cancelNotification("sess-1", "n-1");
    await vi.advanceTimersByTimeAsync(30_000);

    expect(webPush.alerts).toHaveLength(1);
    expect(webPush.alerts[0]!.url).toBe("/#/session/sess-1?thread=q-2");
  });

  // The link names the message too, so the tap scrolls to the question or result like an
  // in-app notification link does, not just to the thread.
  it("links to the message a question or result is anchored to", async () => {
    makeNotifier();
    notifier.scheduleNotification("sess-1", "question", "First", undefined, {
      notificationId: "n-1",
      threadKey: "q-1",
      messageId: "msg-first",
    });
    notifier.scheduleNotification("sess-1", "question", "Second", undefined, {
      notificationId: "n-2",
      threadKey: "q-2",
      messageId: "msg/second",
    });
    // The batch's link follows the question still waiting, thread and message together.
    notifier.cancelNotification("sess-1", "n-1");
    await vi.advanceTimersByTimeAsync(30_000);
    makeNotifier().scheduleNotification("sess-2", "completed", "Answer", undefined, {
      threadKey: "main",
      messageId: "answer-1",
    });
    await vi.advanceTimersByTimeAsync(30_000);

    expect(webPush.alerts.map((alert) => alert.url)).toEqual([
      "/#/session/sess-1/msg/msg%2Fsecond?thread=q-2",
      "/#/session/sess-2/msg/answer-1?thread=main",
    ]);
  });

  // Follow-up reminders summarize every waiting question, so they skip the per-session delay and filters
  // and go straight to both channels, linking to the attention list. Fetch is stubbed: nothing leaves the test.
  it("sends a reminder at once to Web Push and Pushover", async () => {
    makeNotifier({
      getSettings: () => ({
        pushoverUserKey: "user",
        pushoverApiToken: "token",
        pushoverDelaySeconds: 30,
        pushoverEnabled: true,
      }),
      getBaseUrl: () => "https://takode.example/",
    });
    await notifier.sendReminder({
      title: "2 questions waiting for you (oldest 3h)",
      body: "A, B",
      path: "/#/attention",
    });

    expect(webPush.alerts).toEqual([
      { title: "2 questions waiting for you (oldest 3h)", body: "A, B", url: "/#/attention" },
    ]);
    const [url, init] = vi.mocked(fetch).mock.calls[0]!;
    expect(url).toBe(PUSHOVER_API_URL);
    const body = init!.body as URLSearchParams;
    expect(body.get("title")).toBe("2 questions waiting for you (oldest 3h)");
    expect(body.get("message")).toBe("A, B");
    expect(body.get("url")).toBe("https://takode.example/#/attention");
    expect(body.get("html")).toBe("0");
  });

  // While the user is in Takode every alert waits; one settled meanwhile never fires. A reminder at a
  // time they chose (`alarm`) keeps its time.
  it("holds an alert until the phone may ring, but not a reminder the user set", async () => {
    makeNotifier();
    let left = Date.now() + 10 * 60_000;
    notifier.mayRingAt = (now) => Math.max(now, left);
    notifier.scheduleNotification("sess-1", "permission", "Bash: ls", "req-1");
    notifier.scheduleNotification("sess-2", "permission", "Bash: rm", "req-2");
    notifier.scheduleNotification("sess-3", "question", "Reminder: ship it?", undefined, {
      notificationId: "n-1",
      alarm: true,
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(webPush.alerts.map((alert) => alert.subjects)).toEqual([
      [{ kind: "question", sessionId: "sess-3", notificationId: "n-1" }],
    ]);
    notifier.cancelPermission("sess-2", "req-2");
    // Still in Takode when the first wait ends: it waits again.
    left += 5 * 60_000;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(webPush.alerts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(webPush.alerts.slice(1).map((alert) => alert.subjects)).toEqual([
      [{ kind: "permission", sessionId: "sess-1", requestId: "req-1" }],
    ]);
  });

  it("sends one question with its text and link, and several as one alert", async () => {
    makeNotifier();
    const first = {
      sessionId: "sess-1",
      notificationId: "n-1",
      summary: "Ship it?",
      threadKey: "q-1",
      messageId: "m-1",
    };
    notifier.sendQuestions([first]);
    notifier.sendQuestions([first, { sessionId: "sess-2", notificationId: "n-2", summary: "Which name?" }]);
    expect(webPush.alerts).toEqual([
      expect.objectContaining({
        title: "Takode needs input",
        body: "My Server — Refactor auth\nShip it?",
        url: "/#/session/sess-1/msg/m-1?thread=q-1",
      }),
      expect.objectContaining({
        title: "2 questions waiting for you",
        body: "Ship it?, Which name?",
        url: "/#/attention",
      }),
    ]);
    expect(webPush.alerts[1]!.subjects).toHaveLength(2);
  });
});
