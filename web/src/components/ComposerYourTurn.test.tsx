// @vitest-environment jsdom
// The message box's top line: one line however much is open. Open questions share it, only while
// their own cards are off screen, and answering one never mixes with writing a message; the thread's
// Your turn mark waits for them.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEADER_THREAD_TABS_PROJECTION } from "../../shared/leader-thread-tabs-projection.js";
import { syncedProjectionEntryId } from "../../shared/synced-projection.js";
import type { AttentionLabel, AttentionTriage } from "../../shared/attention-triage.js";
import type { LeaderThreadStatus } from "../../shared/thread-status-marker.js";
import type { YourTurnMark } from "../../shared/your-turn.js";
import { useStore } from "../store.js";
import type { SessionNotification } from "../types.js";
import { ComposerMinimizer } from "./ComposerMinimizer.js";
import { ComposerTopLine, ComposerYourTurn } from "./ComposerYourTurn.js";
import { useOfferWayBack } from "./feed-way-back.js";
import { YourTurnAtResult } from "./YourTurnAtResult.js";
import { NotificationMarker } from "./NotificationMarker.js";

function question(id: string, summary: string, rest: Partial<SessionNotification> = {}): SessionNotification {
  return {
    id,
    category: "needs-input",
    summary,
    timestamp: 1,
    messageId: null,
    threadKey: "q-1",
    questId: "q-1",
    done: false,
    questions: [{ prompt: summary, suggestedAnswers: ["Yes", "No"] }],
    ...rest,
  };
}

const MARK: YourTurnMark = { note: "Decide whether to buy the scanner", setAt: Date.now() - 3_600_000 };

/** The leader's tab projection with the thread's open mark, as the server syncs it. */
function setMark(mark: YourTurnMark | null, triage: Record<string, AttentionTriage> = {}) {
  const entryId = syncedProjectionEntryId(LEADER_THREAD_TABS_PROJECTION, "s1");
  const value = {
    currentQuestStateVersion: 1,
    tabState: null,
    tabs: [],
    mainAttention: { needsInput: false, mutedNeedsInput: false, reviewUnread: false, updatedAt: 0, changedAt: 0 },
    threadStatuses: {},
    activePhaseSummary: [],
    yourTurn: mark ? { "q-1": mark } : {},
    triage,
  };
  useStore.setState({
    sdkSessions: [{ sessionId: "s1", state: "connected", cwd: "/", createdAt: 1, isOrchestrator: true }],
    syncedProjectionKeys: new Set([entryId]),
    syncedProjectionValues: new Map([[entryId, value]]),
  });
}

function ask(...questions: SessionNotification[]) {
  useStore.setState({ sessionNotifications: new Map([["s1", questions]]) });
}

/** Puts this many pixels of a question's card in the conversation on screen. */
let cards: Map<string, (pixels: number) => void>;
const showCard = (id: string, pixels: number) => act(() => cards.get(id)!(pixels));

beforeEach(() => {
  vi.useFakeTimers();
  cards = new Map();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private callback: (entries: unknown[]) => void) {}
      observe(node: HTMLElement) {
        const id = node.dataset.notificationId;
        if (!id || node.closest(".composer-boundary")) return;
        const previous = cards.get(id);
        cards.set(id, (height) => {
          previous?.(height);
          this.callback([{ isIntersecting: height > 0, intersectionRect: { height } }]);
        });
      }
      disconnect() {}
    },
  );
  setMark(null);
  ask(question("n-1", "Which ending?"));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useStore.setState({ threadStatuses: new Map() });
});

function Chat({ threadKey = "q-1" }: { threadKey?: string }) {
  const [expanded, setExpanded] = useState(false);
  const questions = useStore((s) => s.sessionNotifications.get("s1") ?? []);
  return (
    <>
      {questions.map((n) => (
        <NotificationMarker
          key={n.id}
          category="needs-input"
          sessionId="s1"
          notificationId={n.id}
          currentThreadKey="q-1"
        />
      ))}
      <ComposerMinimizer destination="s1:q-1" expanded={expanded} onExpandedChange={setExpanded}>
        <ComposerTopLine sessionId="s1" threadKey={threadKey} onExpandBox={setExpanded} />
        <textarea aria-label="Message" />
      </ComposerMinimizer>
    </>
  );
}

