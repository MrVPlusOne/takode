// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionNotification } from "../types.js";

const getSessionNotifications = vi.hoisted(() => vi.fn());
const markSessionRead = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
vi.mock("../api.js", () => ({ api: { getSessionNotifications, markSessionRead } }));
vi.mock("../components/NotifyMe.js", () => ({ openNotifyMeEntry: vi.fn() }));

import { useStore } from "../store.js";
import { openAttentionItem } from "./useAttentionNavigator.js";

function review(id: string, timestamp: number, messageId: string | null, threadKey = "q-1"): SessionNotification {
  return { id, category: "review", summary: "Answer", timestamp, messageId, threadKey, done: false };
}

/** A finished quest's unread result. Like the server's, it names the leader's last message before completion. */
function questComplete(id: string, timestamp: number, messageId: string): SessionNotification {
  return { ...review(id, timestamp, messageId), summary: "q-1 ready for review", unreadReason: "quest-complete" };
}

const UNREAD_Q1 = {
  kind: "unread" as const,
  key: "unread:leader:q-1",
  sessionId: "leader",
  threadKey: "q-1",
  label: "q-1",
  timestamp: 30,
};

// Opening an unread thread from the attention list, Next or the feed chip lands on the first
// result the user hasn't read, not the newest one or wherever the thread was left.
describe("openAttentionItem on an unread thread", () => {
  beforeEach(() => {
    window.location.hash = "#/session/other";
    getSessionNotifications.mockReset();
    useStore.getState().reset();
    useStore.setState({ sdkSessions: [{ sessionId: "leader", archived: false } as never] });
  });

  it("opens at the oldest unread result in that thread", () => {
    useStore
      .getState()
      .setSessionNotifications("leader", [
        review("n-2", 20, "m-second"),
        review("n-1", 10, "m-first"),
        review("n-main", 5, "m-main", "main"),
        { ...review("n-0", 1, "m-read"), done: true },
      ]);

    openAttentionItem(UNREAD_Q1, useStore.getState().sdkSessions);

    expect(window.location.hash).toBe("#/session/leader/msg/m-first?thread=q-1");
    expect(getSessionNotifications).not.toHaveBeenCalled();
  });

  it("opens at the leader's answer, not at the commentary a finished quest's result names", () => {
    // The reported case: the quest completed after the leader's commentary "Final Memory is
    // done...", then the leader answered below the Quest complete card. Opening the thread
    // landed on that commentary, which the quest-complete result names as its message.
    useStore
      .getState()
      .setSessionNotifications("leader", [
        questComplete("n-939", 10, "m-commentary"),
        { ...review("n-941", 20, "m-answer"), unreadReason: "answer" },
      ]);

    openAttentionItem(UNREAD_Q1, useStore.getState().sdkSessions);

    expect(window.location.hash).toBe("#/session/leader/msg/m-answer?thread=q-1");
    expect(useStore.getState().scrollToMessageLanding.get("leader")).toBeUndefined();
  });

  it("opens a finished quest's only unread result on its Quest complete card", () => {
    useStore.getState().setSessionNotifications("leader", [questComplete("n-939", 10, "m-commentary")]);

    openAttentionItem(UNREAD_Q1, useStore.getState().sdkSessions);

    // The message still loads the right part of the thread; the feed lands on the card near it.
    expect(window.location.hash).toBe("#/session/leader/msg/m-commentary?thread=q-1");
    const landsOnCard = { messageId: "m-commentary", landing: "quest-completion" };
    expect(useStore.getState().scrollToMessageLanding.get("leader")).toEqual(landsOnCard);
    // The route's own scroll request for the same message keeps the landing...
    useStore.getState().requestScrollToMessage("leader", "m-commentary");
    expect(useStore.getState().scrollToMessageLanding.get("leader")).toEqual(landsOnCard);
    // ...and a jump to any other message ends it.
    useStore.getState().requestScrollToMessage("leader", "m-other");
    expect(useStore.getState().scrollToMessageLanding.get("leader")).toBeUndefined();
  });

  it("opens the thread at once and moves to the first unread result once it loads", async () => {
    // This browser hasn't loaded that session's notifications: no waiting before the thread opens.
    let resolve!: (notifications: SessionNotification[]) => void;
    getSessionNotifications.mockReturnValue(new Promise((done) => (resolve = done)));

    openAttentionItem(UNREAD_Q1, useStore.getState().sdkSessions);
    expect(window.location.hash).toBe("#/session/leader?thread=q-1");
    // Only the results the browser would list: ones already read don't count as unread.
    expect(getSessionNotifications).toHaveBeenCalledWith("leader", { visible: true });

    const historyLength = history.length;
    resolve([review("n-2", 20, "m-second"), review("n-1", 10, "m-first")]);
    await vi.waitFor(() => expect(window.location.hash).toBe("#/session/leader/msg/m-first?thread=q-1"));
    // Replaced in place, so Back doesn't return to the bare thread first.
    expect(history.length).toBe(historyLength);
  });

  it("does not pull the user back after they moved on before the notifications loaded", async () => {
    let resolve!: (notifications: SessionNotification[]) => void;
    getSessionNotifications.mockReturnValue(new Promise((done) => (resolve = done)));

    openAttentionItem(UNREAD_Q1, useStore.getState().sdkSessions);
    window.location.hash = "#/session/leader?thread=q-2";
    resolve([review("n-1", 10, "m-first")]);
    await new Promise((done) => setTimeout(done, 0));

    expect(window.location.hash).toBe("#/session/leader?thread=q-2");
  });
});

describe("openAttentionItem on a leader itself", () => {
  // Such a row says why the leader is listed, and opens where that is.
  const leaderItem = (leaderMark: "error" | "marked-unread") => ({
    kind: "unread" as const,
    key: "unread:leader:",
    sessionId: "leader",
    threadKey: null,
    label: "Batch",
    timestamp: 30,
    leaderMark,
  });
  beforeEach(() => {
    window.location.hash = "#/session/other";
    markSessionRead.mockClear();
    useStore.getState().reset();
    useStore.setState({ sdkSessions: [{ sessionId: "leader", archived: false, isOrchestrator: true } as never] });
  });

  it("opens an error in the leader log, whichever thread it happened in", () => {
    openAttentionItem(leaderItem("error"), useStore.getState().sdkSessions);
    expect(window.location.hash).toBe("#/session/leader?thread=all");
    expect(markSessionRead).toHaveBeenCalledWith("leader", { mode: "session-view" });
  });

  it("opens a leader the user marked unread as choosing it in the sidebar does", () => {
    openAttentionItem(leaderItem("marked-unread"), useStore.getState().sdkSessions);
    expect(window.location.hash).toBe("#/session/leader");
  });
});
