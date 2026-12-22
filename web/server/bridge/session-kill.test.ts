import { describe, expect, it, vi } from "vitest";
import { killSession } from "./session-kill.js";
import { backendAttached } from "./session-registry-controller.js";

describe("killSession", () => {
  // A stopped Claude session must not keep its old adapter attached: input
  // routed to a stopped adapter waits inside it and never asks for a relaunch,
  // while a session without an adapter queues the input and relaunches.
  it("ends the Claude adapter and detaches it from the session", async () => {
    const disconnect = vi.fn(async () => {});
    const session = { claudeSdkAdapter: { disconnect }, codexAdapter: null, cliInitReceived: true };
    const killLauncher = vi.fn(async () => true);

    await expect(killSession(new Map([["s1", session]]), "s1", { killLauncher })).resolves.toBe(true);

    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(killLauncher).toHaveBeenCalledWith("s1");
    expect(backendAttached(session)).toBe(false);
    expect(session.cliInitReceived).toBe(false);
  });

  // Detached first, the stopped adapter can no longer report how a running
  // turn ended (a host update may stop a session mid-turn), so the turn is
  // settled here; otherwise the session would look busy forever.
  it("settles a turn that was running when the Claude session stopped", async () => {
    const endInterruptedTurn = vi.fn();
    const running = { claudeSdkAdapter: { disconnect: async () => {} }, codexAdapter: null, isGenerating: true };
    const idle = { claudeSdkAdapter: { disconnect: async () => {} }, codexAdapter: null, isGenerating: false };
    const sessions = new Map<string, any>([
      ["running", running],
      ["idle", idle],
    ]);
    const deps = { killLauncher: async () => true, endInterruptedTurn };

    await killSession(sessions, "running", deps);
    await killSession(sessions, "idle", deps);

    expect(endInterruptedTurn).toHaveBeenCalledTimes(1);
    expect(endInterruptedTurn).toHaveBeenCalledWith(running);
  });

  // A planned restart of an idle session can race a message: the message arrives while the old
  // adapter disconnects, queues for the relaunch and opens its own turn. That turn was never
  // running in the stopped backend, so it must not end as interrupted (no turn_end, no interrupted
  // mark, no notice); the relaunch delivers the queued message once.
  it("leaves alone a turn that a message opened while the Claude session stopped", async () => {
    const endInterruptedTurn = vi.fn();
    const session: any = { codexAdapter: null, isGenerating: false, generationStartedAt: null };
    session.claudeSdkAdapter = {
      disconnect: async () => {
        session.isGenerating = true;
        session.generationStartedAt = 5_000;
      },
    };

    await killSession(new Map([["s1", session]]), "s1", { killLauncher: async () => true, endInterruptedTurn });

    expect(endInterruptedTurn).not.toHaveBeenCalled();
    expect(session.isGenerating).toBe(true);
  });

  // A turn that was running when a node update stopped the session still ends, even when another
  // message is queued behind it meanwhile.
  it("still settles the turn that was running when the stop began", async () => {
    const endInterruptedTurn = vi.fn();
    const session: any = { codexAdapter: null, isGenerating: true, generationStartedAt: 4_000 };
    session.claudeSdkAdapter = { disconnect: async () => {} };

    await killSession(new Map([["s1", session]]), "s1", { killLauncher: async () => true, endInterruptedTurn });

    expect(endInterruptedTurn).toHaveBeenCalledWith(session);
  });

  // Codex: a planned stop detaches the idle session's adapter first, as for Claude, so a message
  // arriving while the process stops queues for the relaunch instead of reaching the stopping
  // process (whose disconnect would then report the new turn as interrupted). Unplanned kills (the
  // idle manager) and sessions with work waiting keep the adapter's own disconnect handling.
  it("detaches an idle Codex adapter only for a planned stop", async () => {
    const codex = () => ({
      claudeSdkAdapter: null,
      codexAdapter: {},
      isGenerating: false,
      pendingPermissions: new Map(),
      pendingCodexInputs: [] as unknown[],
      pendingCodexTurns: [{ status: "completed" }],
    });
    const deps = { killLauncher: async () => true };
    const planned = codex();
    const unplanned = codex();
    const waiting = { ...codex(), pendingCodexInputs: ["queued"] };
    const sessions = new Map<string, any>([
      ["planned", planned],
      ["unplanned", unplanned],
      ["waiting", waiting],
    ]);

    await killSession(sessions, "planned", deps, { planned: true });
    await killSession(sessions, "unplanned", deps);
    await killSession(sessions, "waiting", deps, { planned: true });

    expect(planned.codexAdapter).toBeNull();
    expect(unplanned.codexAdapter).not.toBeNull();
    expect(waiting.codexAdapter).not.toBeNull();
  });
});
