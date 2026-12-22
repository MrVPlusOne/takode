import type { Session } from "./bridge/ws-bridge-session.js";
import { SessionStore } from "./session-store.js";
import type { WsBridge } from "./ws-bridge.js";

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

/**
 * Loads the saved history of an archived session restored with search data only into the session, for good:
 * when a browser opens it, and before it is unarchived and gets a backend, whose new turns could not be saved
 * otherwise (the store refuses to save work into a session it did not load).
 */
export async function loadFullHistory(
  bridge: Pick<
    WsBridge,
    "getSession" | "store" | "getSyncedProjectionController" | "invalidateLeaderThreadTabsForSessionQuestState"
  >,
  sessionId: string,
): Promise<void> {
  const session = bridge.getSession(sessionId);
  const store = bridge.store;
  if (!session?.searchDataOnly || !store) return;
  // Restored whole or not at all (`retryUnreadableSession`).
  if (session.unreadableHistory !== undefined) throw new Error(session.unreadableHistory);
  const persisted = await store.load(session.id);
  if (!persisted || !session.searchDataOnly) return;
  session.messageHistory = persisted.messageHistory;
  session.frozenCount =
    typeof persisted._frozenCount === "number"
      ? Math.max(0, Math.min(persisted._frozenCount, persisted.messageHistory.length))
      : 0;
  session.toolResults = new Map(Array.isArray(persisted.toolResults) ? persisted.toolResults : []);
  // Lazy-backfill search excerpts for pre-existing archived sessions
  if (!persisted._searchExcerpts && persisted.archived) {
    const excerpts = SessionStore.extractSearchExcerpts(persisted.messageHistory);
    session.searchExcerpts = excerpts;
    // Persist excerpts for future startups (fire-and-forget)
    store
      .load(session.id)
      .then((fresh) => {
        if (fresh && !fresh._searchExcerpts) {
          fresh._searchExcerpts = excerpts;
          store.saveSync(fresh);
        }
      })
      .catch((error) => console.warn(`[session-history] Failed to save search excerpts of ${session.id}:`, error));
  }
  session.searchDataOnly = false;
  session.searchExcerpts = [];
  // Search-only sessions are excluded from projection authority. Revealing one may change both
  // its own leader tabs and the current quest state projected by every leader that references it.
  bridge.getSyncedProjectionController().invalidateSession(session);
  bridge.invalidateLeaderThreadTabsForSessionQuestState(session.id);
}
