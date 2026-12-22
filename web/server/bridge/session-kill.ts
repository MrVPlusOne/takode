/**
 * Stopping a session's backend (the idle manager, planned restarts, node updates) without losing
 * input that arrives while it stops: the adapter is detached first, so new input queues and asks
 * for a relaunch, and only the turn that was running when the stop began ends with it.
 */

type SessionLike = any;

export async function killSession(
  sessions: Map<string, SessionLike>,
  sessionId: string,
  deps: {
    killLauncher: (sessionId: string) => Promise<boolean>;
    /** Settle a turn the stopped Claude adapter can no longer report the end of. */
    endInterruptedTurn?: (session: SessionLike) => void;
  },
  /**
   * A stop Takode plans for an idle session (a restart onto new instructions or a new build): a
   * Codex session is detached too, so a message that arrives while its process stops waits for the
   * relaunch instead of going to the stopping process.
   */
  options: { planned?: boolean } = {},
): Promise<boolean> {
  const session = sessions.get(sessionId);
  // Only a turn running when the stop began ends with it. A message that arrives while the backend
  // stops opens a turn of its own, which waits for the relaunch: it was not interrupted.
  const stoppedTurn = session?.isGenerating ? { startedAt: session.generationStartedAt } : null;
  if (session?.claudeSdkAdapter) {
    const adapter = session.claudeSdkAdapter;
    // Detached, the next message queues on the session and asks for a relaunch
    // instead of waiting inside the stopped adapter.
    session.claudeSdkAdapter = null;
    session.cliInitReceived = false;
    try {
      await adapter.disconnect();
    } catch {}
    if (stoppedTurn && session.isGenerating && session.generationStartedAt === stoppedTurn.startedAt) {
      deps.endInterruptedTurn?.(session);
    }
  } else if (options.planned && session?.codexAdapter && codexIdle(session)) {
    // An idle session has nothing the adapter's disconnect handling would need to settle.
    session.codexAdapter = null;
  }
  return deps.killLauncher(sessionId);
}

function codexIdle(session: SessionLike): boolean {
  return (
    !session.isGenerating &&
    (session.pendingPermissions?.size ?? 0) === 0 &&
    (session.pendingCodexInputs?.length ?? 0) === 0 &&
    (session.pendingCodexTurns ?? []).every((turn: { status?: string }) => turn.status === "completed")
  );
}
