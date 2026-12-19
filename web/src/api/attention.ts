/**
 * What the user does with an item of the assistant order, on every device: `ref` is a question's
 * notification ID or the item's thread. None of it reads, answers or uncounts anything, and nothing
 * alerts later.
 */

/** Not now: the item goes to Later until something new arrives in it. */
export function putOffAttentionItem(sessionId: string, ref: string): Promise<void> {
  return post(sessionId, "not-now", { ref }, "Could not put it off");
}

/** Undo of the last Not now: back where it was. */
export function undoPutOffAttentionItem(sessionId: string, ref: string): Promise<void> {
  return post(sessionId, "not-now", { ref, undo: true }, "Could not undo it");
}

/** Bring to top: back in New, out of Later, for one more look. */
export function bringAttentionItemToTop(sessionId: string, ref: string): Promise<void> {
  return post(sessionId, "bring-to-top", { ref }, "Could not bring it to the top");
}

/** The user looked at these asks since `since` and left them: they drop from New into their groups. */
export function markAttentionItemsSeen(sessionId: string, refs: readonly string[], since: number): Promise<void> {
  return post(sessionId, "seen", { refs, since }, "Could not record the look");
}

async function post(sessionId: string, action: string, body: object, failure: string): Promise<void> {
  const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/attention/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || failure);
  }
}
