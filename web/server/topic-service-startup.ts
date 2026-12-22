import { topicHandle } from "../shared/topic-thread-key.js";
import { homedir } from "node:os";
import { join } from "node:path";
import type { CliLauncher } from "./cli-launcher.js";
import type { WsBridge } from "./ws-bridge.js";
import { listQuests } from "./quest-store.js";
import { addSessionSaveListener } from "./artifact-library.js";
import { setTopicService } from "./routes/topics.js";
import { TopicService, type TopicLeaderInfo, type TopicSessionLike } from "./topic-service.js";
import { TopicStore } from "./topic-store.js";
import { setTopicViewSource } from "./topic-views.js";
import { machineFor } from "./remote-host/session-machine.js";

/** How long a burst of thread changes is gathered into one notice to the browsers. */
const THREAD_NOTICE_DELAY_MS = 300;

/**
 * Starts the Library's topics and the leaders' threads: loads the store beside the artifact library
 * and reads saved sessions of leaders.
 */
export async function startLibraryTopics(input: {
  serverId: string;
  wsBridge: WsBridge;
  launcher: CliLauncher;
  sessionName: (sessionId: string) => string | undefined;
}): Promise<TopicService> {
  const { wsBridge, launcher } = input;
  const leaderInfo = (sessionId: string): TopicLeaderInfo | undefined => {
    const info = launcher.getSession(sessionId);
    if (!info) return undefined;
    return {
      sessionId,
      sessionNum: launcher.getSessionNum(sessionId) ?? null,
      name: input.sessionName(sessionId) || sessionId.slice(0, 8),
      space: info.memorySessionSpaceSlug ?? launcher.getMemorySessionSpaceSlug(),
      isOrchestrator: info.isOrchestrator === true,
      archived: info.archived === true,
    };
  };
  /** The machine a leader runs on, and how a home-relative path there reads. */
  const leaderMachine = (leaderId: string) => {
    const hostId = launcher.getSession(leaderId)?.hostId || undefined;
    const home = hostId ? launcher.remoteHosts?.links.homeDir(hostId) : homedir();
    return {
      machine: machineFor(hostId),
      expand: (path: string) => (path.startsWith("~/") && home ? `${home}${path.slice(1)}` : path),
    };
  };
  const service = new TopicService(new TopicStore(join(homedir(), ".companion", "library", input.serverId)), {
    getSession: (sessionId) => wsBridge.getSession(sessionId) as TopicSessionLike | undefined,
    getLeaderInfo: leaderInfo,
    listLeaders: () =>
      launcher
        .listSessions()
        .filter((session) => session.isOrchestrator)
        .flatMap((session) => leaderInfo(session.sessionId) ?? []),
    listQuests,
    leaderOf: (sessionId) => {
      const info = launcher.getSession(sessionId);
      if (!info) return undefined;
      return info.isOrchestrator ? sessionId : info.herdedBy;
    },
    broadcastChanged: () => {},
    // A page's images load from its leader's machine (a remote host's too), so they are checked there.
    fileModifiedAt: async (leaderId, path) => {
      const where = leaderMachine(leaderId);
      return (await where.machine.stat(where.expand(path)))?.mtimeMs ?? null;
    },
  });
  await service.store.load();
  // Open Threads menus reload a leader's threads when they change (a join, a rename),
  // instead of on their minute poll. Bursts (the leader's turn writing in a thread) send one notice.
  const threadNotices = new Map<string, ReturnType<typeof setTimeout>>();
  service.store.onThreadChange = (leaderId) => {
    if (threadNotices.has(leaderId)) return;
    threadNotices.set(
      leaderId,
      setTimeout(() => {
        threadNotices.delete(leaderId);
        wsBridge.broadcastGlobal({ type: "leader_threads_changed", leaderId });
      }, THREAD_NOTICE_DELAY_MS),
    );
  };
  setTopicService(service);
  // A thread folded into a quest or another thread no longer waits on its own.
  wsBridge.leaderWaits.threadPartOf = (threadKey) => service.threadPartOf(threadKey);
  // Topic conversations ask the store which quests a topic holds, live, so a quest moving to
  // another topic moves between their views at once.
  setTopicViewSource({
    topicOf: (handle) => {
      const topic = service.store.loaded ? service.store.resolveHandle(handle) : undefined;
      if (!topic) return null;
      return {
        id: topic.id,
        name: topic.name,
        ...(topic.thread
          ? {
              thread: {
                ...(topic.thread.startedFrom ? { startedFrom: topic.thread.startedFrom } : {}),
                ...(topic.thread.topicId ? { topicId: topic.thread.topicId } : {}),
                ...(topic.thread.quest ? { quest: topic.thread.quest } : {}),
                ...(topic.thread.joinedInto ? { joinedInto: topic.thread.joinedInto } : {}),
                ...(topic.thread.startedBy === "leader" ? { byLeader: true } : {}),
                ...(topic.thread.artifact ? { artifact: topic.thread.artifact } : {}),
              },
            }
          : {}),
      };
    },
    questsOf: (topicId) => (service.store.loaded ? service.store.questsOf(topicId) : []),
    handlesOf: (topicId) => (service.store.loaded ? service.store.handlesOf(topicId) : []),
    threadsUnder: (topicId) =>
      service.store.loaded ? service.store.threadsUnder(topicId).map((thread) => topicHandle(thread.id)) : [],
    threadsJoinedInto: (threadId) =>
      service.store.loaded ? service.store.threadsJoinedInto(threadId).map((thread) => topicHandle(thread.id)) : [],
    threadsOfQuest: (questId) =>
      service.store.loaded ? service.store.threadsOfQuest(questId).map((thread) => topicHandle(thread.id)) : [],
    topicOfQuest: (questId) => (service.store.loaded ? (service.store.topicOfQuest(questId)?.id ?? null) : null),
    listThreads: () => (service.store.loaded ? service.store.allThreads() : []),
  });
  addSessionSaveListener((sessionId) => service.sessionSaved(sessionId));
  return service;
}
