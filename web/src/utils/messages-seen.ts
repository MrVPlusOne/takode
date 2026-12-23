/**
 * Which of a leader's messages the user has had on screen, on any device. The server keeps it
 * (`server/routes/session-messages-seen-route.ts`); a feed asks about the messages it shows and
 * reports each one that came on screen. Messages map message IDs to when each was written.
 */

/** The ones the user hasn't seen. Empty when the server can't say, so nothing is marked on a guess. */
export async function fetchUnseenMessages(sessionId: string, messages: Map<string, number>): Promise<Set<string>> {
  try {
    const { unseen } = (await post(sessionId, "messages-unseen", messages)) as { unseen: string[] };
    return new Set(unseen);
  } catch (error) {
    console.warn("[messages-seen] could not ask which messages are new:", error);
    return new Set();
  }
}

export function reportSeenMessages(sessionId: string, messages: Map<string, number>): void {
  post(sessionId, "messages-seen", messages).catch((error: unknown) =>
    console.warn("[messages-seen] could not record the messages seen:", error),
  );
}

async function post(sessionId: string, route: string, messages: Map<string, number>): Promise<unknown> {
  const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: Object.fromEntries(messages) }),
  });
  if (!response.ok) throw new Error(`${route} returned ${response.status}`);
  return response.json();
}
