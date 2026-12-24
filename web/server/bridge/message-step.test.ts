import { describe, expect, it } from "vitest";
import { messageStepOfTool } from "./message-step.js";

const run = (command: string) => messageStepOfTool("Bash", { command });

describe("messageStepOfTool", () => {
  it("names what a Takode command is for", () => {
    expect(run('# thread:q-7\nquest create "Phone panel" --tags ui')).toBe("new-quest");
    expect(run("takode spawn --backend claude --message-file /tmp/d.md 2>&1 | tail -4")).toBe("worker");
    expect(run("takode board set q-7 --worker 12")).toBe("worker");
    expect(run("takode board show")).toBe("check-workers");
    expect(run('takode send 12 "go on"')).toBe("tell-worker");
    expect(run("takode notify needs-input 'Which one?' --question 'Which?'")).toBe("question");
    expect(run("quest feedback add q-7 --text done")).toBe("quest");
    expect(run("memory grep phone; memory read a.md")).toBe("memory");
  });

  it("takes the most telling part when one command does several things", () => {
    // Leaders look things up, file and dispatch in one call; what changes is what the user wants to know.
    expect(run("takode list | head; quest show q-7\nquest create x --desc-file - && takode peek 12")).toBe("new-quest");
    expect(run('for n in 1 2; do takode send $n "read this"; done')).toBe("tell-worker");
  });

  it("does not take a command quoted in a message or a file for one that runs", () => {
    // The dispatch text of a worker often names the commands the worker should run.
    expect(run("cat > /tmp/note.md <<'EOF'\nFirst run\nquest create later\nEOF\ntakode peek 12")).toBe("check-workers");
  });

  it("tells looking through files from running something, for any other command", () => {
    expect(run("cd /repo && git log --oneline -5")).toBe("files");
    expect(run("bun run build")).toBe("command");
    // Bookkeeping the user has no use for hearing about.
    expect(run("takode notify resolve 3")).toBe("command");
  });

  it("names what a worker spends its turns on", () => {
    expect(run("bun --no-install run test src/a.test.ts")).toBe("tests");
    expect(run("cd web && bunx vitest run src")).toBe("tests");
    expect(run("python3 -m unittest -q")).toBe("tests");
    expect(run("takode land test web/src/a.test.ts")).toBe("tests");
    expect(run("takode land submit q-7")).toBe("hand-in");
    expect(run("agent-browser open http://127.0.0.1:5181")).toBe("browser");
    expect(run("git add -A && git -c core.editor=true commit -m 'fix: x'")).toBe("commit");
    // Names that only look like tests or a commit.
    expect(run("cat src/a.test.ts")).toBe("files");
    expect(run("git log --grep commit")).toBe("files");
  });

  it("names other tools", () => {
    expect(messageStepOfTool("Read", { file_path: "/home/me/.companion/images/s/1.webp" })).toBe("picture");
    expect(messageStepOfTool("Read", { file_path: "/repo/a.ts" })).toBe("files");
    expect(messageStepOfTool("mcp__slack__slack_read_thread", {})).toBe("slack");
    expect(messageStepOfTool("mcp__takode-web__web_search", { query: "x" })).toBe("web");
    expect(messageStepOfTool("ToolSearch", { query: "x" })).toBeNull();
  });
});
