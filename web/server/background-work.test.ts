import { afterEach, describe, expect, it, vi } from "vitest";
import { type BackgroundWorkSession, hasRunningBackgroundWork } from "./background-work.js";

// What counts as work that would be cut off if an idle session's process were stopped.

const info = { sessionId: "s1" };
const session = (parts: Partial<BackgroundWorkSession>): BackgroundWorkSession => ({ state: {}, ...parts });

describe("hasRunningBackgroundWork", () => {
  afterEach(() => vi.restoreAllMocks());

  it("sees a Claude session's reported tasks, also before a taken-over process reports again", async () => {
    const liveBackgroundTasks = [{ id: "t1", description: "Full test run", kind: "shell" as const }];
    expect(await hasRunningBackgroundWork({ ...info, liveBackgroundTasks }, undefined)).toBe(true);
    expect(await hasRunningBackgroundWork(info, session({}))).toBe(false);
  });

  it("asks Codex for its background terminals and counts its running sub-agents", async () => {
    const terminals = (running: boolean) => session({ codexAdapter: { hasBackgroundTerminals: async () => running } });
    expect(await hasRunningBackgroundWork(info, terminals(true))).toBe(true);
    expect(await hasRunningBackgroundWork(info, terminals(false))).toBe(false);

    const aggregate = { total: 1, statusCounts: {} as never, activeCount: 1, unresolvedCount: 0 };
    const withAgent = session({ state: { codex_native_subagents: { session: aggregate } } });
    expect(await hasRunningBackgroundWork(info, withAgent)).toBe(true);
  });

  it("treats a Codex that cannot say as having none, and logs it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failing = session({ codexAdapter: { hasBackgroundTerminals: () => Promise.reject(new Error("unknown")) } });
    expect(await hasRunningBackgroundWork(info, failing)).toBe(false);
    expect(warn).toHaveBeenCalledOnce();
  });
});
