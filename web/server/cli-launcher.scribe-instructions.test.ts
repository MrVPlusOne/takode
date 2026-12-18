import { describe, expect, it } from "vitest";
import { CliLauncher } from "./cli-launcher.js";
import { buildScribeInstructions, scribeBrief } from "./scribe-brief.js";

/**
 * A Scribe gets its brief as injected instructions on every launch and relaunch, naming its leader,
 * so the brief holds across compaction and a changed brief reaches existing Scribes on relaunch.
 * Called on the prototype with a small stand-in, avoiding process and filesystem fixtures.
 */
describe("Scribe instructions", () => {
  const launcher = {
    sessions: new Map([["leader", { sessionNum: 2957, name: "fallback", memorySessionSpaceSlug: "Acme" }]]),
    scribeLeaderName: () => "Daily Leader",
    getMemorySessionSpaceSlug: () => "Default",
    getOrchestratorGuardrails: () => "leader prompt",
    getScribeInstructions: CliLauncher.prototype.getScribeInstructions,
  };

  it("names the leader and carries the brief, on launch and on relaunch", () => {
    const instructions = CliLauncher.prototype.getScribeInstructions.call(launcher as never, "leader");
    expect(instructions).toContain('leader #2957 "Daily Leader"');
    expect(instructions).toContain("Acme session space");
    expect(instructions).toContain(scribeBrief(false));
    const relaunch = (
      CliLauncher.prototype as unknown as {
        relaunchExtraInstructions: (info: object, backend: string) => string | undefined;
      }
    ).relaunchExtraInstructions;
    expect(relaunch.call(launcher, { scribeFor: "leader" }, "claude-sdk")).toBe(instructions);
    expect(relaunch.call(launcher, { isOrchestrator: true }, "claude-sdk")).toBe("leader prompt");
  });

  // The assistant order setting decides whether a Scribe hears of labelling at all: off, its brief
  // is today's, so its behaviour doesn't change.
  it("adds labelling to the brief only with the assistant order on", () => {
    const identity = { leaderNum: 1, leaderName: "L", space: "S" };
    const sorting = "## Sorting what waits on the user";
    expect(buildScribeInstructions(identity)).not.toContain(sorting);
    expect(buildScribeInstructions(identity)).not.toContain("takode scribe triage");
    expect(buildScribeInstructions({ ...identity, assistantOrder: true })).toContain(sorting);
  });
});
