// Each backend takes its own saved session defaults (Settings > Session defaults):
// a Claude model alias or effort default would be wrong for an Antigravity session.
import { describe, expect, it } from "vitest";
import { DEFAULT_SESSION_DEFAULTS } from "../shared/session-defaults.js";
import { applySessionDefaultsToCreateBody } from "./session-defaults-application.js";
import type { CompanionSettings } from "./settings-manager.js";

const settings = {
  sessionDefaults: {
    ...DEFAULT_SESSION_DEFAULTS,
    claude: { ...DEFAULT_SESSION_DEFAULTS.claude, model: "opus", reasoningEffort: "high" },
    antigravity: { model: "gemini-4-hydrogen", permissionMode: "acceptEdits", reasoningEffort: "medium" },
  },
} as unknown as CompanionSettings;

describe("applySessionDefaultsToCreateBody", () => {
  it("gives Claude sessions the saved Claude defaults", () => {
    expect(applySessionDefaultsToCreateBody({}, "claude-sdk", settings)).toMatchObject({
      model: "opus",
      claudeReasoningEffort: "high",
    });
  });

  it("gives Antigravity sessions the saved Antigravity defaults, not Claude's", () => {
    expect(applySessionDefaultsToCreateBody({}, "antigravity", settings)).toEqual({
      model: "gemini-4-hydrogen",
      permissionMode: "acceptEdits",
      claudeReasoningEffort: "medium",
    });
  });

  it("keeps what an Antigravity session was created with over its saved defaults", () => {
    const body = { model: "gemini-4-neon", permissionMode: "bypassPermissions", claudeReasoningEffort: "low" };
    expect(applySessionDefaultsToCreateBody(body, "antigravity", settings)).toEqual(body);
  });
});
