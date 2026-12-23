// @vitest-environment jsdom
/**
 * The user asks in one thread, the request moves to another, and the answer given there also shows in
 * the first. In full it read as the first thread's ending, so it folds to a note naming the other thread.
 * What still waits for the user (an open question, an unread answer) must never be folded away.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "../store.js";
import type { ChatMessage, SessionNotification } from "../types.js";
import { MovedMessage, MovedMessagesProvider } from "./MovedMessage.js";

vi.mock("../api.js", () => ({
  api: {
    getQuestTitles: vi.fn().mockResolvedValue({ quests: [], missingQuestIds: [] }),
    getSessionNotifications: vi.fn().mockResolvedValue([]),
  },
}));

const LEADER = "leader-1";
const ASKED = "q-1";
const TOOK_OVER = "q-2";
const REQUEST = { historyMessageId: "ask", userMessageId: "u5", content: "Could a team do it?" };

function answer(id: string, thread = TOOK_OVER, extra: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id,
    role: "assistant",
    content: "**Worth a small trial first.** The details follow.",
    timestamp: Date.now(),
    metadata: {
      leaderThreadRole: "answer",
      threadKey: thread,
      threadAnswer: { version: 2, answerUserMessageIds: ["u5"], observedHistoryLength: 3, authoredThreadKey: thread },
    },
    ...extra,
  } as ChatMessage;
}

const FULL = "The whole answer";
function show(messages: ChatMessage[], { view = ASKED, request = REQUEST as object } = {}) {
  return render(
    <MovedMessagesProvider messages={messages} sessionId={LEADER} currentThreadKey={view}>
      {messages.map((message) => (
        <MovedMessage
          key={message.id}
          message={message}
          referencedMessages={[request as typeof REQUEST]}
          sessionId={LEADER}
          currentThreadKey={view}
        >
          <p>{FULL}</p>
        </MovedMessage>
      ))}
    </MovedMessagesProvider>,
  );
}

function notify(notification: Partial<SessionNotification>) {
  useStore.setState({
    sessionNotifications: new Map([
      [LEADER, [{ id: "n-1", timestamp: 1, done: false, messageId: "a1", threadKey: TOOK_OVER, ...notification }]],
    ]) as never,
  });
}

beforeEach(() => {
  useStore.getState().reset();
  useStore.setState({ questTitlePreviews: new Map([["q-2", { questId: "q-2", title: "Team trial", version: 1 }]]) });
});

describe("MovedMessage", () => {
  it("folds an answer from the thread that took the request over to a note, which unfolds in place", () => {
    show([answer("a1")]);
    expect(screen.getByTestId("moved-message-thread")).toHaveTextContent("Continued in Team trial");
    expect(screen.getByTestId("moved-message")).toHaveTextContent("Worth a small trial first.");
    expect(screen.queryByText(FULL)).toBeNull();
    fireEvent.click(screen.getByTestId("moved-message-toggle"));
    expect(screen.getByText(FULL)).toBeVisible();
    fireEvent.click(screen.getByTestId("moved-message-toggle"));
    expect(screen.queryByText(FULL)).toBeNull();
  });

  it("keeps an open question in full, also once it is answered while on screen, and folds it on the next visit", () => {
    const question = answer("a1", TOOK_OVER, {
      notification: { id: "n-1", category: "needs-input", timestamp: 1, summary: "Run the trial?" },
    });
    notify({ category: "needs-input", summary: "Run the trial?" });
    const view = show([question]);
    expect(screen.getByText(FULL)).toBeVisible();
    expect(screen.getByTestId("moved-message")).toHaveTextContent("Your turn: Run the trial?");
    act(() => notify({ category: "needs-input", summary: "Run the trial?", done: true }));
    expect(screen.getByText(FULL)).toBeVisible();
    view.unmount();
    show([question]);
    expect(screen.queryByText(FULL)).toBeNull();
    expect(screen.getByTestId("moved-message")).toHaveTextContent("Answered: Run the trial?");
  });

  it("keeps an unread answer in full until it was read", () => {
    notify({ category: "review", unreadReason: "answer", summary: "Answer" });
    show([answer("a1")]);
    expect(screen.getByText(FULL)).toBeVisible();
  });

  it("leaves other answers alone: this thread's own, one written in Main, and one whose request is from elsewhere", () => {
    const cases = [
      () => show([answer("a1", ASKED)]),
      () => show([answer("a1", "main")]),
      () => show([answer("a1")], { request: { ...REQUEST, homeThreadKey: "q-9" } }),
      () => show([answer("a1")], { view: "all" }),
    ];
    for (const render of cases) {
      const view = render();
      expect(screen.getByText(FULL)).toBeVisible();
      expect(screen.queryByTestId("moved-message")).toBeNull();
      view.unmount();
    }
  });
});
