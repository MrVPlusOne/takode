import { describe, expect, it } from "vitest";
import {
  agentHelpersAmong,
  codexExecLatestMessage,
  parseElapsed,
  recognizeAgent,
  type ScannedProcess,
} from "./agent-helper-processes.js";

const NOW = 1_000_000_000;

/** A synthetic process; `ago` is seconds since it started. */
function proc(pid: number, ppid: number, ago: number, argv: string[]): ScannedProcess {
  return { pid, ppid, elapsedSeconds: ago, argv };
}

describe("agentHelpersAmong", () => {
  it("finds the codex exec children a session's background command started, with each task and its running command", () => {
    // The live case behind this feature: a Claude worker (pid 100) ran one background
    // shell that started 14 `codex exec` reviewers. Takode's task list sees only the shell;
    // the process tree shows each reviewer, its prompt, and the command it runs now.
    const claudeWrapper =
      "source /home/u/.claude/shell-snapshots/snapshot-bash-1.sh 2>/dev/null || true && eval " +
      "'~/audits/launch.sh 1 2' < /dev/null && pwd -P >| /tmp/claude-cwd";
    const processes = [
      proc(100, 1, 900, ["/usr/bin/claude", "--output-format", "stream-json"]),
      proc(200, 100, 300, ["/bin/bash", "-c", claudeWrapper]),
      proc(201, 200, 300, ["/bin/bash", "/home/u/audits/launch.sh", "1", "2"]),
      proc(301, 201, 290, [
        "/opt/codex/bin/codex",
        "exec",
        "-m",
        "gpt-x",
        "-o",
        "/runs/ep1-final.md",
        "You are the reviewer for episode 1",
      ]),
      proc(302, 201, 288, ["/opt/codex/bin/codex", "exec", "-o", "/runs/ep2-final.md", "-"]),
      // Codex's own helper process is not a command it runs.
      proc(311, 301, 289, ["/opt/codex/bin/codex-code-mode-host", "--listen", "grpc+stdio://"]),
      proc(312, 301, 5, ["/bin/bash", "-lc", "curl -s https://example.org/paper"]),
      proc(313, 312, 5, ["curl", "-s", "https://example.org/paper"]),
      // Another session's process is not in this tree.
      proc(900, 1, 50, ["/opt/codex/bin/codex", "exec", "someone else's task"]),
    ];

    const helpers = agentHelpersAmong(100, processes, NOW);

    expect(helpers).toEqual([
      {
        pid: 301,
        program: "codex exec",
        task: "You are the reviewer for episode 1",
        startedAt: NOW - 290_000,
        doing: "curl -s https://example.org/paper",
      },
      // A prompt read from stdin leaves the output file as the only clue to what it does.
      { pid: 302, program: "codex exec", task: "writes ep2-final.md", startedAt: NOW - 288_000 },
    ]);
  });

  it("shows the command inside Claude's shell wrapper, and skips the session's own backend", () => {
    // A `claude -p` helper runs its commands in Claude's wrapper; the row shows the command itself.
    const wrapped =
      "source /snap.sh 2>/dev/null || true && eval 'npm test -- --run '\\''a b'\\''' < /dev/null && pwd -P >| /tmp/c";
    const processes = [
      proc(10, 1, 100, ["/usr/bin/claude", "-p", "--model", "opus"]),
      proc(11, 10, 60, [
        "node",
        "/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js",
        "-p",
        "Check the docs links",
      ]),
      proc(12, 11, 2, ["/bin/bash", "-c", wrapped]),
    ];
    expect(agentHelpersAmong(10, processes, NOW)).toEqual([
      {
        pid: 11,
        program: "claude -p",
        task: "Check the docs links",
        startedAt: NOW - 60_000,
        doing: "npm test -- --run 'a b'",
      },
    ]);
  });
});

describe("recognizeAgent", () => {
  it("knows the non-interactive agent CLIs and nothing else", () => {
    expect(recognizeAgent(["codex", "e", "Fix the build"])).toEqual({ program: "codex exec", task: "Fix the build" });
    expect(recognizeAgent(["codex", "review", "--base", "main", "Look at auth"])).toEqual({
      program: "codex review",
      task: "Look at auth",
    });
    expect(recognizeAgent(["gemini", "--prompt=Summarize the log", "-y"])?.program).toBe("gemini -p");
    // Session backends, servers and interactive CLIs are not helpers.
    expect(recognizeAgent(["codex", "app-server"])).toBeNull();
    expect(recognizeAgent(["/usr/bin/claude", "--output-format", "stream-json"])).toBeNull();
    expect(recognizeAgent(["bun", "/srv/takode/bin/takode-web-search-mcp.ts"])).toBeNull();
    expect(recognizeAgent(["python3", "codex.py", "exec"])).toBeNull();
  });

  it("reads the prompt from arguments ps joined with spaces, where arguments cannot be told apart", () => {
    // macOS `ps` gives one string; the prompt is then the words after the last option and its value.
    const argv = "codex exec -m gpt-x -C /repo Review the parser please".split(" ");
    expect(recognizeAgent(argv)?.task).toBe("Review the parser please");
  });
});

describe("parseElapsed", () => {
  it("reads ps elapsed times of every length", () => {
    expect(parseElapsed("05:07")).toBe(307);
    expect(parseElapsed("02:05:07")).toBe(7507);
    expect(parseElapsed("3-02:05:07")).toBe(3 * 86_400 + 7507);
  });
});

describe("codexExecLatestMessage", () => {
  it("takes the first line of the newest agent message in plain output", () => {
    const tail = [
      "codex",
      "I'll read the brief first.",
      "exec",
      "/bin/bash -lc 'cat brief.md' in /repo",
      " succeeded in 3ms:",
      "# Brief",
      "codex",
      "",
      "Both sketches run; I'm fixing the narrow language button.",
      "Then I'll retest.",
      "exec",
      "/bin/bash -lc 'node test.mjs' in /repo",
    ].join("\n");
    expect(codexExecLatestMessage(tail)).toBe("Both sketches run; I'm fixing the narrow language button.");
  });

  it("reads --json output, skipping a line the tail cut", () => {
    const tail = [
      'em":{"type":"agent_message","text":"cut off"}}',
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Checking episode 4\nmore" } }),
      JSON.stringify({ type: "item.started", item: { type: "command_execution", command: "ls" } }),
    ].join("\n");
    expect(codexExecLatestMessage(tail)).toBe("Checking episode 4");
    expect(codexExecLatestMessage("no messages yet\n")).toBeNull();
  });
});
