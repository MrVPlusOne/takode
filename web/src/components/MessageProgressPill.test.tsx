// @vitest-environment jsdom
import { act, render, screen } from "@testing-library/react";
import type { MessageProgress } from "../../shared/message-progress.js";
import type { SessionState } from "../types.js";
import { useStore } from "../store.js";
import { MessageProgressPill } from "./MessageProgressPill.js";
import { ElapsedTimer } from "./MessageFeedStatus.js";

const SID = "leader";

/** What the browser's IntersectionObserver would report; jsdom has none. */
let reportVisible: (heightPx: number) => void = () => {};

beforeEach(() => {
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
afterEach(() => vi.unstubAllGlobals());

function setProgress(progress: MessageProgress[] | null) {
  useStore.setState({
    sessions: new Map([
      [SID, { session_id: SID, isOrchestrator: true, leader_message_progress: progress } as SessionState],
    ]),
    sdkSessions: [],
    quests: [],
    questTitlePreviews: new Map([["q-7", { questId: "q-7", title: "Phone panel" } as never]]),
  });
}

const pill = (messageId: string) => (
  <MessageProgressPill sessionId={SID} messageId={messageId} sentAt={Date.now() - 24_000} threadKey="q-1" />
);

describe("MessageProgressPill", () => {
  it("shows under its own message what the leader is doing and for how long, and goes with it", () => {
    setProgress([{ messageId: "u1", step: "new-quest" }]);
    render(
      <>
        {pill("u1")}
        {pill("u2")}
      </>,
    );
    expect(screen.getAllByTestId("message-progress")).toHaveLength(1);
    expect(screen.getByTestId("message-progress").textContent).toBe("Filing a quest24s");
    act(() => setProgress(null));
    expect(screen.queryByTestId("message-progress")).toBeNull();
  });

  it("names the thread the leader finishes first, without a clock", () => {
    setProgress([{ messageId: "u1", step: "queued", behind: { threadKey: "q-7", questId: "q-7" } }]);
    render(pill("u1"));
    expect(screen.getByTestId("message-progress").textContent).toBe("Up next, after Phone panel");
  });

  it("takes the place of the corner chip's Active here while it is on screen", () => {
    // Both would say the same thing; scrolled away from the message, the chip is what is left.
    setProgress([{ messageId: "u1", step: "thinking" }]);
    useStore.setState({
      sessionStatus: new Map([[SID, "running"]]),
      streamingStartedAt: new Map([[SID, Date.now() - 24_000]]),
      activeTurnRoutes: new Map([[SID, { threadKey: "q-1" }]]),
    });
    render(
      <>
        {pill("u1")}
        <ElapsedTimer sessionId={SID} variant="floating" currentThreadKey="q-1" />
      </>,
    );
    expect(screen.getByText("Active here")).toBeTruthy();
    act(() => reportVisible(20));
    expect(screen.queryByText("Active here")).toBeNull();
    act(() => reportVisible(0));
    expect(screen.getByText("Active here")).toBeTruthy();
  });
});
