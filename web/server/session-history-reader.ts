import type { Session } from "./bridge/ws-bridge-session.js";
import type { SessionStore } from "./session-store.js";

/** The parts of a session a history reader needs. */
export type ReadableSessionHistory = Pick<Session, "messageHistory" | "toolResults">;

/**
 * A session's full history for a reader such as `takode peek`, `scan`, `read`, `grep` or `export`, or null for
 * an unknown session. An archived session restored with search data only holds no history until a browser opens
 * it; its saved history is read from disk for this call and not kept, so agents reading many archived sessions
 * do not grow the server's memory.
 */
export async function readSessionHistory(
  bridge: { getSession(sessionId: string): Session | undefined; store: SessionStore | null },
  sessionId: string,
): Promise<ReadableSessionHistory | null> {
  const session = bridge.getSession(sessionId);
  if (!session) return null;
  if (!session.searchDataOnly || !bridge.store) return session;
  const saved = await bridge.store.loadForReading(sessionId);
  // A browser may have opened the session meanwhile, loading its history into memory.
  if (!saved || !session.searchDataOnly) return session;
  return { messageHistory: saved.messageHistory, toolResults: new Map(saved.toolResults ?? []) };
}
