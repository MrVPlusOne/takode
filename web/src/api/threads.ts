import type { ThreadSummary, ThreadArtifact } from "../../shared/leader-threads.js";

const BASE = "/api";

async function request<T>(
  path: string,
  options?: { method?: "GET" | "POST" | "PATCH" | "DELETE"; body?: object },
): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    method: options?.method ?? "GET",
    headers: options?.body ? { "Content-Type": "application/json" } : undefined,
    body: options?.body ? JSON.stringify(options.body) : undefined,
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({ error: response.statusText }));
    throw new Error(typeof body.error === "string" && body.error ? body.error : response.statusText);
  }
  return response.json() as Promise<T>;
}

/** The leaders' threads API (see `server/routes/topics.ts`). */
export const threadApi = {
  /** Starts a new thread in a leader, named `name` until the leader names it. */
  startThread: (leader: string, name: string, startedFrom?: string, firstMessage?: string, artifact?: ThreadArtifact) =>
    request<{ thread: ThreadSummary }>("/topics/threads", {
      method: "POST",
      body: {
        leader,
        name,
        ...(startedFrom ? { startedFrom } : {}),
        ...(firstMessage ? { firstMessage } : {}),
        ...(artifact ? { artifact } : {}),
      },
    }),
  /** A line of news per thread for a leader's Home: its quests' (`quests`) and its own threads'. */
  homeLines: (leader: string, quests: readonly string[]) =>
    request<{ lines: Record<string, { text: string; at: number; source: string }> }>(
      `/topics/home-lines?leader=${encodeURIComponent(leader)}&quests=${encodeURIComponent(quests.join(","))}`,
    ),
  /** A leader's threads, newest activity first. */
  threads: (leader: string) =>
    request<{ threads: ThreadSummary[] }>(`/topics/threads?leader=${encodeURIComponent(leader)}`),
  /** Undoes the assistant's join of a thread onto an earlier conversation: it is its own thread again. */
  unjoinThread: (leader: string, thread: string) =>
    request<{ thread: ThreadSummary }>("/topics/threads/unjoin", { method: "POST", body: { leader, thread } }),
  /**
   * A retired Library topic an old address names: its name, and whether messages were written in it.
   * Fails (404) for a thread or an unknown key.
   */
  retiredTopic: (leader: string, key: string) =>
    request<{ name: string; messages: boolean }>(
      `/topics/retired?leader=${encodeURIComponent(leader)}&key=${encodeURIComponent(key)}`,
    ),
  /** Removes a thread whose first message never arrived. */
  removeThread: (id: string) =>
    request<{ ok: true }>(`/topics/threads/${encodeURIComponent(id)}`, { method: "DELETE" }),
};
