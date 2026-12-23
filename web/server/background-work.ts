import type { CodexNativeSubagentSnapshot } from "../shared/codex-native-subagent-types.js";
import { execBackgroundTasks } from "./remote-host/host-exec.js";
import type { SdkSessionInfo } from "./session-info.js";
import { sessionTag } from "./session-tag.js";

/** The parts of a bridge session that show what its backend process runs. */
export interface BackgroundWorkSession {
  codexAdapter?: { hasBackgroundTerminals?: () => Promise<boolean> } | null;
  state: { codex_native_subagents?: Pick<CodexNativeSubagentSnapshot, "session"> };
}

/**
 * Whether stopping the session's process would cut off work: background
 * commands and sub-agents run inside it and end with it. Batches and landing
 * runs do not; they run on without their owner and wake it with their result.
 */
export async function hasRunningBackgroundWork(
  info: Pick<SdkSessionInfo, "sessionId" | "liveBackgroundTasks">,
  session: BackgroundWorkSession | undefined,
): Promise<boolean> {
  // Kept with the session, so it is also known for a process taken over after a server restart.
  if (info.liveBackgroundTasks?.length) return true;
  if (execBackgroundTasks(info.sessionId)?.tasks.length) return true;
  if (session?.state.codex_native_subagents?.session.activeCount) return true;
  try {
    return (await session?.codexAdapter?.hasBackgroundTerminals?.()) ?? false;
  } catch (error) {
    // A Codex too old to list them, or one that does not answer, is stopped like any idle session.
    console.warn(`[idle-manager] Could not list background terminals of ${sessionTag(info.sessionId)}:`, error);
    return false;
  }
}
