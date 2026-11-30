import type { BackendType } from "../server/session-types.js";

export type BackendFamily = "claude" | "codex";

/** A concrete session backend, or the family name chosen when creating a session. */
export type BackendSelection = BackendType | BackendFamily;

export const DEFAULT_MODEL_BY_BACKEND_FAMILY: Record<BackendFamily, string> = {
  claude: "",
  codex: "gpt-5.6-sol",
};

/** Model of a new Antigravity session when none is chosen: Copilot's Gemini 4 Neon. */
export const DEFAULT_ANTIGRAVITY_MODEL = "gemini-4-neon";

export function getBackendFamily(backend: BackendSelection): BackendFamily {
  return backend === "codex" ? "codex" : "claude";
}

export function getDefaultModelForBackendFamily(family: BackendFamily): string {
  return DEFAULT_MODEL_BY_BACKEND_FAMILY[family];
}

export function getDefaultModelForBackend(backend: BackendSelection): string {
  if (backend === "antigravity") return DEFAULT_ANTIGRAVITY_MODEL;
  return getDefaultModelForBackendFamily(getBackendFamily(backend));
}
