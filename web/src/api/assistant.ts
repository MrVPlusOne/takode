/** The assistant's API (see `server/routes/assistant.ts`): its status, pause, fresh start and the user's instructions. */
import type { AssistantStatus } from "../../shared/assistant-status.js";

async function request<T>(path: string, body?: object): Promise<T> {
  const response = await fetch(
    `/api${path}`,
    body && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: response.statusText }));
    throw new Error(typeof error.error === "string" && error.error ? error.error : response.statusText);
  }
  return response.json() as Promise<T>;
}

export const assistantApi = {
  /** Replaces the user's instructions for the assistant ("" clears them). */
  setInstructions: (text: string) => request<{ instructions: string }>("/assistant/instructions", { text }),
  status: async () => (await request<{ status: AssistantStatus }>("/assistant/status")).status,
  setPaused: (paused: boolean) => request<{ paused: boolean }>("/assistant/pause", { paused }),
  /** Starts a new conversation in place of its current one; its session, or null while it can't start. */
  startFresh: () => request<{ sessionId: string | null }>("/assistant/start-fresh", {}),
};