const line = () => screen.queryByTestId("composer-question");
const wait = () => act(() => vi.advanceTimersByTime(300));
const lines = () => document.querySelectorAll("[data-composer-top-line]").length;
const boxExpanded = () => screen.getByTestId("composer-minimizer").dataset.collapsed === "false";
const answerField = () =>
  line()?.querySelector<HTMLElement>("textarea, [contenteditable]:not([contenteditable=false])") ?? null;

describe("an open question on the message box's top line", () => {
  it("shows only once the question's card has been off screen for a moment, and folds when it returns", () => {
    render(<Chat />);
    showCard("n-1", 200);
    wait();
    expect(line()).toBeNull();
    // Only an edge of the card is left: too little to read.
    showCard("n-1", 10);
    expect(line()).toBeNull();
    wait();
    expect(line()).toHaveTextContent("Which ending?");
    fireEvent.click(screen.getByTestId("composer-question-open"));
    expect(answerField()).not.toBeNull();
    showCard("n-1", 200);
    expect(line()).toBeNull();
  });

  it("takes an answer without expanding the box, and stays while the answer is being typed", () => {
    render(<Chat />);
    wait();
    fireEvent.click(screen.getByTestId("composer-question-open"));
    const field = answerField()!;
    // A cancelled press would leave the field without focus.
    expect(fireEvent.mouseDown(field)).toBe(true);
    act(() => field.focus());
    expect(boxExpanded()).toBe(false);
    showCard("n-1", 200);
    expect(answerField()).toBe(field);
  });

  // Together they would fill the screen: a long draft and an unfolded question took over half of it.
  it("shows either the unfolded question or the expanded box, never both", () => {
    render(<Chat />);
    wait();
    act(() => screen.getByLabelText("Message").focus());
    expect(boxExpanded()).toBe(true);
    fireEvent.click(screen.getByTestId("composer-question-open"));
    expect(boxExpanded()).toBe(false);
    expect(answerField()).not.toBeNull();
    act(() => screen.getByLabelText("Message").focus());
    expect(boxExpanded()).toBe(true);
    expect(answerField()).toBeNull();
    expect(line()).toHaveTextContent("Which ending?");
  });
});

