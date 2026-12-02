import type { CliLauncher } from "./cli-launcher.js";
import { archiveLibrarySession } from "./library-session-creator.js";

/**
 * Archives the hidden sessions behind Side Chats, a retired feature (a read-only chat forked from
 * one of a session's replies). Nothing can open them any more, so they are archived the way the
 * session API archives a session, which keeps their history, rather than left to be relaunched.
 * A session that fails to archive is retried at the next server start.
 */
export async function archiveRetiredSideChats(launcher: CliLauncher): Promise<void> {
  for (const session of launcher.listSessions()) {
    if (!session.slackThreadId || session.archived) continue;
    await archiveLibrarySession(session.sessionId).catch((error) =>
      console.error(`[side-chats] Could not archive retired Side Chat session ${session.sessionId}:`, error),
    );
  }
}
