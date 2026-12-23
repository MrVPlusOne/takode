import type { SessionRecoveryFacts } from "../session-recovery-notice.js";

export interface FreshConversationSession {
  id: string;
  claudeSdkAdapter: { disconnect(): Promise<void> } | null;
  cliInitReceived: boolean;
}

export interface FreshConversationLauncher {
  getSession(sessionId: string): { cliSessionId?: string } | undefined;
  noteRecovery(sessionId: string, facts: SessionRecoveryFacts): void;
  onConversationLost: ((sessionId: string) => void) | null;
}

/**
 * Move a Claude session off a conversation whose requests can no longer be
 * sent. Its process is replaced by one with a fresh conversation, which first
 * hears how to recover its context from the session's Takode history, as when a
 * conversation is missing on its machine. The old conversation's file stays as
 * it is, and a running turn goes on in the new process.
 */
export function startFreshClaudeConversation(
  session: FreshConversationSession,
  launcher: FreshConversationLauncher | null | undefined,
): void {
  const info = launcher?.getSession(session.id);
  if (!launcher || !info) return;
  const adapter = session.claudeSdkAdapter;
  // Detached first: its end is not a failure, and input waits for the new process.
  session.claudeSdkAdapter = null;
  session.cliInitReceived = false;
  adapter?.disconnect().catch(() => {});
  info.cliSessionId = undefined;
  launcher.noteRecovery(session.id, { conversationLost: "unsendable" });
  launcher.onConversationLost?.(session.id);
}