// The user, choosing this place: several questions in one conversation must not stack into banners
// that make the message box grow over what they are reading.
describe("going to the question from the line, and back", () => {
  /** The conversation above the box: the reader follows its latest until a jump takes them away. */
  const following = { current: true };
  const scrollToLatest = vi.fn();
  function Feed({ messages = [] }: { messages?: { id: string; top: number }[] }) {
    const scroller = useRef<HTMLDivElement>(null);
    useOfferWayBack({
      sessionId: "s1",
      threadKey: "q-1",
      containerRef: scroller,
      followingRef: following,
      onUserNavigationIntent: () => {},
      scrollToLatest,
    });
    // jsdom lays nothing out: a feed 600 px high, 100 px down the page, with its messages where given.
    const at = (top: number, height: number) => (node: HTMLElement | null) => {
      if (node) node.getBoundingClientRect = () => ({ top, bottom: top + height, height }) as DOMRect;
    };
    return (
      <div
        ref={(node) => {
          scroller.current = node;
          at(100, 600)(node);
        }}
        style={{ height: 600 }}
        data-testid="feed"
      >
        {messages.map(({ id, top }) => (
          <div key={id} ref={at(100 + top, 300)} data-message-id={id} />
        ))}
      </div>
    );
  }
  /** The feed scrolled, following its latest or not. */
  const scrolled = (atLatest: boolean) => {
    following.current = atLatest;
    act(() => {
      fireEvent.scroll(screen.getByTestId("feed"));
      vi.advanceTimersByTime(50);
    });
  };
  const chat = () =>
    render(
      <>
        <Feed />
        <Chat />
      </>,
    );
  const back = () => screen.queryByTestId("composer-way-back");
  beforeEach(() => {
    following.current = true;
    scrollToLatest.mockClear();
    window.location.hash = "";
  });

  // Unfolding the question at the box was often not enough to answer it: what it is about is explained in
  // the conversation around it. So the line's main press goes there, and the same press comes back.
  it("takes the user to the question's message, then back to where they were reading", () => {
    ask(question("n-1", "Which ending?", { messageId: "m-ending" }));
    chat();
    wait();
    fireEvent.click(screen.getByTestId("composer-question-go"));
    expect(decodeURIComponent(window.location.hash)).toContain("/msg/m-ending");
    expect(useStore.getState().scrollToMessageId.get("s1")).toBe("m-ending");
    // On the way and there, with its card in view, the line stays, with Back where Go to was.
    expect(back()).toHaveTextContent("Back");
    scrolled(false);
    showCard("n-1", 200);
    wait();
    expect(line()).toHaveTextContent("Which ending?");
    expect(screen.queryByTestId("composer-question-open")).toBeNull();
    fireEvent.click(back()!);
    expect(scrollToLatest).toHaveBeenCalledTimes(1);
    expect(line()).toBeNull();
  });

  it("brings a reader who was further up back to the same message at the same height", () => {
    following.current = false;
    ask(question("n-1", "Which ending?", { messageId: "m-ending" }));
    // The row nearest the middle only stands in for a question asked elsewhere: there is no message to go to.
    render(
      <>
        <Feed
          messages={[
            { id: "m-1", top: -120 },
            { id: "attention-ledger:notification:n-9", top: 200 },
          ]}
        />
        <Chat />
      </>,
    );
    wait();
    fireEvent.click(screen.getByTestId("composer-question-go"));
    fireEvent.click(back()!);
    expect(scrollToLatest).not.toHaveBeenCalled();
    expect(useStore.getState().scrollToMessageId.get("s1")).toBe("m-1");
    expect(useStore.getState().scrollToMessageLanding.get("s1")).toEqual({
      messageId: "m-1",
      landing: { offsetTop: -120 },
    });
  });

  it("goes to the question it shows, folding it, and keeps the way back through a second one", () => {
    ask(
      question("n-1", "Which ending?", { messageId: "m-ending" }),
      question("n-2", "Ship it?", { messageId: "m-ship" }),
    );
    chat();
    wait();
    fireEvent.click(screen.getByTestId("composer-question-next"));
    fireEvent.click(screen.getByTestId("composer-question-open"));
    fireEvent.click(screen.getByTestId("composer-question-go"));
    expect(useStore.getState().scrollToMessageId.get("s1")).toBe("m-ship");
    expect(screen.queryByTestId("composer-question-card")).toBeNull();
    scrolled(false);
    showCard("n-2", 200);
    wait();
    // Read past it: the line is about the question again, and the way back stays.
    act(() => vi.advanceTimersByTime(1000));
    showCard("n-2", 0);
    wait();
    expect(line()).toHaveTextContent("Go to");
    expect(back()).toHaveTextContent("Back");
    showCard("n-2", 200);
    // The other question is one press further; Back still leads to where the user was reading at first.
    fireEvent.click(screen.getByTestId("composer-question-next"));
    expect(line()).toHaveTextContent("Which ending?");
    fireEvent.click(screen.getByTestId("composer-question-go"));
    expect(useStore.getState().scrollToMessageId.get("s1")).toBe("m-ending");
    fireEvent.click(back()!);
    expect(scrollToLatest).toHaveBeenCalledTimes(1);
  });

  it("goes to the result a Your turn step is about, and back, in the same way", () => {
    ask();
    setMark({ ...MARK, messageId: "m-scanner" });
    chat();
    fireEvent.click(screen.getByTestId("composer-your-turn-go"));
    expect(useStore.getState().scrollToMessageId.get("s1")).toBe("m-scanner");
    expect(screen.queryByTestId("composer-your-turn-go")).toBeNull();
    fireEvent.click(back()!);
    expect(scrollToLatest).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("composer-your-turn-go")).toBeInTheDocument();
  });

  it("offers only the way back once the question is answered, and nothing once the user is back by themselves", () => {
    chat();
    wait();
    fireEvent.click(screen.getByTestId("composer-question-go"));
    scrolled(false);
    act(() => ask(question("n-1", "Which ending?", { done: true })));
    expect(screen.getByTestId("composer-way-back-line")).toBeInTheDocument();
    expect(lines()).toBe(1);
    scrolled(true);
    expect(lines()).toBe(0);
  });
});

