/**
 * Wait for a session's history to load for a browser that opened it. Returns what to tell the browser when that
 * fails, instead of failing: nobody else would catch that, which ends the server.
 */
export async function historyLoadError(sessionId: string, loading: Promise<void>): Promise<string | null> {
  try {
    await loading;
    return null;
  } catch (error) {
    console.error(`[ws-bridge] Could not load the history of session ${sessionId}:`, error);
    const reason = error instanceof Error ? error.message : String(error);
    return (
      "Takode could not read this session's history, so it is not shown and the session takes no messages. " +
      `Nothing was changed on disk. Open the session again to retry. (${reason})`
    );
  }
}

/** The answer to a message for a session whose history cannot be read, with its text, which is kept nowhere else. */
export function unreadableHistoryRefusal(content: string): string {
  return `Your message was not sent, because this session's history could not be read. It said:\n\n${content}`;
}
