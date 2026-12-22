/**
 * The assistant on disposable state for tests: two leaders, fake timers from a fixed clock, an
 * assistant session that records what it is sent, and quests the test can change.
 */
import { vi } from "vitest";
import type { QuestmasterTask } from "../quest-types.js";
import type { BrowserIncomingMessage } from "../session-types.js";
import { AssistantStore } from "../assistant-store.js";
import { TopicStore } from "../topic-store.js";
import { AssistantService, type AssistantLeaderInfo, type AssistantSessionLike } from "../assistant-service.js";

export const NOW = Date.UTC(2026, 11, 21, 19, 0);
export const DAY = 24 * 60 * 60 * 1000;

export function userMessage(text: string, threadKey: string, at: number): BrowserIncomingMessage {
  return {
    type: "user_message",
    content: text,
    timestamp: at,
    threadRefs: [{ threadKey, questId: threadKey, source: "explicit", attachedAt: at }],
  } as unknown as BrowserIncomingMessage;
}

export type Quest = { questId: string; title: string; createdAt: number; leaderSessionId: string; status: string };

export const LEADERS: Record<string, AssistantLeaderInfo> = {
  leader: { sessionId: "leader", sessionNum: 7, name: "Daily Leader", isOrchestrator: true, archived: false },
  other: { sessionId: "other", sessionNum: 9, name: "Data Leader", isOrchestrator: true, archived: false },
};

/** A message the assistant got: the session it went to and its text. */
export interface Injected {
  sessionId: string;
  text: string;
}

export async function setupAssistant(root: string, options: { assistantOrder?: boolean; leaders?: string[] } = {}) {
  vi.useFakeTimers({ now: NOW, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const store = new AssistantStore(root, () => Date.now());
  await store.load();
  const threads = new TopicStore(root, () => Date.now());
  await threads.load();
  const leaderIds = options.leaders ?? Object.keys(LEADERS);
  const sessions = new Map<string, AssistantSessionLike>(
    leaderIds.map((id) => [id, { id, messageHistory: [], state: {} }]),
  );
  const quests: Quest[] = [];
  const injected: Injected[] = [];
  const notices: Array<{ leaderId: string; text: string }> = [];
  const created: string[] = [];
  const busy = new Set<string>();
  const stopped = new Set<string>();
  const relaunched: string[] = [];
  const archivedLeaders = new Set<string>();
  let assistantOrder = options.assistantOrder === true;
  const leaderInfo = (id: string) => {
    const leader = leaderIds.includes(id) ? LEADERS[id] : undefined;
    return leader && (archivedLeaders.has(id) ? { ...leader, archived: true } : leader);
  };
  const service = new AssistantService(store, threads, {
    getSession: (id) => sessions.get(id),
    getLeaderInfo: leaderInfo,
    listLeaders: () => leaderIds.map((id) => leaderInfo(id)!),
    sessionNum: (id) => LEADERS[id]?.sessionNum ?? (id.startsWith("assistant") ? 500 : null),
    listQuests: async () => quests as unknown as QuestmasterTask[],
    inject: (sessionId, text) => {
      injected.push({ sessionId, text });
      return true;
    },
    createAssistant: async () => {
      const id = `assistant-${created.length + 1}`;
      created.push(id);
      sessions.set(id, { id, messageHistory: [], state: {} });
      return id;
    },
    isAlive: (id) => sessions.has(id),
    isBusy: (id) => busy.has(id),
    isRunning: (id) => sessions.has(id) && !stopped.has(id),
    relaunch: async (id) => {
      relaunched.push(id);
    },
    notifyLeader: (leaderId, text) => notices.push({ leaderId, text }),
    broadcastChanged: () => {},
    assistantOrder: () => assistantOrder,
    now: () => Date.now(),
  });
  // A first save of each leader, as the server makes at startup: messages before it are not news.
  for (const id of leaderIds) service.sessionSaved(id);
  return {
    ...{ store, threads, service, sessions, quests, injected, notices, created, busy, stopped, relaunched },
    archivedLeaders,
    leader: sessions.get(leaderIds[0]!)!,
    setAssistantOrder: (on: boolean) => {
      assistantOrder = on;
    },
  };
}