describe("several open questions and a mark", () => {
  const three = () => [question("n-1", "Which ending?"), question("n-2", "Which voice?"), question("n-3", "Ship it?")];

  it("share one line with a count, which the arrow steps through, folded or unfolded", () => {
    ask(...three());
    setMark(MARK);
    render(<Chat />);
    wait();
    expect(lines()).toBe(1);
    expect(line()).toHaveTextContent("Question 1 of 3 · Which ending?");
    fireEvent.click(screen.getByTestId("composer-question-next"));
    expect(line()).toHaveTextContent("Question 2 of 3 · Which voice?");
    fireEvent.click(screen.getByTestId("composer-question-open"));
    fireEvent.click(screen.getByTestId("composer-question-next"));
    expect(line()).toHaveTextContent("Question 3 of 3");
    expect(screen.getAllByTestId("composer-question-card")).toHaveLength(1);
    expect(screen.getByTestId("composer-question-card")).toHaveTextContent("Ship it?");
    fireEvent.click(screen.getByTestId("composer-question-next"));
    expect(screen.getByTestId("composer-question-card")).toHaveTextContent("Which ending?");
    expect(lines()).toBe(1);
  });

  it("count only the questions whose cards are off screen", () => {
    ask(...three());
    render(<Chat />);
    wait();
    showCard("n-3", 200);
    expect(line()).toHaveTextContent("Question 1 of 2 · Which ending?");
    showCard("n-1", 200);
    expect(line()).toHaveTextContent("Question · Which voice?");
    expect(screen.queryByTestId("composer-question-next")).toBeNull();
  });

  it("move on to the next question, folded, once one is answered, then to the mark", () => {
    const [first, second] = three();
    ask(first!, second!);
    setMark(MARK);
    render(<Chat />);
    wait();
    fireEvent.click(screen.getByTestId("composer-question-open"));
    act(() => ask({ ...first!, done: true }, second!));
    wait();
    expect(line()).toHaveTextContent("Question · Which voice?");
    expect(screen.queryByTestId("composer-question-card")).toBeNull();
    act(() => ask({ ...first!, done: true }, { ...second!, done: true }));
    expect(line()).toBeNull();
    expect(screen.getByTestId("composer-your-turn")).toHaveTextContent(MARK.note);
    expect(lines()).toBe(1);
  });

  it("leave out a question the user put off", () => {
    ask(question("n-1", "Which ending?", { muted: true, snoozedUntil: Date.now() + 3_600_000 }));
    setMark(MARK);
    render(<Chat />);
    wait();
    expect(line()).toBeNull();
    expect(screen.getByTestId("composer-your-turn")).toBeInTheDocument();
    // Later on its card: quiet here as everywhere, until the server says it is back.
    act(() => ask(question("n-1", "Which ending?", { later: true })));
    expect(line()).toBeNull();
    expect(screen.getByTestId("composer-your-turn")).toBeInTheDocument();
  });
});

