/**
 * Not now: the item goes behind the rest of its lane in the assistant order, on every device. It
 * stays unread, unanswered and counted, and nothing alerts later. `ref` is a question's
 * notification ID or the item's thread.
 */
export async function putOffAttentionItem(sessionId: string, ref: string): Promise<void> {
  const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/attention/not-now`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ref }),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || "Could not put it off");
  }
}
