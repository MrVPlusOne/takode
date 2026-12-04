/**
 * Starting Antigravity sessions: `agy acp` on GitHub Copilot through Takode's
 * gateway (see `antigravity-copilot-gateway.ts`), on this machine or a host's node.
 */
import { spawn } from "node:child_process";
import { AntigravityAdapter, type AcpMcpServer, type AcpProcess } from "./antigravity-adapter.js";
import { COPILOT_API_BASE, listAntigravityModels } from "./antigravity-copilot-gateway.js";
import { inheritedLaunchEnv, withNonInteractiveGitEditorEnv } from "./cli-launcher-env.js";
import { getEnrichedPath } from "./path-resolver.js";
import type { RecorderManager } from "./recorder.js";
import type { RemoteSpawnOptions } from "./remote-host/host-link-manager.js";
import { COMPANION_AUTH_TOKEN_HEADER, COMPANION_SESSION_ID_HEADER } from "./routes/auth.js";

/** The Antigravity CLI, found on each machine's PATH (its installer puts it in `~/.local/bin`). */
export const ANTIGRAVITY_PROGRAM = "agy";
/** Where Takode serves the Copilot gateway; Antigravity appends `/v1/chat/completions`. */
export const ANTIGRAVITY_GATEWAY_PATH = "/api/antigravity/gateway";

/**
 * Runs `agy acp` with the gateway's address on the port the session's agent
 * CLIs reach Takode at. A node sets its own API proxy port as `COMPANION_PORT`
 * when it starts the process, so the address is completed there by the shell.
 */
const LAUNCH_SCRIPT = `AGY_LLM_GATEWAY_URL="http://127.0.0.1:$COMPANION_PORT${ANTIGRAVITY_GATEWAY_PATH}" exec "$0" acp`;

/**
 * Takode's web search for Antigravity sessions: Antigravity's own `search_web`
 * needs Google's backend and fails on Copilot, so its agents search through the
 * same Copilot web search MCP server Claude sessions on Copilot get
 * (`bin/takode-web-search-mcp.ts`), signed in with the machine's `gh` login.
 */
const WEB_SEARCH_MCP: AcpMcpServer = {
  name: "takode-web",
  command: "takode-web-search-mcp",
  args: [],
  env: [
    { name: "TAKODE_COPILOT_BASE_URL", value: COPILOT_API_BASE },
    { name: "TAKODE_COPILOT_API_KEY_HELPER", value: "gh auth token" },
  ],
};

/**
 * The instructions an Antigravity conversation begins with: the user's own in
 * full, then Takode's. agy also reads the user's from `~/.gemini/AGENTS.md`,
 * but as a rule file, which it cuts after 24,000 bytes and is the first it
 * leaves out when a repository's rules fill its shared rules budget (about
 * 55 KB). What Takode passes when a conversation begins has neither limit.
 */
export function withUserInstructions(takodeInstructions: string, userInstructions: string): string {
  if (!userInstructions) return takodeInstructions;
  return (
    "The user's own instructions follow in full. Your rules may also include them (as `user_global`), possibly cut short or listed only by path; this copy is complete.\n\n" +
    `<user_instructions>\n${userInstructions}\n</user_instructions>\n\n${takodeInstructions}`
  );
}

export interface AntigravityLaunch {
  sessionId: string;
  cwd: string;
  model?: string;
  permissionMode?: string;
  cliSessionId?: string;
  instructions?: string;
  /** The session's environment, with its Takode identity (`COMPANION_SESSION_ID`, `COMPANION_AUTH_TOKEN`, `COMPANION_PORT`). */
  env: Record<string, string | undefined>;
  /** Start the process through a host's node; absent to start it here. */
  startOnNode?: (options: RemoteSpawnOptions) => AcpProcess;
  recorder?: RecorderManager | null;
  onBackendExit: (adapter: AntigravityAdapter, error: string) => void;
}

/** Create the adapter of an Antigravity session, which starts its process. */
export async function launchAntigravity(launch: AntigravityLaunch): Promise<AntigravityAdapter> {
  const models = (await listAntigravityModels()).map((model) => model.value);
  if (launch.model && !models.includes(launch.model)) models.unshift(launch.model);
  // Like Claude's launch: the server's own environment, the session's, and an enriched PATH
  // (a remote host replaces machine-specific values such as PATH and HOME with its own).
  const env = withNonInteractiveGitEditorEnv({
    ...inheritedLaunchEnv(process.env),
    ...launch.env,
    PATH: getEnrichedPath(),
    AGY_LLM_GATEWAY_API_KEY: "takode",
    AGY_LLM_GATEWAY_WIRE_PROTOCOL: "openai",
    AGY_LLM_GATEWAY_HEADERS: JSON.stringify({
      [COMPANION_SESSION_ID_HEADER]: launch.env.COMPANION_SESSION_ID ?? launch.sessionId,
      [COMPANION_AUTH_TOKEN_HEADER]: launch.env.COMPANION_AUTH_TOKEN ?? "",
    }),
    ...(models.length > 0 ? { AGY_LLM_GATEWAY_MODELS: models.join(",") } : {}),
  });
  const spawnOptions: RemoteSpawnOptions = {
    command: "sh",
    args: ["-c", LAUNCH_SCRIPT, ANTIGRAVITY_PROGRAM],
    cwd: launch.cwd,
    env,
    // Commands Antigravity runs end with it.
    group: true,
  };
  const adapter: AntigravityAdapter = new AntigravityAdapter(launch.sessionId, {
    cwd: launch.cwd,
    model: launch.model,
    permissionMode: launch.permissionMode,
    cliSessionId: launch.cliSessionId,
    instructions: launch.instructions,
    mcpServers: [WEB_SEARCH_MCP],
    recorder: launch.recorder,
    start: () =>
      launch.startOnNode
        ? launch.startOnNode(spawnOptions)
        : (spawn("sh", spawnOptions.args, {
            cwd: launch.cwd,
            env,
            stdio: ["pipe", "pipe", "pipe"],
          }) as unknown as AcpProcess),
    onBackendExit: (error) => launch.onBackendExit(adapter, error),
  });
  return adapter;
}
