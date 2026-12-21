import { describe, expect, it } from "vitest";
import { COMMAND_STOPPED_MESSAGE_SOURCE, COMMAND_STOPPED_MESSAGE_TAG } from "../../shared/command-stopped.js";
import type { ExecJob } from "../../shared/host-exec.js";
import type { SessionTimer } from "../timer-types.js";
import { reportCallerGoneStops } from "./exec-caller-gone.js";

const NOW = 1_000_000;

function job(id: string, sessionId: string, host: string, startedAt: number, command = `build ${id}`) {
  return {
    id,
    hostId: host,
    host,
    command,
    cwd: null,
    sessionId,
    sessionNum: 1,
    questId: null,
    status: "running",
    startedAt,
    endedAt: null,
    exitCode: null,
    signal: null,
    error: null,
    outputBytes: 0,
  } satisfies ExecJob;
}

function timer(id: string, createdAt: number, host?: string, check = "grep -q DONE log"): SessionTimer {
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
    ...(host ? { check: { command: check, host, wakeEvery: 10, checksSinceWake: 0 } } : {}),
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

const BUILD = "bash /data/pkg/build.sh v6 > /data/pkg/logs-build-v6.txt 2>&1";
const RERUN = "cd /data/sources && bash run.sh > run.log 2>&1; tail -20 run.log";

describe("reportCallerGoneStops", () => {
  // The restart incident (#4048, Dec 21): two commands lost their waiting shells,
  // and the session set check timers grepping each command's log: one names the
  // log the command writes, the other a file in the folder it runs in. Both
  // commands go in one message, and both timers are cancelled without the usual
  // per-timer cancel message (the notice names them).
  it("tells the session once and cancels the check timers that name the stopped commands", async () => {
    const stopped = [
      job("x-1", "s1", "build-host", NOW - 600_000, BUILD),
      job("x-2", "s1", "build-host", NOW - 300_000, RERUN),
    ];
    const { deps, injected, cancelled } = harness([
      timer("t1", NOW - 240_000, "build-host", "grep -q '^DONE_OK' /data/pkg/logs-build-v6.txt"),
      timer("t2", NOW - 240_000, "build-host", "grep -q '^RUN_DONE' /data/sources/run.log"),
      timer("t3", NOW - 240_000, "build-host", "takode exec status x-1 | grep -q exited"),
    ]);

    await reportCallerGoneStops(stopped, deps);

    expect(cancelled).toEqual([
      { timerId: "t1", notify: false },
      { timerId: "t2", notify: false },
      { timerId: "t3", notify: false },
    ]);
    expect(injected).toHaveLength(1);
    expect(injected[0]!.source).toBe(COMMAND_STOPPED_MESSAGE_SOURCE);
    expect(injected[0]!.text.startsWith(`${COMMAND_STOPPED_MESSAGE_TAG} 2 of your commands were stopped`)).toBe(true);
    expect(injected[0]!.text).toContain("- x-1 on build-host, after 10m");
    expect(injected[0]!.text).toContain("Cancelled your timers whose check named one of them");
    expect(injected[0]!.text).not.toContain("Kept");
  });

  // A timer on that machine, made while the command ran, whose check names
  // neither its id nor its paths may be watching something else: it is named for
  // the session to judge, not cancelled. Timers on another machine, made before
  // the command started, or without a check are not mentioned at all.
  it("keeps and names a timer whose check does not name the stopped command", async () => {
    const { deps, injected, cancelled } = harness([
      timer("t1", NOW - 60_000, "build-host", "test -f /other/done"),
      timer("t2", NOW - 60_000, "laptop", "grep -q DONE /data/pkg/logs-build-v6.txt"),
      timer("t3", NOW - 900_000, "build-host", "grep -q DONE /data/pkg/logs-build-v6.txt"),
      timer("t4", NOW - 60_000),
    ]);

    await reportCallerGoneStops([job("x-1", "s1", "build-host", NOW - 600_000, BUILD)], deps);

    expect(cancelled).toEqual([]);
    expect(injected[0]!.text).toMatch(/^\[Command stopped\] x-1 on build-host was stopped: nothing was waiting/);
    expect(injected[0]!.text).toContain('Kept t1 "timer t1", made on its machine while it ran');
    expect(injected[0]!.text).not.toContain("t2");
    expect(injected[0]!.text).not.toContain("t3");
  });

  // The pattern from #4048 msg 44420: the exec call only launched a finder with
  // `nohup setsid ... &`, and the timer watches the finder, which survives the
  // exec call being stopped. Cancelling it would leave nothing watching, and
  // "rerun" would start a duplicate, so the timer stays and the notice warns.
  it("keeps timers watching a command that started background processes", async () => {
    const launch =
      "cd /data/repair && nohup setsid bash host/finder.sh /data/repair/candidates.jsonl > logs-finder.txt 2>&1 < /dev/null & sleep 20; tail -3 logs-finder.txt";
    const { deps, injected, cancelled } = harness([
      timer("t1", NOW - 60_000, "build-host", "test $(wc -l < /data/repair/findings.jsonl) -ge 199"),
    ]);

    await reportCallerGoneStops([job("x-1", "s1", "build-host", NOW - 600_000, launch)], deps);

    expect(cancelled).toEqual([]);
    expect(injected[0]!.text).toContain("x-1 started processes in the background");
    expect(injected[0]!.text).toContain('Kept t1 "timer t1"');
  });

  // The job id counts as a whole word: x-1 is not named by a check about x-12.
  it("matches the job id as a whole word", async () => {
    const { deps, cancelled } = harness([
      timer("t1", NOW - 60_000, "build-host", "takode exec status x-12 | grep -q exited"),
    ]);
    await reportCallerGoneStops([job("x-1", "s1", "build-host", NOW - 600_000)], deps);
    expect(cancelled).toEqual([]);
  });

  // Shapes from #4048's real commands where a shared path is not the command's
  // own file: a build in the same project folder as a detached finder whose
  // results a timer watches (C), a profile both the command and a Slurm check
  // source, plus an env-var path (D), and a `cd` into the home folder (E). Only
  // whole paths the command itself uses count, so these timers stay.
  it("does not take a shared folder, a sourced file or a variable's path for the command's own file", async () => {
    const finderCheck = "test $(wc -l < /data/repair/shortcuts/v5/findings.jsonl) -ge 199 || ! pgrep -f finder.sh";
    const cases: Array<[string, string]> = [
      ["cd /data/repair && bash host/build.sh abc package > logs-build-v7.txt 2>&1", finderCheck],
      [
        "source /shared/configs/.bash_env >/dev/null 2>&1; export AZURE_CONFIG_DIR=/home/me/.azure; python3 /home/me/scratch/fetch.py",
        "source /shared/configs/.bash_env >/dev/null 2>&1; . /home/me/.azure/env; squeue -j 28109 -h | grep -q . || exit 0",
      ],
      ["cd /home/me && bash scratch/build.sh", "test -f /home/me/synth/out/done.flag"],
    ];
    for (const [command, check] of cases) {
      const { deps, cancelled } = harness([timer("t1", NOW - 60_000, "build-host", check)]);
      await reportCallerGoneStops([job("x-1", "s1", "build-host", NOW - 600_000, command)], deps);
      expect(cancelled).toEqual([]);
    }
  });

  // A timer whose check names a command of the session that still runs may be
  // watching that one, so it stays even when it also names the stopped one.
  it("keeps a timer whose check also names a command that still runs", async () => {
    const stopped = job("x-1", "s1", "Build-Host", NOW - 600_000, BUILD);
    const { deps, cancelled } = harness(
      [timer("t1", NOW - 60_000, "build-host", "grep -q DONE /data/pkg/logs-build-v6.txt")],
      [stopped, job("x-3", "s1", "build-host", NOW - 120_000, "tail -f /data/pkg/logs-build-v6.txt")],
    );

    await reportCallerGoneStops([stopped], deps);

    expect(cancelled).toEqual([]);
  });

  // Commands of different sessions stopped in the same sweep reach each session separately.
  it("sends each session its own message", async () => {
    const { deps, injected } = harness([]);

    await reportCallerGoneStops([job("x-1", "s1", "a", NOW - 1), job("x-2", "s2", "b", NOW - 1)], deps);

    expect(injected.map((entry) => entry.sessionId)).toEqual(["s1", "s2"]);
  });
});
