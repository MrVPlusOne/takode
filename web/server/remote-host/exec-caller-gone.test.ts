import { describe, expect, it } from "vitest";
import { COMMAND_STOPPED_MESSAGE_SOURCE, COMMAND_STOPPED_MESSAGE_TAG } from "../../shared/command-stopped.js";
import type { ExecJob } from "../../shared/host-exec.js";
import type { SessionTimer } from "../timer-types.js";
import { reportCallerGoneStops } from "./exec-caller-gone.js";

const NOW = 1_000_000;

function job(id: string, sessionId: string, host: string, startedAt: number, status: ExecJob["status"] = "running") {
  return {
    id,
    hostId: host,
    host,
    command: `build ${id}`,
    cwd: null,
    sessionId,
    sessionNum: 1,
    questId: null,
    status,
    startedAt,
    endedAt: null,
    exitCode: null,
    signal: null,
    error: null,
    outputBytes: 0,
  } satisfies ExecJob;
}

function timer(id: string, createdAt: number, host?: string): SessionTimer {
  return {
    id,
    sessionId: "s1",
    title: `timer ${id}`,
    description: "",
    type: "recurring",
    originalSpec: "every 5m",
    nextFireAt: createdAt + 300_000,
    intervalMs: 300_000,
    createdAt,
    fireCount: 0,
    ...(host ? { check: { command: "grep -q DONE log", host, wakeEvery: 10, checksSinceWake: 0 } } : {}),
  };
}

function harness(timers: SessionTimer[], live: ExecJob[] = []) {
  const injected: Array<{ sessionId: string; text: string; source: unknown }> = [];
  const cancelled: Array<{ timerId: string; notify?: boolean }> = [];
  const deps = {
    timers: {
      listTimers: () => timers,
      cancelTimer: async (_sessionId: string, timerId: string, options?: { notify?: boolean }) => {
        cancelled.push({ timerId, notify: options?.notify });
        return true;
      },
    },
    liveCommands: (sessionId: string) => live.filter((command) => command.sessionId === sessionId),
    inject: (sessionId: string, text: string, source: unknown) => injected.push({ sessionId, text, source }),
    now: () => NOW,
  };
  return { deps, injected, cancelled };
}

describe("reportCallerGoneStops", () => {
  // The restart incident: two commands of one session lost their waiting shells,
  // and the session set check timers on that machine to wait for them. Both
  // commands go in one message, and both timers, made while the commands ran,
  // are cancelled without the usual per-timer cancel message (the notice names them).
  it("tells the session once and cancels its check timers set on that machine while the commands ran", async () => {
    const stopped = [job("x-1", "s1", "build-host", NOW - 600_000), job("x-2", "s1", "build-host", NOW - 300_000)];
    const { deps, injected, cancelled } = harness([
      timer("t1", NOW - 240_000, "build-host"),
      timer("t2", NOW - 240_000, "build-host"),
    ]);

    await reportCallerGoneStops(stopped, deps);

    expect(cancelled).toEqual([
      { timerId: "t1", notify: false },
      { timerId: "t2", notify: false },
    ]);
    expect(injected).toHaveLength(1);
    expect(injected[0]!.source).toBe(COMMAND_STOPPED_MESSAGE_SOURCE);
    expect(injected[0]!.text.startsWith(`${COMMAND_STOPPED_MESSAGE_TAG} 2 of your commands were stopped`)).toBe(true);
    expect(injected[0]!.text).toContain("- x-1 on build-host, after 10m");
    expect(injected[0]!.text).toContain("Cancelled your timers that checked their machines since they started");
    expect(injected[0]!.text).toContain('t1 "timer t1", t2 "timer t2"');
  });

  // Timers that cannot be watching the stopped command stay: one checking
  // another machine, one made before the command started, and a plain timer
  // without a check.
  it("leaves timers on other machines, older timers and plain timers alone", async () => {
    const { deps, injected, cancelled } = harness([
      timer("t1", NOW - 60_000, "laptop"),
      timer("t2", NOW - 900_000, "build-host"),
      timer("t3", NOW - 60_000),
    ]);

    await reportCallerGoneStops([job("x-1", "s1", "build-host", NOW - 600_000)], deps);

    expect(cancelled).toEqual([]);
    expect(injected[0]!.text).toMatch(/^\[Command stopped\] x-1 on build-host was stopped: nothing was waiting/);
    expect(injected[0]!.text).not.toContain("Cancelled");
    expect(injected[0]!.text).not.toContain("Kept");
  });

  // Another command of the session still runs on the machine, so a timer there
  // may be watching it: it stays, and the message asks the session to judge.
  it("keeps timers on a machine where another of the session's commands still runs", async () => {
    const stopped = job("x-1", "s1", "Build-Host", NOW - 600_000);
    const { deps, injected, cancelled } = harness(
      [timer("t1", NOW - 60_000, "build-host")],
      [stopped, job("x-3", "s1", "build-host", NOW - 120_000), job("x-4", "s2", "other", NOW - 1)],
    );

    await reportCallerGoneStops([stopped], deps);

    expect(cancelled).toEqual([]);
    expect(injected[0]!.text).toContain('Kept t1 "timer t1": another of your commands still runs on that machine');
  });

  // Commands of different sessions stopped in the same sweep reach each session separately.
  it("sends each session its own message", async () => {
    const { deps, injected } = harness([]);

    await reportCallerGoneStops([job("x-1", "s1", "a", NOW - 1), job("x-2", "s2", "b", NOW - 1)], deps);

    expect(injected.map((entry) => entry.sessionId)).toEqual(["s1", "s2"]);
  });
});
