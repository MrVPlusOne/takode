import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { SessionNotification } from "../session-types.js";
import { _resetForTest as resetSettingsForTest, updateSettings } from "../settings-manager.js";
import { buildNeedsInputReminderTextForDirectUserMessage } from "./adapter-browser-routing-needs-input-reminder.js";

/**
 * What the reminder that comes with a user's message says about its thread's open questions. How it is
 * delivered and kept in history is in `adapter-browser-routing-needs-input-reminder.test.ts`.
 */

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "reminder-text-"));
  resetSettingsForTest(join(dir, "settings.json"));
});
afterEach(async () => {
  resetSettingsForTest();
  await rm(dir, { recursive: true, force: true });
});

const question = (id: string, summary: string, timestamp: number, later?: true): SessionNotification => ({
  id,
  category: "needs-input",
  summary,
  timestamp,
  messageId: null,
  done: false,
  threadKey: "q-7",
  ...(later ? { later } : {}),
});

const reminder = (...notifications: SessionNotification[]) =>
  buildNeedsInputReminderTextForDirectUserMessage(
    { id: "leader", notifications } as never,
    { type: "user_message", content: "The covers can wait", threadKey: "q-7" },
    { getLauncherSessionInfo: () => ({ isOrchestrator: true }) } as never,
  );

// A user who writes that something can wait does it here, where the leader reads which questions wait.
it("offers the command that puts a question off, for one not in Later yet", () => {
  updateSettings({ assistantOrderEnabled: true });
  const both = reminder(question("n-8", "Pick a cover", 800, true), question("n-6", "Ship it?", 600));
  expect(both).toContain("8. Pick a cover (in the user's Later)");
  expect(both).toContain("takode attention later n-6 ");
  expect(reminder(question("n-8", "Pick a cover", 800, true))).not.toContain("takode attention later");
});

it("offers it only where Later works, with the assistant order on", () => {
  updateSettings({ assistantOrderEnabled: false });
  const text = reminder(question("n-6", "Ship it?", 600));
  expect(text).toContain("6. Ship it?");
  expect(text).not.toContain("takode attention later");
});
