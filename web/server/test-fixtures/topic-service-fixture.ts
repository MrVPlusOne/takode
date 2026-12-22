/**
 * A topic service on disposable state for tests: two leaders of one space, fake timers from a fixed
 * clock, and quests and files the test can change.
 */
import { vi } from "vitest";
import type { QuestmasterTask } from "../quest-types.js";
import type { BrowserIncomingMessage } from "../session-types.js";
import type { TopicStore } from "../topic-store.js";
import { TopicService, type TopicSessionLike } from "../topic-service.js";

export const NOW = Date.UTC(2026, 9, 23, 19, 0);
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

export const LEADERS = {
  leader: {
    sessionId: "leader",
    sessionNum: 7,
    name: "Daily Leader",
    space: "Acme",
    isOrchestrator: true,
    archived: false,
  },
  other: {
    sessionId: "other",
    sessionNum: 9,
    name: "Data Leader",
    space: "Acme",
    isOrchestrator: true,
    archived: false,
  },
};

export async function setupService(newStore: () => Promise<TopicStore>) {
  vi.useFakeTimers({ now: NOW, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const store = await newStore();
  const leader: TopicSessionLike = { id: "leader", messageHistory: [], state: {} };
  const sessions = new Map<string, TopicSessionLike>([
    ["leader", leader],
    ["other", { id: "other", messageHistory: [], state: {} }],
  ]);
  const quests: Quest[] = [];
  // Files on the leader's machine, by path: their modification times.
  const files = new Map<string, number>();
  const service = new TopicService(store, {
    getSession: (id) => sessions.get(id),
    getLeaderInfo: (id) => LEADERS[id as keyof typeof LEADERS],
    listLeaders: () => Object.values(LEADERS),
    leaderOf: (id) => (id in LEADERS ? id : undefined),
    listQuests: async () => quests as unknown as QuestmasterTask[],
    broadcastChanged: () => {},
    fileModifiedAt: async (_leaderId, path) => files.get(path) ?? null,
    now: () => Date.now(),
  });
  return { store, service, leader, sessions, quests, files };
}

/** Turns topics on for a leader, as its first save does: its later messages are events. */
export function enable(service: TopicService, store: TopicStore, leaderId: string) {
  store.enableLeader(leaderId);
  const deps = (service as unknown as { deps: { getSession: (id: string) => TopicSessionLike | undefined } }).deps;
  store.setCursor(leaderId, deps.getSession(leaderId)?.messageHistory.length ?? 0);
}
