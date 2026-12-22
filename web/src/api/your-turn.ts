/** "Your turn" (see `shared/your-turn.ts`): the user's Dismiss and Remind me later; the server keeps the marks. */
async function post(path: string, body: object, failure: string): Promise<void> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || failure);
  }
}

/**
 * The result a mark is about, when the tab projection carries only its fingerprint; null once the
 * mark ended or moved to another result.
 */
export async function resolveYourTurnTarget(
  sessionId: string,
  threadKey: string,
  messageIdHash: string,
): Promise<string | null> {
  const query = new URLSearchParams({ threadKey, messageIdHash });
  const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/your-turn/target?${query}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Could not find the marked result (${response.status})`);
  return ((await response.json()) as { messageId: string }).messageId;
}

/** Dismiss: done with it, or decided not to take the step. */
export function dismissYourTurn(sessionId: string, threadKey: string): Promise<void> {
  return post(`/api/sessions/${encodeURIComponent(sessionId)}/your-turn/done`, { threadKey }, "Could not dismiss it");
}

/** Remind me later: hidden until then, then it shows again by itself. */
export function snoozeYourTurn(sessionId: string, threadKey: string, durationMs: number): Promise<void> {
  return post(
    `/api/sessions/${encodeURIComponent(sessionId)}/your-turn/snooze`,
    { threadKey, durationMs },
    "Could not snooze it",
  );
}
