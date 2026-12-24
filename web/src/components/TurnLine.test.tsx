// @vitest-environment jsdom
/**
 * What a session is doing right now shows in one place at a time: under the newest message to it, or in the
 * corner chip while that message is out of view. These render both, as a feed does.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { TurnProgress } from "../../shared/message-progress.js";
import type { ActiveTurnRoute, ChatMessage, SessionState } from "../types.js";
import { useStore } from "../store.js";
import { rememberThreads } from "../utils/leader-threads.js";
import { TurnLine, TurnLinePlace } from "./TurnLine.js";
import { ElapsedTimer } from "./MessageFeedStatus.js";

const SID = "session";
const WORKER_LEADER = { sessionId: "188a55a7-7eb4-4ca0-a351-b8986242948f", sessionLabel: "#1 Leader" };

/** What the browser's IntersectionObserver would report; jsdom has none. */
let reportVisible: (heightPx: number) => void = () => {};

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: Array<{ intersectionRect: { height: number } }>) => void) {
        reportVisible = (height) => callback([{ intersectionRect: { height } }]);
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** The session's turn, running for 90 s in `route`. */
function running(progress: TurnProgress | null, route: ActiveTurnRoute = { threadKey: "q-1" }, session = {}) {
  useStore.setState({
    sessions: new Map([
      [SID, { session_id: SID, isOrchestrator: true, turn_progress: progress, ...session } as SessionState],
    ]),
    sdkSessions: [],
    quests: [],
    questTitlePreviews: new Map([["q-7", { questId: "q-7", title: "Phone panel" } as never]]),
    sessionStatus: new Map([[SID, progress ? "running" : "idle"]]),
    streamingStartedAt: new Map([[SID, Date.now() - 90_000]]),
    activeTurnRoutes: new Map([[SID, route]]),
    sessionStuck: new Map(),
  });
}

function message(id: string, secondsAgo: number, extra: Partial<ChatMessage> = {}): ChatMessage {
  return { id, role: "user", content: id, timestamp: Date.now() - secondsAgo * 1000, ...extra } as ChatMessage;
}

function renderFeed(messages: ChatMessage[], { threadKey = "q-1", isLeader = true, onSelectThread = vi.fn() } = {}) {
  render(
    <TurnLinePlace messages={messages} isLeader={isLeader}>
      {messages.map((item) => (
        <div key={item.id} data-testid={item.id}>
          <TurnLine sessionId={SID} message={item} threadKey={threadKey} onSelectThread={onSelectThread} />
        </div>
      ))}
      <ElapsedTimer sessionId={SID} variant="floating" currentThreadKey={threadKey} onSelectThread={onSelectThread} />
    </TurnLinePlace>,
  );
  return onSelectThread;
}

const chip = () => document.querySelector("[data-feed-activity-row]");

describe("TurnLine", () => {
  it("says under the message what the leader is doing about it, with the time since it was sent", () => {
    running({ step: "new-quest", messages: [{ messageId: "u2", step: "new-quest" }] });
    renderFeed([message("u1", 500), message("u2", 24)]);
    expect(screen.getByTestId("u2").textContent).toBe("Filing a quest24s");
    expect(screen.getByTestId("u1").textContent).toBe("");
    act(() => running(null));
    expect(screen.queryByTestId("turn-line")).toBeNull();
  });

  it("stays while the leader goes on working here after its first answer", () => {
    running({ step: "worker", messages: [] });
    renderFeed([message("u1", 60)]);
    expect(screen.getByTestId("turn-line").textContent).toBe("Starting a worker1m 0s");
  });

  it("counts from the turn's start under a message from before it", () => {
    running({ step: "check-workers", messages: [] });
    renderFeed([message("u1", 86_400)]);
    expect(screen.getByTestId("turn-line").textContent).toBe("Checking on the workers1m 30s");
  });

  it("says when the leader is busy in another thread, and goes there on a press", () => {
    running({ step: "worker", messages: [] }, { threadKey: "q-7", questId: "q-7" });
    const onSelectThread = renderFeed([message("u1", 300)]);
    expect(screen.getByTestId("turn-line").textContent).toBe("Busy in Phone panel· Starting a worker1m 30s›");
    fireEvent.click(screen.getByTestId("turn-line-go"));
    expect(onSelectThread).toHaveBeenCalledWith("q-7");
  });

  it("names the thread the leader finishes first while your message waits, without a clock", () => {
    running({
      step: "worker",
      messages: [{ messageId: "u1", step: "queued", behind: { threadKey: "q-7", questId: "q-7" } }],
    });
    renderFeed([message("u1", 24)]);
    expect(screen.getByTestId("turn-line").textContent).toBe("Up next, after Phone panel");
    expect(chip()).toBeNull();
  });

  it("shows in a worker under its leader's message, but not under what Takode sent it", () => {
    running({ step: "reading", messages: [] }, { threadKey: "main" }, { isOrchestrator: false });
    const timer = message("t1", 5, { agentSource: { sessionId: "timer:t1", sessionLabel: "Timer" } });
    renderFeed([message("w1", 600, { agentSource: WORKER_LEADER }), timer], { threadKey: "main", isLeader: false });
    expect(screen.getByTestId("w1").textContent).toBe("Reading what came in1m 30s");
    expect(screen.getByTestId("t1").textContent).toBe("");
  });

  it("keeps to your own message in a leader, not another leader's aside", () => {
    running({ step: "memory", messages: [] });
    renderFeed([message("u1", 60), message("peer", 10, { agentSource: WORKER_LEADER })]);
    expect(screen.getByTestId("u1").textContent).toContain("Checking memory notes");
    expect(screen.getByTestId("peer").textContent).toBe("");
  });
});

describe("the corner chip beside it", () => {
  it("shows only while the message is out of view", () => {
    running({ step: "thinking", messages: [{ messageId: "u1", step: "thinking" }] });
    renderFeed([message("u1", 24)]);
    // Before the browser has measured the line, the chip already stays away, so opening a conversation doesn't flash it.
    expect(chip()).toBeNull();
    act(() => reportVisible(0));
    expect(chip()?.textContent).toBe("Thinking it over24s");
    act(() => reportVisible(20));
    expect(chip()).toBeNull();
  });

  it("names just the other thread, where a press goes", () => {
    running({ step: "worker", messages: [] }, { threadKey: "topic:55badbba" });
    rememberThreads(SID, [
      { id: "55badbba-1111", key: "topic:55badbba", name: "Prod memory", leaderId: SID, createdAt: 1, activityAt: 1 },
    ]);
    // No message loaded to show it under.
    const onSelectThread = renderFeed([]);
    expect(chip()?.textContent).toBe("Busy in Prod memory1m 30s");
    fireEvent.click(screen.getByTestId("feed-active-thread-jump"));
    expect(onSelectThread).toHaveBeenCalledWith("topic:55badbba");
  });

  it("alone says what is wrong with a turn", () => {
    // It is where the user can relaunch a stuck session; the line under the message would contradict it.
    running({ step: "command", messages: [] });
    useStore.setState({ sessionStuck: new Map([[SID, true]]) });
    renderFeed([message("u1", 24)]);
    expect(screen.queryByTestId("turn-line")).toBeNull();
    expect(chip()?.textContent).toContain("Session may be stuck");
  });
});
