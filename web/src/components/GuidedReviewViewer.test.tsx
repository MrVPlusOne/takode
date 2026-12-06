// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ws = vi.hoisted(() => ({
  sendToSession: vi.fn(() => true),
  release: vi.fn(),
  holdSessionConnection: vi.fn(),
}));
vi.mock("../ws.js", () => ({ sendToSession: ws.sendToSession, holdSessionConnection: ws.holdSessionConnection }));
// Answer drafts go to the draft sync; here only what this tab holds matters.
const drafts = vi.hoisted(() => ({ applyRemoteDraftChange: vi.fn() }));
vi.mock("../draft-sync.js", () => ({
  flushPendingDrafts: vi.fn(),
  applyRemoteDraftChange: drafts.applyRemoteDraftChange,
}));
const apiMock = vi.hoisted(() => ({
  getGuidedReviewCommit: vi.fn(),
  getGuidedReviewFileDiff: vi.fn(),
  getGuidedReviewHome: vi.fn(),
}));
vi.mock("../api.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api.js")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      getGuidedReviewCommit: apiMock.getGuidedReviewCommit,
      getGuidedReviewFileDiff: apiMock.getGuidedReviewFileDiff,
      getGuidedReviewHome: apiMock.getGuidedReviewHome,
    },
  };
});

import { MarkdownReport } from "./MarkdownReport.js";
import { useStore } from "../store.js";
import { GuidedReviewViewerHost } from "./GuidedReviewViewer.js";
import { normalizeHistoryMessageToChatMessages } from "../utils/history-message-normalization.js";
import {
  applySyncedGuidedReviewDraft,
  formatGuidedReviewAnswers,
  useGuidedReviewState,
} from "../guided-review-state.js";
import { resetLiveReviewContextForTest } from "../utils/guided-review-live-context.js";
import {
  makeGuidedReviewMetaFixture,
  makeGuidedReviewReportFixture,
} from "../../shared/test-fixtures/guided-review.js";
import type { GuidedReviewMeta } from "../../shared/guided-review.js";

// The feed message is built from the published history entry, as the browser receives it.
function reviewMessage(change?: (meta: GuidedReviewMeta) => void) {
  const report = makeGuidedReviewReportFixture();
  change?.(report.guidedReview!);
  return normalizeHistoryMessageToChatMessages(report, 7)[0];
}

function renderReview(message = reviewMessage()) {
  return render(
    <>
      <MarkdownReport message={message} />
      <GuidedReviewViewerHost />
    </>,
  );
}

async function openTour(message?: ReturnType<typeof reviewMessage>) {
  renderReview(message);
  fireEvent.click(within(screen.getByTestId("guided-review-card")).getByRole("button", { name: "Start the review" }));
  return screen.findByTestId("guided-review-viewer");
}

