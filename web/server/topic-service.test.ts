import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { BrowserIncomingMessage } from "./session-types.js";
import { TopicStore } from "./topic-store.js";
import { TopicService, type TopicSessionLike } from "./topic-service.js";

/**
 * The leaders' threads on disposable state: when each was last written in, read from the leaders'
 * saved messages. The assistant names a thread once it has activity, and a thread the user had read
 * becomes active again when the user writes there. (The store itself: topic-store.test.ts.)
 */

const NOW = Date.UTC(2026, 11, 21, 19, 0);
let root: string;
let store: TopicStore;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "leader-threads-"));
  store = new TopicStore(root, () => NOW);
  await store.load();
});

afterEach(async () => {
  // Saves run in the background; let them finish before the folder goes.
  await store.flush();
  await rm(root, { recursive: true, force: true });
});

function setup() {
  const leader: TopicSessionLike = { id: "leader", messageHistory: [], state: {} };
  const worker: TopicSessionLike = { id: "worker", messageHistory: [], state: {} };
  const sessions = new Map([
    ["leader", leader],
    ["worker", worker],
  ]);
  const service = new TopicService(store, {
    getSession: (id) => sessions.get(id),
    isLeader: (id) => id === "leader",
    now: () => NOW,
  });
  // The first save reads nothing older: past messages are not news.
  service.sessionSaved("leader");
  return { service, leader, worker };
}

function written(type: "user" | "leader", threadKey: string, at: number): BrowserIncomingMessage {
  return type === "user"
    ? ({
        type: "user_message",
        content: "Is the sidebar faster now?",
        timestamp: at,
        threadRefs: [{ threadKey, questId: threadKey, source: "explicit", attachedAt: at }],
      } as unknown as BrowserIncomingMessage)
    : ({
        type: "assistant",
        message: { id: `a${at}`, role: "assistant", content: [{ type: "text", text: "Proposal" }] },
        parent_tool_use_id: null,
        threadKey,
        timestamp: at,
      } as unknown as BrowserIncomingMessage);
}

describe("leader threads", () => {
  it("counts the user's and the leader's messages in a thread as its activity, and only a leader's", () => {
    // The leader writes first in a thread it opened, so the thread must not read "not sent".
    const { service, leader, worker } = setup();
    const opened = store.startThread({
      space: "Acme",
      name: "Faster eval sweeps",
      leaderId: "leader",
      startedBy: "leader",
    });
    leader.messageHistory.push(written("leader", opened.key, NOW + 3000));
    service.sessionSaved("leader");
    expect(store.threadsOf("leader")[0]).toMatchObject({ key: opened.key, activityAt: NOW + 3000 });
    expect(store.threadsOf("leader")[0]?.empty).toBeUndefined();

    leader.messageHistory.push(written("user", opened.key, NOW + 5000));
    service.sessionSaved("leader");
    expect(store.threadsOf("leader")[0]?.activityAt).toBe(NOW + 5000);

    // Other sessions have no threads: their messages are not read.
    worker.messageHistory.push(written("user", opened.key, NOW + 9000));
    service.sessionSaved("worker");
    expect(store.threadsOf("leader")[0]?.activityAt).toBe(NOW + 5000);
  });

  it("makes a thread the user had read active again when the user writes there, not when the leader does", () => {
    const { service, leader } = setup();
    const thread = store.startThread({ space: "Acme", name: "Sidebar speed", leaderId: "leader" });
    leader.messageHistory.push(written("user", thread.key, NOW + 1000));
    service.sessionSaved("leader");
    store.settleThread(thread.key);
    expect(store.threadsOf("leader")[0]?.settledAt).toBeDefined();

    leader.messageHistory.push(written("leader", thread.key, NOW + 2000));
    service.sessionSaved("leader");
    expect(store.threadsOf("leader")[0]?.settledAt).toBeDefined();

    leader.messageHistory.push(written("user", thread.key, NOW + 3000));
    service.sessionSaved("leader");
    expect(store.threadsOf("leader")[0]?.settledAt).toBeUndefined();
  });
});
