import { describe, expect, it, vi } from "vitest";
import type { CliLauncher } from "./cli-launcher.js";
import { setLibrarySessionArchiver } from "./library-session-creator.js";
import { archiveRetiredSideChats } from "./retired-side-chats.js";
import { restorePersistedSessions } from "./bridge/session-registry-controller.js";

/**
 * The hidden sessions of the retired Side Chat feature carry the legacy `slackThreadId` marker in
 * the launcher's saved state. Startup archives the ones still active and leaves every other session,
 * including hidden delegate children and already archived Side Chats, alone.
 */
describe("archiveRetiredSideChats", () => {
  it("archives active Side Chat sessions and nothing else", async () => {
    const archived: string[] = [];
    setLibrarySessionArchiver(async (sessionId) => {
      archived.push(sessionId);
    });
    const sessions = [
      { sessionId: "root" },
      { sessionId: "side-chat", hidden: true, parentSessionId: "root", slackThreadId: "st-1" },
      { sessionId: "old-side-chat", hidden: true, parentSessionId: "root", slackThreadId: "st-2", archived: true },
      { sessionId: "delegate", hidden: true, parentSessionId: "root" },
    ];
    const launcher = { listSessions: () => sessions } as unknown as CliLauncher;

    await archiveRetiredSideChats(launcher);

    expect(archived).toEqual(["side-chat"]);
  });

  it("keeps going when one session fails to archive", async () => {
    // A failure is logged and left for the next start; the remaining Side Chats are still archived.
    const archived: string[] = [];
    setLibrarySessionArchiver(async (sessionId) => {
      if (sessionId === "broken") throw new Error("kill failed");
      archived.push(sessionId);
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const sessions = [
      { sessionId: "broken", slackThreadId: "st-1" },
      { sessionId: "fine", slackThreadId: "st-2" },
    ];
    const launcher = { listSessions: () => sessions } as unknown as CliLauncher;

    await archiveRetiredSideChats(launcher);

    expect(archived).toEqual(["fine"]);
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });
});

/**
 * Saved sessions may still hold the retired feature's records: a root session's list of its Side
 * Chats and a child's link to its root. Restoring drops them, so they are neither sent to browsers
 * nor written back at the next save.
 */
describe("restoring sessions saved with Side Chat records", () => {
  it("drops the records and keeps the rest of the state", async () => {
    const persisted = {
      id: "root",
      state: {
        backend_type: "codex",
        cwd: "/repo",
        slackThreads: { "st-1": { id: "st-1", childSessionId: "child" } },
        slackThreadChild: { rootSessionId: "other", threadId: "st-2" },
      },
      messageHistory: [],
      pendingMessages: [],
      pendingPermissions: [],
    };
    const sessions = new Map<string, any>();

    await restorePersistedSessions(sessions, [persisted], {
      recoverToolStartTimesFromHistory: vi.fn(),
      finalizeRecoveredDisconnectedTerminalTools: vi.fn(),
      scheduleCodexToolResultWatchdogs: vi.fn(),
      reconcileRestoredBoardState: vi.fn(async () => {}),
    });

    const state = sessions.get("root")?.state;
    expect(state).toMatchObject({ backend_type: "codex", cwd: "/repo" });
    expect(state).not.toHaveProperty("slackThreads");
    expect(state).not.toHaveProperty("slackThreadChild");
  });
});
