/** The assistant's API (see `server/routes/assistant.ts`): the user's instructions for it. */

async function request<T>(path: string, body: object): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: response.statusText }));
    throw new Error(typeof error.error === "string" && error.error ? error.error : response.statusText);
  }
  return response.json() as Promise<T>;
}

export const assistantApi = {
  /** Replaces the user's instructions for the assistant ("" clears them). */
  setInstructions: (text: string) => request<{ instructions: string }>("/assistant/instructions", { text }),
};