describe("guided review", () => {
  beforeEach(() => {
    useGuidedReviewState.setState({ open: null, drafts: {}, reviewSessions: {} });
    useStore.setState({ sendKeyScheme: "enter" });
    ws.sendToSession.mockReset().mockReturnValue(true);
    ws.release.mockReset();
    ws.holdSessionConnection.mockReset().mockReturnValue(ws.release);
    apiMock.getGuidedReviewCommit.mockReset();
    // By default the review was never shared: its answers stay where it was published.
    apiMock.getGuidedReviewHome
      .mockReset()
      .mockImplementation(async (sessionId: string) => ({ home: { sessionId, threadKey: "q-42", questId: "q-42" } }));
    drafts.applyRemoteDraftChange.mockReset();
    apiMock.getGuidedReviewFileDiff
      .mockReset()
      .mockResolvedValue({ available: false, reason: "commits_not_available" });
    resetLiveReviewContextForTest();
  });

  it("shows the review as a card in the feed instead of its Markdown version", () => {
    renderReview();
    const card = screen.getByTestId("guided-review-card");
    expect(card).toHaveTextContent("Retry profile loads and cache profiles");
    // The card says, for someone new to it, that an agent did the reading and what is left for them.
    expect(card).toHaveTextContent("An agent read all 27 changed lines and sorted them by what they need from you");
    expect(tileTexts(card)).toEqual([
      "2 decisions for you 16 lines",
      "1 to look at 3 lines",
      "1 checked by the agent 1 line",
      "2 summarized 7 lines",
    ]);
    // The feed card's tiles only describe; the review opens from its button.
    expect(within(card).queryByRole("button", { name: /decisions for you/ })).toBeNull();
    expect(screen.queryByText("# Guided review: Retry profile loads and cache profiles")).toBeNull();
  });

  it("walks through one stop at a time: overview, each stop with its saved code, then the wrap-up", async () => {
    const viewer = await openTour();
    const walkthrough = within(viewer).getByTestId("guided-review-walkthrough");
    // The overview comes first: what the agent did, the counts, and its summary of the change.
    expect(walkthrough).toHaveTextContent("An agent read all 27 changed lines");
    expect(walkthrough).toHaveTextContent("Adds a retry helper and uses it for profile loads");
    expect(within(viewer).queryByTestId("guided-review-stop")).toBeNull();
    // The changes with no stop of their own are part of the overview (Jiayi, Dec 5): what was
    // checked and what was summarized. A checked row names its files, labeling one the change
    // added (from its saved diff header), and opens to its evidence.
    const checkedRow = within(viewer).getByRole("button", { name: /The helper's comment/ });
    expect(checkedRow).toHaveTextContent("retry.tsNew");
    fireEvent.click(checkedRow);
    expect(viewer).toHaveTextContent("Matches what the code does.");
    expect(viewer).toHaveTextContent("Summarized (2)");

    fireEvent.click(within(viewer).getByRole("button", { name: "Start the walkthrough" }));
    // Decisions come first, then careful looks; each stop shows the code saved with the review.
    expect(currentStop(viewer)).toHaveTextContent("Retry every error up to 4 times?");
    expect(currentStop(viewer)).toHaveTextContent("export async function withRetry");
    expect(within(viewer).getByText("Stop 1 of 3")).toBeInTheDocument();
    expect(railSegment(viewer, 0)).toHaveAttribute("aria-current", "step");
    fireEvent.click(within(viewer).getByRole("button", { name: "Next" }));
    expect(currentStop(viewer)).toHaveTextContent("Cache profiles for a day?");
    fireEvent.click(within(viewer).getByRole("button", { name: "Next" }));
    expect(currentStop(viewer)).toHaveTextContent("Timeout tripled to 15 seconds");
    expect(currentStop(viewer)).toHaveTextContent("PROFILE_TIMEOUT_MS = 15_000");
    expect(apiMock.getGuidedReviewCommit).not.toHaveBeenCalled();

    // The last stop leads to the wrap-up, which only wraps up: the answers so far and the message.
    fireEvent.click(within(viewer).getByRole("button", { name: "Wrap up" }));
    expect(within(viewer).queryByTestId("guided-review-stop")).toBeNull();
    expect(viewer).toHaveTextContent("Your answers");
    expect(within(viewer).queryByRole("button", { name: /The helper's comment/ })).toBeNull();
    expect(viewer).not.toHaveTextContent("Summarized (2)");
    fireEvent.click(within(viewer).getByRole("button", { name: "Back" }));
    expect(currentStop(viewer)).toHaveTextContent("Timeout tripled to 15 seconds");
  });

  it("moves on with the send key in an answer, keeping the answer, and never sends by itself", async () => {
    // Jiayi (Nov 14): arrows move the text cursor in an answer, so the send key (Cmd+Enter in her
    // setting) keeps the answer and goes to the next stop; plain Enter follows the same setting.
    useStore.setState({ sendKeyScheme: "mod-enter" });
    const viewer = await openTour();
    fireEvent.click(within(viewer).getByRole("button", { name: "Start the walkthrough" }));
    expect(viewer).toHaveTextContent(/← → to move · (⌘|Ctrl)\+Enter in an answer to go on/);
    const answer = () => within(currentStop(viewer)).getByRole("textbox");
    fireEvent.change(answer(), { target: { value: "Only network errors, please" } });
    fireEvent.keyDown(answer(), { key: "Enter" });
    expect(currentStop(viewer)).toHaveTextContent("Retry every error up to 4 times?");
    fireEvent.keyDown(answer(), { key: "Enter", metaKey: true });
    expect(currentStop(viewer)).toHaveTextContent("Cache profiles for a day?");
    const reviewId = makeGuidedReviewMetaFixture().reviewId;
    expect(useGuidedReviewState.getState().drafts[reviewId]?.answers[0]).toBe("Only network errors, please");

    // Under the Enter setting, Enter moves on and Shift+Enter stays for a new line.
    act(() => useStore.setState({ sendKeyScheme: "enter" }));
    fireEvent.keyDown(answer(), { key: "Enter", shiftKey: true });
    expect(currentStop(viewer)).toHaveTextContent("Cache profiles for a day?");
    fireEvent.keyDown(answer(), { key: "Enter" });
    expect(currentStop(viewer)).toHaveTextContent("Timeout tripled to 15 seconds");

    // The last stop's send key opens the wrap-up; sending stays the user's click.
    fireEvent.keyDown(answer(), { key: "Enter" });
    expect(within(viewer).queryByTestId("guided-review-stop")).toBeNull();
    expect(within(viewer).getByRole("button", { name: "Send answers" })).toBeInTheDocument();
    expect(useGuidedReviewState.getState().drafts[reviewId]?.sentAt).toBeUndefined();
    expect(ws.sendToSession).not.toHaveBeenCalled();
    // With no text box focused, the arrow keys move between stops as before.
    fireEvent.keyDown(document.body, { key: "ArrowLeft" });
    expect(currentStop(viewer)).toHaveTextContent("Timeout tripled to 15 seconds");
  });

  it("moves with the arrow keys, the progress rail, a swipe and the count tiles", async () => {
    const viewer = await openTour();
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(currentStop(viewer)).toHaveTextContent("Retry every error up to 4 times?");
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(currentStop(viewer)).toHaveTextContent("Cache profiles for a day?");
    // Arrow keys inside an answer field move the cursor, not the walkthrough.
    fireEvent.keyDown(within(currentStop(viewer)).getByRole("textbox"), { key: "ArrowRight" });
    expect(currentStop(viewer)).toHaveTextContent("Cache profiles for a day?");
    fireEvent.keyDown(document.body, { key: "ArrowLeft" });
    expect(currentStop(viewer)).toHaveTextContent("Retry every error up to 4 times?");

    fireEvent.click(railSegment(viewer, 2));
    expect(currentStop(viewer)).toHaveTextContent("Timeout tripled to 15 seconds");
    // The rail's labelled ends open the overview and the wrap-up in one click (Jiayi, Nov 14),
    // and mark which of them is open.
    const rail = within(viewer).getByTestId("guided-review-rail");
    fireEvent.click(within(rail).getByRole("button", { name: "Wrap-up" }));
    expect(viewer).toHaveTextContent("Your answers");
    expect(within(rail).getByRole("button", { name: "Wrap-up" })).toHaveAttribute("aria-current", "step");
    fireEvent.click(within(rail).getByRole("button", { name: "Overview" }));
    expect(within(viewer).getByRole("button", { name: "Start the walkthrough" })).toBeInTheDocument();
    expect(within(rail).getByRole("button", { name: "Overview" })).toHaveAttribute("aria-current", "step");
    expect(within(rail).getByRole("button", { name: "Wrap-up" })).not.toHaveAttribute("aria-current");
    fireEvent.click(railSegment(viewer, 2));

    // A horizontal swipe turns the page; one that starts on code scrolls the code instead.
    const walkthrough = within(viewer).getByTestId("guided-review-walkthrough");
    swipe(walkthrough, walkthrough, 100, 300);
    expect(currentStop(viewer)).toHaveTextContent("Cache profiles for a day?");
    swipe(walkthrough, within(viewer).getAllByTestId("guided-review-snippet")[0], 100, 300);
    expect(currentStop(viewer)).toHaveTextContent("Cache profiles for a day?");
    swipe(walkthrough, walkthrough, 300, 100);
    expect(currentStop(viewer)).toHaveTextContent("Timeout tripled to 15 seconds");

    // From the overview, a count tile opens the first stop of its kind.
    for (let n = 0; n < 3; n++) fireEvent.keyDown(document.body, { key: "ArrowLeft" });
    fireEvent.click(within(viewer).getByRole("button", { name: /to look at/ }));
    expect(currentStop(viewer)).toHaveTextContent("Timeout tripled to 15 seconds");

    // Checked and summarized changes have no stops: their tiles scroll to their lists on the overview.
    fireEvent.click(within(rail).getByRole("button", { name: "Overview" }));
    const scrolledTo: (string | undefined)[] = [];
    const scrollIntoView = vi.fn(function (this: HTMLElement) {
      scrolledTo.push(this.dataset.reviewPart);
    });
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      fireEvent.click(within(viewer).getByRole("button", { name: /summarized/ }));
      fireEvent.click(within(viewer).getByRole("button", { name: /checked by the agent/ }));
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
    expect(scrolledTo).toEqual(["summaries", "checked"]);
    expect(within(viewer).getByRole("button", { name: "Start the walkthrough" })).toBeInTheDocument();
  });

  it("fills one answer field from the suggestions, keeps typing while Escape is pressed in it, and sends once", async () => {
    const viewer = await openTour();
    fireEvent.click(within(viewer).getByRole("button", { name: "Start the walkthrough" }));
    fireEvent.click(within(currentStop(viewer)).getByRole("button", { name: "Only network errors" }));
    expect(within(currentStop(viewer)).getByRole("textbox")).toHaveValue("Only network errors");
    // An answered stop's rail segment is filled; unanswered ones stay faint.
    expect(railSegment(viewer, 0).firstElementChild?.className).not.toContain("opacity-30");
    expect(railSegment(viewer, 1).firstElementChild?.className).toContain("opacity-30");
    fireEvent.click(within(viewer).getByRole("button", { name: "Next" }));
    const second = within(currentStop(viewer)).getByRole("textbox");
    fireEvent.change(second, { target: { value: "One hour; clear it on edit." } });
    // Escape inside an answer field leaves the review open.
    fireEvent.keyDown(second, { key: "Escape" });
    expect(screen.getByTestId("guided-review-viewer")).toBeInTheDocument();
    fireEvent.click(within(viewer).getByRole("button", { name: "Next" }));
    // Stops without a question offer only "Looks right"; questions and changes are typed.
    expect(within(currentStop(viewer)).queryByRole("button", { name: "Question" })).toBeNull();
    expect(within(currentStop(viewer)).queryByRole("button", { name: "Change" })).toBeNull();
    fireEvent.click(within(currentStop(viewer)).getByRole("button", { name: "Looks right" }));
    fireEvent.click(within(viewer).getByRole("button", { name: "Wrap up" }));
    expect(viewer).toHaveTextContent("Only network errors");
    // The wrap-up has a box for a message about the whole review, sent with the answers.
    fireEvent.change(
      within(within(viewer).getByTestId("guided-review-message")).getByRole("textbox", {
        name: "Message about the whole review",
      }),
      { target: { value: "Just answer; I'll make the changes myself." } },
    );

    expect(within(viewer).getByText("2 of 2 answered")).toBeInTheDocument();
    fireEvent.click(within(viewer).getByRole("button", { name: "Send answers" }));
    expect(ws.sendToSession).toHaveBeenCalledWith("review-host", {
      type: "user_message",
      content: [
        "Guided review answers: Retry profile loads and cache profiles",
        "",
        "Message about the whole review:",
        "> Just answer; I'll make the changes myself.",
        "",
        "1. Retry every error up to 4 times?",
        "   Answer: Only network errors",
        "",
        "2. Cache profiles for a day?",
        "   Answer: One hour; clear it on edit.",
        "",
        "On other stops:",
        '- "Timeout tripled to 15 seconds": Looks right',
      ].join("\n"),
      threadKey: "q-42",
      questId: "q-42",
      inputSource: "composer",
      session_id: "review-host",
      // Its pending copy's id: answers sent into a connection that just died go out again later.
      client_msg_id: expect.any(String),
    });
    // Sending closes the review; it is marked sent, so it can't be sent again.
    expect(screen.queryByTestId("guided-review-viewer")).toBeNull();
    expect(useGuidedReviewState.getState().drafts["review-fixture"]?.sentAt).toEqual(expect.any(Number));
    fireEvent.click(within(screen.getByTestId("guided-review-card")).getByRole("button", { name: "Open review" }));
    const reopened = await screen.findByTestId("guided-review-viewer");
    expect(within(reopened).queryByRole("button", { name: "Send answers" })).toBeNull();
    // A sent review reopens on its wrap-up, listing the answers that were sent.
    expect(reopened).toHaveTextContent("Your answers");
    expect(reopened).toHaveTextContent("Only network errors");
    expect(within(reopened).getByTestId("guided-review-message")).toHaveTextContent(
      "Just answer; I'll make the changes myself.",
    );
  });

  it("keeps the review's session connected while it is open, whichever session is on screen", async () => {
    // Jiayi (Nov 13): Send answers failed from a review opened while another session was on
    // screen, because the browser had no connection to the review's session. The open review
    // holds that connection and lets it go when it closes.
    useStore.setState({ currentSessionId: "another-session" });
    await openTour();
    expect(ws.holdSessionConnection).toHaveBeenCalledWith("review-host");
    expect(ws.release).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByTestId("guided-review-viewer")).toBeNull();
    expect(ws.release).toHaveBeenCalledTimes(1);
  });

  it("answers a review a leader shared in the leader's thread, from wherever it is opened", async () => {
    // Jiayi (Nov 13): the worker's review, opened in a separate window, kept answers apart from the
    // leader's shared card. Once shared, every card resolves to the leader's one set of answers.
    useStore.setState({
      sdkSessions: [{ sessionId: "leader-1", sessionNum: 2957, name: "Daily Leader", archived: false } as never],
    });
    drafts.applyRemoteDraftChange.mockImplementation((sessionId: string, change: { reviewId: string; draft: never }) =>
      applySyncedGuidedReviewDraft(sessionId, change.reviewId, change.draft),
    );
    apiMock.getGuidedReviewHome.mockResolvedValue({
      home: { sessionId: "leader-1", threadKey: "q-9", questId: "q-9" },
      answers: { revision: 3, clientId: "other-tab", updatedAt: 1, draft: { answers: { 0: "Only network errors" } } },
    });
    renderReview();
    const card = screen.getByTestId("guided-review-card");
    expect(await within(card).findByText("Answers go to Daily Leader #2957")).toBeInTheDocument();
    expect(apiMock.getGuidedReviewHome).toHaveBeenCalledWith("review-host", "review-fixture");

    fireEvent.click(within(card).getByRole("button", { name: "Start the review" }));
    const viewer = await screen.findByTestId("guided-review-viewer");
    expect(ws.holdSessionConnection).toHaveBeenCalledWith("leader-1");
    expect(viewer).toHaveTextContent("Answers go to Daily Leader #2957, in q-9");
    fireEvent.click(within(viewer).getByRole("button", { name: "Start the walkthrough" }));
    // The answer typed elsewhere is here.
    expect(within(currentStop(viewer)).getByRole("textbox")).toHaveValue("Only network errors");
    fireEvent.click(within(viewer).getByRole("button", { name: "Next" }));
    fireEvent.click(within(viewer).getByRole("button", { name: "Next" }));
    fireEvent.click(within(viewer).getByRole("button", { name: "Wrap up" }));
    fireEvent.click(within(viewer).getByRole("button", { name: "Send answers" }));
    expect(ws.sendToSession).toHaveBeenCalledWith(
      "leader-1",
      expect.objectContaining({ threadKey: "q-9", questId: "q-9", session_id: "leader-1" }),
    );
    expect(useGuidedReviewState.getState().reviewSessions["review-fixture"]).toBe("leader-1");
  });

  it("keeps the answers when sending fails, says why, and sends them on the next try", async () => {
    const viewer = await openTour();
    fireEvent.click(within(viewer).getByRole("button", { name: "Start the walkthrough" }));
    fireEvent.click(within(currentStop(viewer)).getByRole("button", { name: "Only network errors" }));
    fireEvent.click(within(viewer).getByRole("button", { name: "Next" }));
    fireEvent.click(within(viewer).getByRole("button", { name: "Next" }));
    fireEvent.click(within(viewer).getByRole("button", { name: "Wrap up" }));
    ws.sendToSession.mockReturnValueOnce(false);
    fireEvent.click(within(viewer).getByRole("button", { name: "Send answers" }));
    expect(viewer).toHaveTextContent("Not sent: can't reach the review's session. Your answers are saved; try again.");
    expect(useGuidedReviewState.getState().drafts["review-fixture"]).toEqual({
      answers: { 0: "Only network errors" },
    });
    fireEvent.click(within(viewer).getByRole("button", { name: "Send answers" }));
    expect(ws.sendToSession).toHaveBeenCalledTimes(2);
    expect(ws.sendToSession).toHaveBeenLastCalledWith(
      "review-host",
      expect.objectContaining({ content: expect.stringContaining("Answer: Only network errors") }),
    );
    expect(screen.queryByTestId("guided-review-viewer")).toBeNull();
    expect(useGuidedReviewState.getState().drafts["review-fixture"]?.sentAt).toEqual(expect.any(Number));
  });

  it("renders Takode links in the overview, explanations, summaries and sent answers, as chat does", async () => {
    // Reviews are read in Takode, so quest, session and file links work as they do in chat.
    const viewer = await openTour(
      reviewMessage((meta) => {
        meta.map.overview += " It follows [q-2813](quest:q-2813).";
        meta.map.stops[0].note += " Asked for in [#5](session:5).";
        meta.map.summaries[1].text += " See [retry.test.ts](file:src/retry.test.ts).";
      }),
    );
    const walkthrough = within(viewer).getByTestId("guided-review-walkthrough");
    expect(walkthrough.querySelector(".cc-quest-link")).toHaveTextContent("q-2813");
    expect(walkthrough).not.toHaveTextContent("quest:q-2813");
    // Quest links carry the chat feed's thread icon, which closes the review when it jumps.
    expect(within(walkthrough).getByTestId("quest-feed-preview-button")).toBeInTheDocument();
    // Summaries are listed on the overview too.
    expect(walkthrough).toHaveTextContent("See retry.test.ts.");
    expect(walkthrough).not.toHaveTextContent("file:src/retry.test.ts");

    fireEvent.click(within(viewer).getByRole("button", { name: "Start the walkthrough" }));
    expect(currentStop(viewer)).toHaveTextContent("Asked for in #5.");
    expect(currentStop(viewer)).not.toHaveTextContent("session:5");
    fireEvent.change(within(currentStop(viewer)).getByRole("textbox"), {
      target: { value: "Only network errors, as in [q-7](quest:q-7)" },
    });

    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    fireEvent.keyDown(document.body, { key: "ArrowRight" });

    // Once sent, an answer shows as Markdown on its stop.
    fireEvent.click(within(viewer).getByRole("button", { name: "Send answers" }));
    fireEvent.click(within(screen.getByTestId("guided-review-card")).getByRole("button", { name: "Open review" }));
    const reopened = await screen.findByTestId("guided-review-viewer");
    fireEvent.click(within(reopened).getByRole("button", { name: /^Retry every error up to 4 times\?/ }));
    expect(currentStop(reopened).querySelector(".cc-quest-link")).toHaveTextContent("q-7");
  });

  it("lists each summarized area's files with the lines it covers, counted from the diff", async () => {
    const viewer = await openTour();
    // The client's other changes are in stops, which its row says; the test file is all summarized,
    // and labeled New because git's diff says the change added it.
    expect(fileRows(viewer, "Import")).toEqual(["client.ts src also in stops +1 −0"]);
    expect(fileRows(viewer, "Tests")).toEqual(["retry.test.ts src New +6 −0"]);
  });

  it("lists only the paths of a review published before the counts existed", async () => {
    const viewer = await openTour(
      reviewMessage((meta) => {
        for (const summary of meta.map.summaries) delete summary.files;
      }),
    );
    expect(fileRows(viewer, "Tests")).toEqual(["retry.test.ts src"]);
  });

  it("closes when a link inside it opens a session, which it would otherwise cover", async () => {
    // A session or message link navigates the app behind the full-window review; the review
    // closes so the user sees where the link went, as file viewers do.
    useStore.setState({ sdkSessions: [{ sessionId: "worker-5", sessionNum: 5, archived: false } as never] });
    const viewer = await openTour(
      reviewMessage((meta) => {
        meta.map.overview += " Built by [#5](session:5).";
      }),
    );
    fireEvent.click(within(viewer).getByRole("link", { name: "#5" }));
    // The review's back-gesture entry is removed first, then the link is followed.
    await waitFor(() => expect(screen.queryByTestId("guided-review-viewer")).toBeNull());
    expect(window.location.hash).toContain("/session/");
  });

  it("leaves Escape to a quest or other modal opened over it", async () => {
    // A link in the review can open quest details above it; Escape closes those, not the review.
    const viewer = await openTour();
    const quest = document.body.appendChild(document.createElement("div"));
    quest.setAttribute("aria-modal", "true");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(viewer).toBeInTheDocument();
    quest.remove();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByTestId("guided-review-viewer")).toBeNull();
  });

  it("says when the code around a stop can't be read, and reads it again on Retry", async () => {
    // Jiayi (Nov 1): a small note instead of a silent fallback, with an on-demand Retry.
    const viewer = await openTour();
    fireEvent.click(within(viewer).getByRole("button", { name: "Start the walkthrough" }));
    const note = await within(currentStop(viewer)).findByTestId("guided-review-context-unavailable");
    expect(note).toHaveTextContent("Code around this change isn't available.");
    // The saved lines still show.
    expect(currentStop(viewer)).toHaveTextContent("export async function withRetry");
    const calls = apiMock.getGuidedReviewFileDiff.mock.calls.length;
    fireEvent.click(within(note).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(apiMock.getGuidedReviewFileDiff.mock.calls.length).toBe(calls + 1));
  });

  it("widens a stop's code above and below, keeping the lines being read in place", async () => {
    // Jiayi (Nov 14): one button at the bottom meant scrolling down to see more above, so each side
    // gets its own, each naming the lines it adds: up to 30, fewer when fewer are left.
    const file = Array.from({ length: 80 }, (_, index) => ` line ${index + 1}`);
    file.splice(40, 1, "-line 41 old", "+line 41 new");
    const diff = ["diff --git a/src/retry.ts b/src/retry.ts", "--- a/src/retry.ts", "+++ b/src/retry.ts"];
    apiMock.getGuidedReviewFileDiff.mockResolvedValue({
      available: true,
      diff: [...diff, "@@ -1,80 +1,80 @@", ...file, ""].join("\n"),
    });
    // The checked stop points at line 41; its code shows in a height-capped frame that scrolls.
    const viewer = await openTour(reviewMessage((meta) => (meta.map.stops[3]!.code[0]!.lines = [41, 41])));
    fireEvent.click(within(viewer).getByRole("button", { name: /The helper's comment/ }));
    const above = await within(viewer).findByRole("button", { name: "Show 30 more lines above" });
    const stop = above.parentElement!;
    const frame = within(stop).getByTestId("guided-review-snippet");
    const below = within(stop).getByRole("button", { name: "Show 29 more lines below" });
    expect(above.compareDocumentPosition(frame) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(frame.compareDocumentPosition(below) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // jsdom has no layout: lay rows out 20px apart in the frame, which scrolls.
    let scrollTop = 0;
    Object.defineProperty(frame, "scrollTop", { get: () => scrollTop, set: (value: number) => (scrollTop = value) });
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const rows = [...frame.querySelectorAll(".diff-line")];
      const top = rows.includes(this) ? rows.indexOf(this) * 20 - scrollTop : 0;
      return { top, bottom: top + 20, height: 20 } as DOMRect;
    });
    const firstShown = () => frame.querySelector<HTMLElement>(".diff-line")!.dataset.newLine;
    expect(firstShown()).toBe("31");
    fireEvent.click(above);
    // Line 31, at the top of the frame, stays there: the 30 new lines sit above it.
    expect(firstShown()).toBe("1");
    expect(scrollTop).toBe(600);
    rect.mockRestore();
    // Nothing is left above, so that button goes; below still offers the rest.
    expect(within(stop).queryByRole("button", { name: /more lines? above/ })).toBeNull();
    fireEvent.click(within(stop).getByRole("button", { name: "Show 29 more lines below" }));
    expect(within(stop).queryByRole("button", { name: /more lines? below/ })).toBeNull();
    expect(frame.querySelectorAll(".diff-line")).toHaveLength(81);
  });

  it("opens the full change commit by commit from git", async () => {
    apiMock.getGuidedReviewCommit.mockResolvedValue({
      sha: "c".repeat(40),
      shortSha: "ccccccc",
      message: "feat(client): retry profile loads",
      available: true,
      diff: 'diff --git a/src/retry.test.ts b/src/retry.test.ts\n--- /dev/null\n+++ b/src/retry.test.ts\n@@ -0,0 +1 @@\n+import { expect, it } from "vitest";\n',
    });
    const viewer = await openTour();
    fireEvent.click(within(viewer).getByRole("button", { name: "Full diff" }));
    const full = await screen.findByTestId("guided-review-full-diff");
    await waitFor(() =>
      expect(apiMock.getGuidedReviewCommit).toHaveBeenCalledWith("review-host", "review-fixture", "c".repeat(40), {
        includeDiff: true,
      }),
    );
    await waitFor(() => expect(full).toHaveTextContent('import { expect, it } from "vitest";'));
  });
});

/** A summary's file rows, with spaces between the name, folder, note and counts. */
function fileRows(viewer: HTMLElement, summaryTitle: string): string[] {
  const list = within(viewer).getByRole("list", { name: `Files in ${summaryTitle}` });
  return within(list)
    .getAllByRole("listitem")
    .map((row) =>
      [...row.querySelectorAll("span")]
        .filter((part) => !part.querySelector("span"))
        .map((part) => part.textContent?.trim())
        .join(" "),
    );
}

/** The stop the walkthrough shows now. */
function currentStop(viewer: HTMLElement): HTMLElement {
  return within(viewer).getByTestId("guided-review-stop");
}

/** The progress rail's segment for the n-th stop of the walkthrough (from 0), between its labelled ends. */
function railSegment(viewer: HTMLElement, n: number): HTMLElement {
  return within(within(viewer).getByTestId("guided-review-rail")).getAllByRole("button", { name: /^Stop / })[n];
}

/** A one-finger horizontal swipe from `fromX` to `toX` that starts on `start` and ends on `container`. */
function swipe(container: HTMLElement, start: HTMLElement, fromX: number, toX: number) {
  fireEvent.touchStart(start, { touches: [{ clientX: fromX, clientY: 200 }] });
  fireEvent.touchEnd(container, { changedTouches: [{ clientX: toX, clientY: 205 }] });
}

/** Each count tile's text, with spaces between its number, label and line count. */
function tileTexts(container: HTMLElement): string[] {
  return within(container)
    .getAllByTestId("guided-review-count")
    .map((tile) => [...tile.children].map((part) => part.textContent?.trim()).join(" "));
}

describe("formatGuidedReviewAnswers", () => {
  it("puts the message about the whole review first, quoted, so it reads as the user's instruction", () => {
    const text = formatGuidedReviewAnswers(makeGuidedReviewMetaFixture(), {
      answers: {},
      message: "Don't change anything.\nDraft comments.",
    });
    expect(text.split("\n").slice(0, 5)).toEqual([
      "Guided review answers: Retry profile loads and cache profiles",
      "",
      "Message about the whole review:",
      "> Don't change anything.",
      "> Draft comments.",
    ]);
  });

  it("keeps multi-line answers readable and marks unanswered questions", () => {
    const text = formatGuidedReviewAnswers(makeGuidedReviewMetaFixture(), {
      answers: { 1: "One hour.\nAnd clear on edit." },
    });
    expect(text.split("\n").slice(2)).toEqual([
      "1. Retry every error up to 4 times?",
      "   Answer: not answered",
      "",
      "2. Cache profiles for a day?",
      "   Answer: One hour.",
      "   And clear on edit.",
    ]);
  });
});
