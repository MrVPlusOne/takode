/**
 * Concrete runtime backend of a session. Claude always runs through the Agent
 * SDK; the legacy native `--sdk-url` WebSocket backend was retired (see
 * docs/claude-backend.md). Antigravity runs through its Agent Client Protocol
 * server (`agy acp`), see `antigravity-adapter.ts`.
 */
export type BackendType = "codex" | "claude-sdk" | "antigravity";

/** True for backends using Claude Code. */
export function isClaudeFamily(backend: BackendType): boolean {
  return backend === "claude-sdk";
}

/**
 * True for backends whose adapter speaks Claude's message protocol (assistant,
 * user and result messages, `canUseTool`-style permission requests) and fills
 * the bridge's SDK adapter slot: Claude itself, and Antigravity, whose adapter
 * translates its Agent Client Protocol into those messages.
 */
export function usesSdkAdapter(backend: string | undefined): boolean {
  return backend === "claude-sdk" || backend === "antigravity";
}

/**
 * Parse a backend selection from an API, CLI or settings input. The Claude
 * family name `"claude"` and the concrete `"claude-sdk"` both select the SDK
 * backend; unknown values return null so callers can reject them.
 */
export function parseBackendSelection(raw: unknown): BackendType | null {
  if (raw === "codex") return "codex";
  if (raw === "antigravity") return "antigravity";
  if (raw === "claude" || raw === "claude-sdk") return "claude-sdk";
  return null;
}

/**
 * Normalize a persisted backend type. Records written before the WebSocket
 * retirement may say `"claude"` or omit the field (the old default); both now
 * resume through the SDK using the same Claude session ID.
 */
export function normalizePersistedBackendType(raw: unknown): BackendType {
  if (raw === "codex" || raw === "antigravity") return raw;
  return "claude-sdk";
}
