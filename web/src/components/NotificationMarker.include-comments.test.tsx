// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationAnnotation } from "../../shared/conversation-annotations.js";
import { api } from "../api.js";
import { applySessionNotifications } from "../notification-status.js";
import { useStore } from "../store.js";
import type { SessionNotification } from "../types.js";
import { NotificationMarker } from "./NotificationMarker.js";
import { ComposerThreadContext } from "./composer-target.js";

vi.mock("../api.js", () => ({
  api: {
    getNotificationReplies: vi.fn(),
    markNotificationDone: vi.fn(),
    sendNeedsInputResponse: vi.fn(),
  },
}));

const SESSION = "include-comments";
const notification: SessionNotification = {
  id: "n-1",
  category: "needs-input",
  summary: "Ship it?",
  questions: [{ prompt: "Ship it?", suggestedAnswers: ["yes", "no"] }],
  messageId: "m-1",
  timestamp: 10,
  done: false,
};

function comment(id: string): ConversationAnnotation {
  return { id, selectedText: `passage ${id}`, comment: `comment ${id}`, sourceMessageId: "m-0" };
}

function setPendingComments(annotations: ConversationAnnotation[]) {
  act(() => useStore.getState().setComposerDraft(SESSION, { text: "half-typed message", images: [], annotations }));
}

function renderCard() {
  act(() => applySessionNotifications(SESSION, [notification], {}));
  render(<NotificationMarker sessionId={SESSION} category="needs-input" notificationId="n-1" />);
  fireEvent.click(screen.getByRole("button", { name: "Use suggested answer: yes" }));
  return screen.getByRole("button", { name: "Reply" });
}

const draftComments = () =>
  useStore
    .getState()
    .composerDrafts.get(SESSION)
    ?.annotations?.map((entry) => entry.id);

beforeEach(() => {
  useStore.getState().reset();
  vi.clearAllMocks();
  vi.mocked(api.getNotificationReplies).mockResolvedValue({ replies: [] });
});
afterEach(cleanup);

describe("needs-input card: include my pending comments", () => {
  it("offers no checkbox when there are no pending comments", () => {
    renderCard();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("follows the pending comments as they come and go, always naming how many", () => {
    // The box appears with the first comment, says the count even for one (the user could not tell
    // "Include my comment" meant one pending comment), recounts, and goes away with the last comment.
    renderCard();
    setPendingComments([comment("a")]);
    expect(screen.getByRole("checkbox", { name: "Include my 1 comment" })).toBeInTheDocument();
    setPendingComments([comment("a"), comment("b"), comment("c")]);
    expect(screen.getByRole("checkbox", { name: "Include my 3 comments" })).toBeInTheDocument();
    setPendingComments([]);
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("offers only the comments made in the thread the main composer is on", () => {
    // A leader's main draft holds every thread's unsent comments; a card in one thread must not offer to
    // send comments made in another (Jiayi's bug of comments following the message box across threads).
    setPendingComments([{ ...comment("a"), threadKey: "q-1" }, { ...comment("b"), threadKey: "q-2" }, comment("c")]);
    act(() => applySessionNotifications(SESSION, [notification], {}));
    render(
      <ComposerThreadContext.Provider value="q-1">
        <NotificationMarker sessionId={SESSION} category="needs-input" notificationId="n-1" />
      </ComposerThreadContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Use suggested answer: yes" }));
    expect(screen.getByRole("checkbox", { name: "Include my 2 comments" })).toBeInTheDocument();
  });

  it("starts checked, so the answer carries the comments by default", async () => {
    // The user almost always wants their comments sent with the reply, so the box starts checked.
    vi.mocked(api.sendNeedsInputResponse).mockResolvedValue({ ok: true } as never);
    setPendingComments([comment("a"), comment("b")]);
    const reply = renderCard();

    expect(screen.getByRole("checkbox", { name: "Include my 2 comments" })).toBeChecked();
    await act(async () => fireEvent.click(reply));

    expect(vi.mocked(api.sendNeedsInputResponse).mock.calls[0][2]).toMatchObject({
      annotations: [comment("a"), comment("b")],
    });
    expect(draftComments()).toEqual([]);
  });

  it("sends only the answer when the user unchecks the box, keeping the comments pending", async () => {
    vi.mocked(api.sendNeedsInputResponse).mockResolvedValue({ ok: true } as never);
    setPendingComments([comment("a"), comment("b")]);
    const reply = renderCard();

    fireEvent.click(screen.getByRole("checkbox", { name: "Include my 2 comments" }));
    await act(async () => fireEvent.click(reply));

    expect(vi.mocked(api.sendNeedsInputResponse).mock.calls[0][2]).not.toHaveProperty("annotations");
    expect(draftComments()).toEqual(["a", "b"]);
    // The box returns to its default after a send, so the next reply includes comments again.
    expect(screen.getByRole("checkbox", { name: "Include my 2 comments" })).toBeChecked();
  });

  it("retires only the comments the answer sent", async () => {
    // Comments added while the reply is on its way were not sent, so they must stay pending; the draft's
    // typed text is untouched because only the comments went with the answer.
    let resolve!: (value: unknown) => void;
    vi.mocked(api.sendNeedsInputResponse).mockReturnValue(new Promise((res) => (resolve = res)) as never);
    setPendingComments([comment("a")]);
    const reply = renderCard();

    fireEvent.click(reply);
    expect(vi.mocked(api.sendNeedsInputResponse).mock.calls[0][2]).toMatchObject({
      content: expect.stringContaining("yes"),
      annotations: [comment("a")],
    });

    setPendingComments([comment("a"), comment("late")]);
    await act(async () => resolve({ ok: true }));

    expect(draftComments()).toEqual(["late"]);
    expect(useStore.getState().composerDrafts.get(SESSION)?.text).toBe("half-typed message");
    // The box stays checked after a send, so the late comment goes with the next reply.
    expect(screen.getByRole("checkbox", { name: "Include my 1 comment" })).toBeChecked();
  });

  it("keeps the comments pending when the reply fails", async () => {
    vi.mocked(api.sendNeedsInputResponse).mockRejectedValue(new Error("Network down"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    setPendingComments([comment("a")]);
    const reply = renderCard();

    await act(async () => fireEvent.click(reply));

    expect(screen.getByRole("alert")).toHaveTextContent("Reply failed.");
    expect(draftComments()).toEqual(["a"]);
    expect(screen.getByRole("checkbox", { name: "Include my 1 comment" })).toBeChecked();
  });
});
