// Saved Claude session defaults (Settings > Session defaults) must not reach
// Antigravity sessions: a Claude model alias or effort default would be wrong there.
import { describe, expect, it } from "vitest";
import { DEFAULT_SESSION_DEFAULTS } from "../shared/session-defaults.js";
import { applySessionDefaultsToCreateBody } from "./session-defaults-application.js";
import type { CompanionSettings } from "./settings-manager.js";

const settings = {
  sessionDefaults: {
    ...DEFAULT_SESSION_DEFAULTS,
    claude: { ...DEFAULT_SESSION_DEFAULTS.claude, model: "opus", reasoningEffort: "high" },
  },
} as unknown as CompanionSettings;

describe("applySessionDefaultsToCreateBody", () => {
  it("gives Claude sessions the saved Claude defaults", () => {
    expect(applySessionDefaultsToCreateBody({}, "claude-sdk", settings)).toMatchObject({
      model: "opus",
      claudeReasoningEffort: "high",
    });
  });

  it("leaves Antigravity sessions to their own model and effort", () => {
    expect(applySessionDefaultsToCreateBody({ claudeReasoningEffort: "low" }, "antigravity", settings)).toEqual({
      claudeReasoningEffort: "low",
    });
  });
});
