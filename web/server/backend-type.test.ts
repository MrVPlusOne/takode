import { describe, expect, it } from "vitest";
import { normalizePersistedBackendType, parseBackendSelection, usesSdkAdapter } from "./backend-type.js";

describe("backend selection", () => {
  it("accepts the Claude family name and the concrete SDK type as Claude SDK", () => {
    // API, CLI and cron inputs say "claude"; both spellings launch the only Claude backend.
    expect(parseBackendSelection("claude")).toBe("claude-sdk");
    expect(parseBackendSelection("claude-sdk")).toBe("claude-sdk");
    expect(parseBackendSelection("codex")).toBe("codex");
  });

  it("rejects unknown backend inputs so callers can return an error", () => {
    expect(parseBackendSelection("openai")).toBeNull();
    expect(parseBackendSelection(undefined)).toBeNull();
  });

  it("loads sessions saved by the retired WebSocket backend as Claude SDK sessions", () => {
    // Older records say "claude" or omit the type (the old default); both resume
    // through the SDK with the same Claude session ID.
    expect(normalizePersistedBackendType("claude")).toBe("claude-sdk");
    expect(normalizePersistedBackendType(undefined)).toBe("claude-sdk");
    expect(normalizePersistedBackendType("claude-sdk")).toBe("claude-sdk");
    expect(normalizePersistedBackendType("codex")).toBe("codex");
  });
});

describe("Antigravity backend", () => {
  it("is selectable and keeps its type when its sessions are loaded again", () => {
    expect(parseBackendSelection("antigravity")).toBe("antigravity");
    // Unlike other unknown values, a saved Antigravity session must not resume as Claude.
    expect(normalizePersistedBackendType("antigravity")).toBe("antigravity");
  });

  it("fills the bridge's SDK adapter slot like Claude, unlike Codex", () => {
    expect(usesSdkAdapter("antigravity")).toBe(true);
    expect(usesSdkAdapter("claude-sdk")).toBe(true);
    expect(usesSdkAdapter("codex")).toBe(false);
  });
});
