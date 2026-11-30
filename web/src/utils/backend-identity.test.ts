// Session rows, hover cards and Session Info name a session's backend; Antigravity
// sessions must not show up as Claude, which every non-Codex session used to be.
import { describe, expect, it } from "vitest";
import { backendLabel, backendLogo } from "./backend-identity.js";

describe("backend identity", () => {
  it("names and badges each backend", () => {
    expect(backendLabel("antigravity")).toBe("Antigravity");
    expect(backendLogo("antigravity")).toBe("/backend-logos/antigravity.svg");
    expect(backendLabel("codex")).toBe("Codex");
    expect(backendLabel("claude-sdk")).toBe("Claude");
    // Older records without a type are Claude sessions.
    expect(backendLabel(undefined)).toBe("Claude");
  });
});
