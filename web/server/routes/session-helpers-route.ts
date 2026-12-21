import type { Hono } from "hono";
import type { AgentHelperProcess, SessionHelpers } from "../../shared/session-helpers.js";
import { findAgentHelperProcesses } from "../agent-helper-processes.js";
import type { CliLauncher } from "../cli-launcher.js";
import { processHostOf } from "../remote-host/host-registry.js";
import { execBackgroundTasks } from "../remote-host/host-exec.js";
import { requestOnHost } from "../remote-host/session-machine.js";
import { buildSessionHelpers } from "../session-helpers.js";
import type { SdkSessionInfo } from "../session-info.js";
import { sessionTag } from "../session-tag.js";
import type { WsBridge } from "../ws-bridge.js";

/** A host that does not answer in time shows no process helpers rather than holding the card. */
const PROCESS_SCAN_TIMEOUT_MS = 10_000;

export interface SessionHelpersRouteDeps {
  launcher: Pick<CliLauncher, "getSession">;
  wsBridge: Pick<WsBridge, "getSession">;
  resolveId: (idOrNum: string) => string | null;
}

/**
 * The helpers a session runs inside itself (sub-agents, background commands, agent CLIs
 * its commands started), for the quest card and waiting preview. Fetched on demand
 * while one of them shows, since finding agent CLIs reads the machine's process table.
 */
export function registerSessionHelpersRoute(api: Hono, deps: SessionHelpersRouteDeps): void {
  api.get("/sessions/:id/helpers", async (c) => {
    const sessionId = deps.resolveId(c.req.param("id"));
    const session = sessionId ? deps.wsBridge.getSession(sessionId) : undefined;
    const info = sessionId ? deps.launcher.getSession(sessionId) : undefined;
    if (!sessionId || !session || !info) return c.json({ error: "Session not found" }, 404);
    const adapter = session.claudeSdkAdapter;
    const helpers: SessionHelpers = {
      sessionId,
      helpers: buildSessionHelpers({
        backgroundTasks: adapter?.getBackgroundTasks?.().tasks ?? [],
        foregroundAgents: adapter?.getForegroundAgents?.() ?? [],
        execTasks: execBackgroundTasks(sessionId)?.tasks ?? [],
        codexChildren: session.state.codex_native_subagents?.children ?? [],
        processes: await agentProcesses(sessionId, info),
        history: session.messageHistory,
      }),
    };
    return c.json(helpers);
  });
}

/** Agent CLIs under the session's backend process, asked of the node that runs it. */
async function agentProcesses(sessionId: string, info: SdkSessionInfo): Promise<AgentHelperProcess[]> {
  if (info.state === "exited" || info.archived) return [];
  try {
    const host = processHostOf(info);
    if (host && info.hostProcId) {
      const response = await requestOnHost(
        host,
        { kind: "agent_helpers", procId: info.hostProcId },
        PROCESS_SCAN_TIMEOUT_MS,
      );
      return response.helpers;
    }
    // A process this server started itself, on this machine (not in a container).
    return info.pid && !info.containerId ? await findAgentHelperProcesses(info.pid) : [];
  } catch (error) {
    // An offline host has nothing to show; the card shows the session's other helpers. Matched by
    // name: importing the link manager here would load host update code into every route.
    if (error instanceof Error && error.name === "HostUnavailableError") return [];
    console.warn(
      `[session-helpers] Could not list agent processes of session ${sessionTag(sessionId)}:`,
      error instanceof Error ? error.message : error,
    );
    return [];
  }
}