describe("the thread's Your turn mark on the line", () => {
  beforeEach(() => {
    vi.useRealTimers();
    ask();
  });
  const yourTurn = (mark: YourTurnMark = MARK) =>
    render(<ComposerYourTurn sessionId="s1" threadKey="q-1" mark={mark} />);
  const doneRequest = [
    "/api/sessions/s1/your-turn/done",
    expect.objectContaining({ body: JSON.stringify({ threadKey: "q-1" }) }),
  ];
  const stubFetch = () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };

  // The list said it was the user's turn, and the thread it opened said nothing, because its leader had
  // marked it Waiting for other work (Dec 22). Both follow the list's rule now.
  it("shows the step in a Waiting thread when the list does, and at the result that asks for it", () => {
    ask();
    const waiting = { kind: "waiting", threadKey: "q-1" } as LeaderThreadStatus;
    const label = { effort: "errand", waits: "next", step: "Accept the invitation", at: Date.now() } as AttentionLabel;
    const show = (triage: AttentionTriage) => {
      setMark({ ...MARK, messageId: "m-9" }, { "q-1": triage });
      useStore.setState({
        assistantOrderEnabled: true,
        threadStatuses: new Map([["s1", new Map([["q-1", waiting]])]]),
      });
    };
    try {
      show({ working: true, label });
      render(
        <>
          <YourTurnAtResult sessionId="s1" messageId="m-9" />
          <YourTurnAtResult sessionId="s1" messageId="m-8" />
          <Chat />
        </>,
      );
      // Its step waits for that work: nothing to do yet, here or in the list.
      expect(screen.queryByTestId("composer-your-turn")).toBeNull();
      expect(screen.queryByTestId("your-turn-at-result")).toBeNull();
      act(() => show({ working: true, label: { ...label, waits: "person", who: "Omar" } }));
      const words = "Your turn · Omar is waiting · Accept the invitation";
      expect(screen.getByTestId("composer-your-turn-open")).toHaveTextContent(words);
      expect(screen.getByTestId("your-turn-at-result")).toHaveTextContent(/Omar is waiting\s*· Accept the invitation/);
      expect(screen.getByTestId("composer-your-turn-go")).toBeInTheDocument();
    } finally {
      useStore.setState({ assistantOrderEnabled: false });
    }
  });

  it("stays hidden while the thread is waiting on work, and in All Threads", () => {
    setMark(MARK);
    const waiting = { kind: "waiting", threadKey: "q-1" } as LeaderThreadStatus;
    useStore.setState({ threadStatuses: new Map([["s1", new Map([["q-1", waiting]])]]) });
    const view = render(<Chat />);
    expect(lines()).toBe(0);
    act(() => useStore.setState({ threadStatuses: new Map() }));
    expect(lines()).toBe(1);
    view.unmount();
    render(<Chat threadKey="all" />);
    expect(lines()).toBe(0);
  });

  it("ends with Dismiss on the line or in its menu, which has the note in full", async () => {
    const fetchMock = stubFetch();
    yourTurn();
    fireEvent.click(screen.getByTestId("composer-your-turn-dismiss"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(...doneRequest));
    fetchMock.mockClear();
    fireEvent.click(screen.getByRole("button", { name: `Your turn: ${MARK.note}` }));
    expect(screen.getByTestId("composer-your-turn-menu-note")).toHaveTextContent("Your turn · waiting 1h");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(...doneRequest));
  });

  // Once work went on in the thread, the message that asks can be far up. A mark without one (set
  // before marks kept it) offers nothing.
  it("offers the message that asks in its menu", () => {
    const { unmount } = yourTurn();
    fireEvent.click(screen.getByTestId("composer-your-turn-open"));
    expect(screen.queryByRole("button", { name: "Show the message that asks" })).not.toBeInTheDocument();
    unmount();
    yourTurn({ ...MARK, messageId: "msg-ask" });
    fireEvent.click(screen.getByTestId("composer-your-turn-open"));
    fireEvent.click(screen.getByRole("button", { name: "Show the message that asks" }));
    expect(decodeURIComponent(window.location.hash)).toContain("msg-ask");
  });

  it("says when a snoozed mark comes back instead of offering Dismiss", () => {
    yourTurn({ ...MARK, snoozedUntil: Date.now() + 3_600_000 });
    expect(screen.queryByTestId("composer-your-turn-dismiss")).not.toBeInTheDocument();
    expect(screen.getByTestId("composer-your-turn")).toHaveTextContent(/back /);
  });

  // The line says what the thread's row says: an optional step is Optional and one put off is Later,
  // in the assistant's current words for the step (Dec 22: a row under To read beside a chip saying
  // Your turn about something optional confused the user).
  it("names the thread as its row in the assistant order does", () => {
    const at = MARK.setAt + 1000;
    const show = (triage: object) => {
      const [[entryId, value]] = [...useStore.getState().syncedProjectionValues] as [[string, object]];
      useStore.setState({
        assistantOrderEnabled: true,
        syncedProjectionValues: new Map([[entryId, { ...value, triage: { "q-1": triage } }]]) as never,
      });
    };
    const label = { effort: "quick", waits: "none", step: "Say yes to order the scanner", at };
    try {
      show({ label });
      yourTurn();
      const shown = () => screen.getByTestId("composer-your-turn-open");
      expect(shown()).toHaveTextContent("Optional · Say yes to order the scanner");
      expect(shown().title).toMatch(/nothing is held up/);
      act(() => show({ label: { ...label, waits: "next" } }));
      expect(shown()).toHaveTextContent("Your turn · Say yes to order the scanner");
      // A phone hides Later, so its menu puts the step off; the line then says so there too.
      expect(screen.getByRole("button", { name: "Later" }).closest(".hidden")).not.toBeNull();
      act(() => show({ label, notNowAt: at + 1000 }));
      expect(shown()).toHaveTextContent("Later · Say yes to order the scanner");
      expect(screen.getByRole("button", { name: "Bring back" }).closest(".hidden")).toBeNull();
      // Marked again since its label: the mark's note is the newer ask.
      act(() => show({ label: { ...label, waits: "next", at: MARK.setAt - 1000 } }));
      expect(shown()).toHaveTextContent(`Your turn · ${MARK.note}`);
    } finally {
      useStore.setState({ assistantOrderEnabled: false });
    }
  });

  it("shows evidence an agent saw that it looks done, beside Dismiss", () => {
    const evidence = "Sam in #evals: after talking it over with you, the scanner is ordered";
    yourTurn({ ...MARK, looksDone: evidence });
    expect(screen.getByTestId("your-turn-looks-done")).toHaveTextContent(`Looks done: ${evidence}`);
    expect(screen.getByTestId("composer-your-turn-dismiss")).toBeInTheDocument();
  });
});
