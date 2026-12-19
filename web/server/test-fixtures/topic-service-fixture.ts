/**
 * A topic service on disposable state for tests: two leaders of one space, fake timers from a fixed
 * clock, a Scribe that records what it is sent, and quests, hosts and files the test can change.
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

/** A turn as history holds it: the user's timed message, then the untimed result with the turn's usage. */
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

export async function setupService(newStore: () => Promise<TopicStore>, options: { assistantOrder?: boolean } = {}) {
  vi.useFakeTimers({ now: NOW, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const store = await newStore();
  const leader: TopicSessionLike = { id: "leader", messageHistory: [], state: { treeGroupId: "acme-group" } };
  const sessions = new Map<string, TopicSessionLike>([
    ["leader", leader],
    ["other", { id: "other", messageHistory: [], state: {} }],
  ]);
  // 25 older quests make the leader worth a hint; recent ones are what a Scribe sorts.
  const quests: Quest[] = Array.from({ length: 25 }, (_, index) => ({
    questId: `q-${index}`,
    title: `Old quest ${index}`,
    createdAt: NOW - 40 * DAY,
    leaderSessionId: "leader",
    status: "done",
  }));
  const injected: Array<{ sessionId: string; text: string }> = [];
  const notices: Array<{ leaderId: string; text: string }> = [];
  const created: string[] = [];
  const busy = new Set<string>();
  const retired: string[] = [];
  // Scribes whose process is not running, and the ones restarted (same session).
  const stopped = new Set<string>();
  const relaunched: string[] = [];
  const messages = new Map<string, string>();
  // The remote host each session and leader runs on; absent means the coordinator's machine.
  const hosts = new Map<string, string>();
  const leaderHosts = new Map<string, string>();
  const unstartable = new Set<string>();
  const archivedLeaders = new Set<string>();
  const leaderInfo = (id: string) => {
    const leader = LEADERS[id as keyof typeof LEADERS];
    const hostId = leaderHosts.get(id);
    if (!leader) return leader;
    return { ...leader, ...(hostId ? { hostId } : {}), ...(archivedLeaders.has(id) ? { archived: true } : {}) };
  };
  // Files on the leader's machine, by path: their modification times.
  const files = new Map<string, number>();
  const service = new TopicService(store, {
    getSession: (id) => sessions.get(id),
    getLeaderInfo: leaderInfo,
    listLeaders: () => Object.keys(LEADERS).map((id) => leaderInfo(id)!),
    sessionNum: (id) => (id.startsWith("scribe") ? 100 + Number(id.split("-")[2]) : 7),
    leaderOf: (id) => (id in LEADERS ? id : undefined),
    listQuests: async () => quests as unknown as QuestmasterTask[],
    inject: (sessionId, text) => {
      injected.push({ sessionId, text });
      return true;
    },
    createScribe: async (info) => {
      if (info.hostId && unstartable.has(info.hostId)) throw new Error(`Host ${info.hostId} is offline`);
      const id = `scribe-${info.sessionId}-${created.length + 1}`;
      created.push(id);
      sessions.set(id, { id, messageHistory: [], state: {} });
      if (info.hostId) hosts.set(id, info.hostId);
      return id;
    },
    isScribeAlive: (id) => sessions.has(id),
    hostOf: (id) => hosts.get(id),
    isScribeBusy: (id) => busy.has(id),
    isScribeRunning: (id) => sessions.has(id) && !stopped.has(id),
    relaunchScribe: async (id) => {
      relaunched.push(id);
    },
    retireScribe: async (id) => {
      retired.push(id);
      sessions.delete(id);
    },
    notifyLeader: (leaderId, text) => notices.push({ leaderId, text }),
    messageText: (sessionNum, index) => messages.get(`${sessionNum}:${index}`) ?? null,
    broadcastChanged: () => {},
    fileModifiedAt: async (_leaderId, path) => files.get(path) ?? null,
    listImages: async (_leaderId, folder) =>
      [...files].flatMap(([path, mtimeMs]) =>
        path.slice(0, path.lastIndexOf("/")) === folder ? [{ path, mtimeMs }] : [],
      ),
    assistantOrder: () => options.assistantOrder === true,
    now: () => Date.now(),
  });
  return {
    ...{ store, service, leader, sessions, quests, injected, notices, created, busy, retired, messages },
    ...{ leaderHosts, unstartable, archivedLeaders, files, stopped, relaunched },
  };
}

/** Turns topics on for a leader and ends its initialization turn, so later tests start from quiet. */
export async function enable(service: TopicService, store: TopicStore, leaderId: string) {
  // As topics starting for a leader do: its later messages are events, then its Scribe initializes.
  store.enableLeader(leaderId);
  const deps = (service as unknown as { deps: { getSession: (id: string) => TopicSessionLike | undefined } }).deps;
  store.setCursor(leaderId, deps.getSession(leaderId)?.messageHistory.length ?? 0);
  await service.deliver(leaderId);
  const scribe = store.scribeSession(leaderId)!;
  await service.scribeTurnEnded(scribe);
  return scribe;
}

/** A page with everything of the leader up to now, as a Scribe's write after reading `changes`. */
export function writePage(store: TopicStore, name: string, leaderId = "leader") {
  store.writePage(store.findByName("Acme", name)!.id, "## Where it stands\nUp to date.", Date.now(), { leaderId });
}
