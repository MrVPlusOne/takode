import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runGate, stopActiveGateCommands } from "./landing-gate.js";

/**
 * Stopping a gate, in a file of its own because it is final for the process. A
 * killed command used to count as a failed step, so the gate went on to compare
 * it with the baseline and could leave that checkout behind after the cleanup.
 */
describe("stopping a landing gate", () => {
  it("neither compares the killed command with the baseline nor runs another one", async () => {
    const dir = await mkdtemp(join(tmpdir(), "takode-gate-stop-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const baselineDir = vi.fn(async () => dir);
    const settled = vi.fn();
    const log: string[] = [];
    const steps = [
      { name: "slow", kind: "command" as const, run: ["sh", "-c", "touch started; exec sleep 60"] },
      { name: "next", kind: "command" as const, run: ["sh", "-c", "touch next"] },
    ];
    void runGate({ dir, config: { steps }, log: (line) => log.push(line), baselineDir }).then(settled, settled);
    await vi.waitFor(() => stat(join(dir, "started")), { timeout: 5_000 });

    stopActiveGateCommands();
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(baselineDir).not.toHaveBeenCalled();
    expect(settled).not.toHaveBeenCalled();
    expect(log.join("\n")).not.toContain("touch next");
  });
});
