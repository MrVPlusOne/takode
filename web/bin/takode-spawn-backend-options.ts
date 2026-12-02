import { CLAUDE_REASONING_EFFORTS, CODEX_REASONING_EFFORTS } from "../shared/session-defaults.ts";
import { err, resolveBooleanToggleFlag } from "./takode-core.js";

/**
 * The `takode spawn` options whose meaning depends on the new session's backend,
 * each undefined when its flag was not given.
 */
export interface SpawnBackendOptions {
  askOverride?: boolean;
  /** A Codex permission profile such as `codex-full-access`. */
  codexPermissionModeOverride?: string;
  internetOverride?: boolean;
  reasoningEffort?: string;
  /** A Codex service tier id, or null for Standard. */
  serviceTierOverride?: string | null;
  maxContextOverride?: number;
}

/**
 * Parse the backend-dependent spawn flags and refuse the ones `backend` cannot
 * use. Antigravity takes Claude's effort names and permission modes, and has no
 * context override because it compacts on its own.
 */
export function parseSpawnBackendOptions(
  flags: Record<string, string | boolean>,
  backend: string,
): SpawnBackendOptions {
  const options: SpawnBackendOptions = {
    askOverride: resolveBooleanToggleFlag(flags, "ask", "no-ask"),
    codexPermissionModeOverride: normalizeCodexSpawnPermissionMode(flags["permission-mode"]),
    internetOverride: resolveBooleanToggleFlag(flags, "internet", "no-internet"),
    reasoningEffort: resolveReasoningEffort(flags),
    serviceTierOverride: resolveServiceTier(flags),
    maxContextOverride: resolveMaxContext(flags),
  };
  const { reasoningEffort, maxContextOverride } = options;
  if (backend === "codex") {
    if (reasoningEffort !== undefined && !VALID_CODEX_REASONING_EFFORTS.has(reasoningEffort)) {
      err(`Invalid --reasoning-effort for Codex: ${reasoningEffort}.`);
    }
    if (options.codexPermissionModeOverride !== undefined && options.askOverride !== undefined) {
      err("Cannot combine --permission-mode with --ask or --no-ask for Codex sessions.");
    }
    return options;
  }

  if (options.internetOverride !== undefined) {
    err("--internet and --no-internet are only supported for Codex sessions.");
  }
  if (reasoningEffort !== undefined && !VALID_CLAUDE_REASONING_EFFORTS.has(reasoningEffort)) {
    err(`Invalid --reasoning-effort for ${backend === "antigravity" ? "Antigravity" : "Claude"}: ${reasoningEffort}.`);
  }
  if (options.serviceTierOverride !== undefined) {
    err("--service-tier and --speed are only supported for Codex sessions.");
  }
  if (backend === "antigravity" && maxContextOverride !== undefined) {
    err("--max-context is not supported for Antigravity sessions; Antigravity compacts on its own.");
  }
  if (maxContextOverride !== undefined && maxContextOverride !== 1_000_000) {
    err("--max-context for Claude currently supports only 1000000.");
  }
  if (options.codexPermissionModeOverride !== undefined) {
    err("--permission-mode is only supported for Codex sessions.");
  }
  return options;
}

export function isCodexProfilePermissionMode(mode: string | null | undefined): boolean {
  return (
    mode === "codex-default" || mode === "codex-auto-review" || mode === "codex-full-access" || mode === "codex-custom"
  );
}

const VALID_CODEX_REASONING_EFFORTS = new Set<string>(CODEX_REASONING_EFFORTS);
const VALID_CLAUDE_REASONING_EFFORTS = new Set<string>(CLAUDE_REASONING_EFFORTS);
const CODEX_PERMISSION_MODE_ALIASES = new Map<string, string>([
  ["default", "codex-default"],
  ["codex-default", "codex-default"],
  ["auto-review", "codex-auto-review"],
  ["autoreview", "codex-auto-review"],
  ["codex-auto-review", "codex-auto-review"],
  ["full-access", "codex-full-access"],
  ["fullaccess", "codex-full-access"],
  ["codex-full-access", "codex-full-access"],
  ["custom", "codex-custom"],
  ["codex-custom", "codex-custom"],
]);

function normalizeCodexSpawnPermissionMode(raw: unknown): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") err("--permission-mode requires a value: default, auto-review, full-access, or custom.");
  const normalized = raw.trim().toLowerCase().replace(/_/g, "-");
  const mode = CODEX_PERMISSION_MODE_ALIASES.get(normalized);
  if (!mode) {
    err(`Invalid --permission-mode: ${raw}. Expected default, auto-review, full-access, or custom.`);
  }
  return mode;
}

function resolveReasoningEffort(flags: Record<string, string | boolean>): string | undefined {
  const primary = flags["reasoning-effort"];
  const alias = flags.reasoning;
  if (primary !== undefined && alias !== undefined) {
    err("Cannot combine --reasoning-effort and --reasoning.");
  }
  const raw = primary ?? alias;
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") err("--reasoning-effort requires a value.");
  const normalized = raw.trim().toLowerCase();
  if (!VALID_CODEX_REASONING_EFFORTS.has(normalized) && !VALID_CLAUDE_REASONING_EFFORTS.has(normalized)) {
    err(`Invalid --reasoning-effort: ${raw}.`);
  }
  return normalized;
}

function resolveServiceTier(flags: Record<string, string | boolean>): string | null | undefined {
  const primary = flags["service-tier"];
  const alias = flags.speed;
  if (primary !== undefined && alias !== undefined) err("Cannot combine --service-tier and --speed.");
  const raw = primary ?? alias;
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") err("--service-tier requires a value.");
  const normalized = raw.trim();
  if (!normalized) err("--service-tier requires a non-empty value.");
  return normalized.toLowerCase() === "standard" ? null : normalized;
}

function resolveMaxContext(flags: Record<string, string | boolean>): number | undefined {
  const raw = flags["max-context"];
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") err("--max-context requires a positive integer token count.");
  const parsed = Number(raw.trim());
  if (!Number.isSafeInteger(parsed) || parsed < 1) err("--max-context requires a positive integer token count.");
  return parsed;
}
