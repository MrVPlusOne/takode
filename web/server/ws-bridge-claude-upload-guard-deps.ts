import { CLAUDE_SLOW_UPLOAD_NOTICE, CLAUDE_SLOW_UPLOAD_SOURCE } from "../shared/claude-slow-upload.js";
import { startFreshClaudeConversation } from "./bridge/claude-fresh-conversation.js";
import { stopClaudeNetworkWait } from "./bridge/claude-network-wait.js";
import type { ClaudeUploadGuardDeps } from "./bridge/claude-upload-guard.js";

/** What the upload guard does through the bridge. A request it gives up takes its retry status with it. */
export function claudeUploadGuardDeps(host: any): ClaudeUploadGuardDeps {
  const endRetries = (session: any) =>
    stopClaudeNetworkWait(session, { broadcastToBrowsers: (target, msg) => host.broadcastToBrowsers(target, msg) });
  return {
    continueTurn: (session) => {
      endRetries(session);
      host.injectUserMessage(session.id, CLAUDE_SLOW_UPLOAD_NOTICE, CLAUDE_SLOW_UPLOAD_SOURCE);
    },
    startFreshConversation: (session) => {
      endRetries(session);
      startFreshClaudeConversation(session as any, host.launcher);
    },
  };
}
