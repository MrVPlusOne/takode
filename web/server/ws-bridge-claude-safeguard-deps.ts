import { CLAUDE_SAFEGUARD_SOURCE } from "../shared/claude-safeguard-fallback.js";
import { handleClaudeModelSwitch, handleSetModel } from "./bridge/adapter-browser-routing-runtime-settings.js";
import type { ClaudeSafeguardDeps } from "./bridge/claude-safeguard-fallback.js";
import type { Session } from "./bridge/ws-bridge-session.js";
import type { BrowserIncomingMessage } from "./session-types.js";

/** How the bridge switches a session's model and posts the notice when its model's safeguards stop a turn. */
export function getClaudeSafeguardDeps(host: any): ClaudeSafeguardDeps {
  return {
    setModel: (session: Session, model) => handleSetModel(session, model, host.getBrowserRoutingDeps()),
    modelSwitched: (session: Session, model) => {
      const launchInfo = host.launcher?.getSession(session.id);
      if (launchInfo) launchInfo.model = model;
      handleClaudeModelSwitch(session, { model, accepted: true }, () => true, {
        ...host.getBrowserRoutingDeps(),
        restartWhenIdle: () => {},
      });
    },
    notice: (session: Session, content, { deliver }) => {
      const route = session.activeTurnRoute ?? undefined;
      if (deliver) {
        host.injectUserMessage(session.id, content, CLAUDE_SAFEGUARD_SOURCE, undefined, route);
        return;
      }
      const timestamp = Date.now();
      const entry: Extract<BrowserIncomingMessage, { type: "user_message" }> = {
        type: "user_message",
        content,
        timestamp,
        id: `claude-safeguard-${timestamp}-${host.userMsgCounter++}`,
        agentSource: CLAUDE_SAFEGUARD_SOURCE,
        ...(route ? { threadKey: route.threadKey, ...(route.questId ? { questId: route.questId } : {}) } : {}),
      };
      session.messageHistory.push(entry);
      host.broadcastToBrowsers(session, entry);
      host.persistSession(session);
    },
  };
}
