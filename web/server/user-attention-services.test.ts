import { rm } from "node:fs/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/**
 * The end of quiet mode, through the real services as the server starts them: questions, other phone
 * alerts and overdue to-dos wait in three places and must still ring as one.
 */

// The modules read HOME as they load. They are imported here rather than in the test, because on a
// busy machine loading them can take longer than a test may.
const home = await vi.hoisted(async () => {
  const { mkdtemp } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const original = process.env.HOME;
  const dir = await mkdtemp(join(tmpdir(), "user-attention-"));
  process.env.HOME = dir;
  return { original, dir };
});

import { PushoverNotifier } from "./pushover.js";
import { todoStore } from "./todo-store.js";
import { startUserAttentionServices } from "./user-attention-services.js";
import type { WebPushAlert } from "./web-push.js";

beforeEach(() => {
  // Overdue to-dos also wait out the night's quiet hours, so the clock says noon.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 23, 12, 0) });
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  process.env.HOME = home.original;
  vi.useRealTimers();
  vi.restoreAllMocks();
  await rm(home.dir, { recursive: true, force: true });
});

it("rings once for everything that waited for quiet mode to end", async () => {
  vi.spyOn(todoStore, "snapshot").mockResolvedValue({
    items: [{ id: "td-1", status: "todo", markdown: "Send the invoice", due: "2026-01-02" }],
  } as never);
  const question = { id: "n-1", category: "needs-input", summary: "Ship it?", ringDue: true };
  const session = { id: "leader", notifications: [question], messageHistory: [], state: {} };
  const alerts: WebPushAlert[] = [];
  const pushoverNotifier = new PushoverNotifier({
    getSettings: () => ({
      pushoverUserKey: "",
      pushoverApiToken: "",
      pushoverDelaySeconds: 0,
      pushoverEnabled: false,
    }),
    getBaseUrl: () => "http://localhost:3456",
    getServerName: () => "My Server",
    getSessionName: () => "Takode",
    getSessionActivity: () => undefined,
    getLastReadAt: () => 0,
    webPush: { hasSubscriptions: () => true, sendAlert: async (alert) => void alerts.push(alert) },
  });
  const services = await startUserAttentionServices({
    launcher: { listSessions: () => [], getSession: () => undefined, getSessionNum: () => null },
    wsBridge: {
      sessions: new Map([[session.id, session]]),
      getSession: () => session,
      broadcastGlobal: () => {},
      persistSessionById: () => {},
    },
    sessionStore: {},
    pushoverNotifier,
    waitingUserQuestions: () => [
      { key: "leader:n-1", sessionId: session.id, askedAt: Date.now() - 3_600_000, notification: question },
    ],
  } as never);
  try {
    services.quietMode.turnOn(undefined, "user");
    pushoverNotifier.scheduleNotification("leader", "urgent-result", "The build is broken", undefined, {
      notificationId: "u-1",
      isStillOpen: () => true,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(alerts).toEqual([]);

    services.quietMode.turnOff();
    await vi.waitFor(() => expect(alerts).toHaveLength(1), { timeout: 5_000 });
    expect(alerts[0]!.title).toBe("Waiting for you: 1 urgent result, 1 question, 1 overdue to-do");
    expect(question.ringDue).toBeUndefined();
  } finally {
    services.destroy();
    // Its last saves finish before their folder is removed.
    await Promise.all([services.quietMode.flush(), services.userPresence.flush()]);
    pushoverNotifier.destroy();
  }
});
