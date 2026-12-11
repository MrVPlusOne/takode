/** "Your move" (see `shared/your-move.ts`): the user's Done and Remind me later; the server keeps the marks. */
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

/** Done: read it, nothing more to do there. */
export function finishYourMove(sessionId: string, threadKey: string): Promise<void> {
  return post(`/api/sessions/${encodeURIComponent(sessionId)}/your-move/done`, { threadKey }, "Could not mark it done");
}

/** Remind me later: hidden until then, then it shows again by itself. */
export function snoozeYourMove(sessionId: string, threadKey: string, durationMs: number): Promise<void> {
  return post(
    `/api/sessions/${encodeURIComponent(sessionId)}/your-move/snooze`,
    { threadKey, durationMs },
    "Could not snooze it",
  );
}
