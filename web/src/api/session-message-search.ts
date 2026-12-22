const BASE = "/api";

export type MessageSearchScopeKind = "session" | "current_thread" | "leader_all_tabs";
export type MessageSearchCategory = "user" | "assistant" | "event";

export interface MessageSearchFilters {
  user: boolean;
  assistant: boolean;
  event: boolean;
  starredOnly?: boolean;
}

export type MessageSearchScope =
  | { kind: "session"; label: string }
  | { kind: "current_thread"; threadKey: string; label: string }
  | { kind: "leader_all_tabs"; label: string };

export interface MessageSearchResult {
  id: string;
  sessionId: string;
  sessionNum: number | null;
  messageId: string;
  historyIndex: number;
  role: "user" | "assistant" | "system";
  category: MessageSearchCategory;
  timestamp: number;
  snippet: string;
  fullText?: string;
  matchRanges?: Array<{ start: number; end: number }>;
  matchedText?: string;
  routeThreadKey?: string;
  sourceThreadKey?: string;
  sourceLabel?: string;
  questId?: string;
  starred: boolean;
}

export interface MessageSearchResponse {
  sessionId: string;
  sessionNum: number | null;
  query: string;
  scope: MessageSearchScope;
  filters: MessageSearchFilters;
  totalMatches: number;
  results: MessageSearchResult[];
  nextOffset: number | null;
  hasMore: boolean;
  tookMs: number;
}

export interface GlobalStarredMessageSearchResult extends Omit<MessageSearchResult, "role" | "category" | "starred"> {
  sessionName?: string;
  sessionState?: "starting" | "connected" | "running" | "exited";
  archived: boolean;
  archivedAt?: number;
  reviewerOf?: number;
  role: "user" | "assistant";
  category: "user" | "assistant";
  starred: true;
  starredAt: number;
}

export interface GlobalStarredMessageSearchResponse {
  query: string;
  totalMatches: number;
  results: GlobalStarredMessageSearchResult[];
  nextOffset: number | null;
  hasMore: boolean;
  tookMs: number;
}

export interface SearchSessionMessagesOptions {
  query?: string;
  scope?: MessageSearchScopeKind;
  threadKey?: string | null;
  filters?: Partial<MessageSearchFilters>;
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
}

export interface SearchGlobalStarredMessagesOptions {
  query?: string;
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
}

export async function searchSessionMessages(
  sessionId: string,
  options?: SearchSessionMessagesOptions,
): Promise<MessageSearchResponse> {
  const params = new URLSearchParams();
  if (options?.query) params.set("q", options.query);
  if (options?.scope) params.set("scope", options.scope);
  if (options?.threadKey) params.set("threadKey", options.threadKey);
  if (typeof options?.limit === "number") params.set("limit", String(options.limit));
  if (typeof options?.offset === "number") params.set("offset", String(options.offset));
  if (typeof options?.filters?.user === "boolean") params.set("includeUser", options.filters.user ? "true" : "false");
  if (typeof options?.filters?.assistant === "boolean") {
    params.set("includeAssistant", options.filters.assistant ? "true" : "false");
  }
  if (typeof options?.filters?.event === "boolean") {
    params.set("includeEvents", options.filters.event ? "true" : "false");
  }
  if (typeof options?.filters?.starredOnly === "boolean") {
    params.set("starredOnly", options.filters.starredOnly ? "true" : "false");
  }

  const query = params.toString();
  const res = await fetch(
    `${BASE}/sessions/${encodeURIComponent(sessionId)}/message-search${query ? `?${query}` : ""}`,
    {
      signal: options?.signal,
    },
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || res.statusText);
  }
  return res.json() as Promise<MessageSearchResponse>;
}

export async function searchGlobalStarredMessages(
  options?: SearchGlobalStarredMessagesOptions,
): Promise<GlobalStarredMessageSearchResponse> {
  const params = new URLSearchParams();
  if (options?.query) params.set("q", options.query);
  if (typeof options?.limit === "number") params.set("limit", String(options.limit));
  if (typeof options?.offset === "number") params.set("offset", String(options.offset));

  const query = params.toString();
  const res = await fetch(`${BASE}/sessions/starred-message-search${query ? `?${query}` : ""}`, {
    signal: options?.signal,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || res.statusText);
  }
  return res.json() as Promise<GlobalStarredMessageSearchResponse>;
}

/** One of the user's own messages, found in any session. */
export interface UserMessageSearchResult extends Omit<MessageSearchResult, "role" | "category" | "starred"> {
  sessionName: string;
  archived: boolean;
  role: "user";
  category: "user";
}

export interface UserMessageSearchResponse {
  query: string;
  totalMatches: number;
  results: UserMessageSearchResult[];
  nextOffset: number | null;
  hasMore: boolean;
  tookMs: number;
}

/** Search the user's own messages in every session (in one Session Space, or one session, when given), best match first. */
export async function searchUserMessages(options: {
  query: string;
  sessionSpaceId?: string | null;
  sessionId?: string | null;
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
}): Promise<UserMessageSearchResponse> {
  const params = new URLSearchParams({ q: options.query });
  if (options.sessionSpaceId) params.set("sessionSpaceId", options.sessionSpaceId);
  if (options.sessionId) params.set("sessionId", options.sessionId);
  if (typeof options.limit === "number") params.set("limit", String(options.limit));
  if (typeof options.offset === "number") params.set("offset", String(options.offset));
  const res = await fetch(`${BASE}/sessions/user-message-search?${params}`, { signal: options.signal });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || res.statusText);
  }
  return res.json() as Promise<UserMessageSearchResponse>;
}

/** Read the server-owned route for one stable source message, including messages outside the loaded window. */
export async function resolveSessionMessageTarget(
  sessionId: string,
  messageId: string,
  signal?: AbortSignal,
): Promise<{ messageId: string; threadKey: string } | null> {
  const response = await fetch(
    `${BASE}/sessions/${encodeURIComponent(sessionId)}/message-target/${encodeURIComponent(messageId)}`,
    { signal },
  );
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Source navigation failed (${response.status})`);
  return response.json();
}
