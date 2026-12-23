// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  buildLeaderThreadResponseState,
  finalizeRoutedLeaderResponseMessage,
} from "../../server/leader-thread-response.js";
import { buildThreadWindowSync } from "../../shared/thread-window.js";
import { useStore } from "../store.js";
import type { BrowserIncomingMessage, QuestmasterTask, SessionState } from "../types.js";
import { api } from "../api.js";
import { createWsMessageHandler } from "../ws-handlers.js";
import { MessageFeed } from "./MessageFeed.js";

// Completed quest threads show a "Quest complete" card built from the quest's final
// debrief, so a wrap-up turn holding only a Quiz still explains the outcome. The card
// sits where the quest completed, in time order among that turn's messages, instead of
// following the thread's or the turn's end.

const sendToSession = vi.hoisted(() => vi.fn(() => true));
vi.mock("../ws.js", () => ({ sendToSession }));
vi.mock("../api.js", () => ({
  api: {
    getQuestTitles: vi.fn(() => Promise.resolve({ quests: [], missingQuestIds: [] })),
    getQuestValidated: vi.fn().mockResolvedValue({ status: "not-modified", etag: '"summary"' }),
  },
}));
vi.mock("../utils/notification-sound.js", () => ({
  playNotificationSound: vi.fn(),
  playNeedsInputSound: vi.fn(),
  playReviewSound: vi.fn(),
}));

const SESSION_ID = "leader-completion-summary";
const QUEST_ID = "q-4200";
const QUIZ_DIRECTIVE = `{[(Quest Quiz: ${QUEST_ID})]}`;
const TLDR = "Quest writes now take about 100 ms.";
const DEBRIEF = "Quest writes were slow because every write re-read the whole store. It is now cached in memory.";
const COMPLETED_AT = 1_700_000_000_005;
const handleMessage = createWsMessageHandler({ disconnectSession: vi.fn(), sendToSession });
const route = {
  threadKey: QUEST_ID,
  questId: QUEST_ID,
  threadRefs: [{ threadKey: QUEST_ID, questId: QUEST_ID, source: "explicit" as const }],
};
type Assistant = Extract<BrowserIncomingMessage, { type: "assistant" }>;

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
});

beforeEach(() => {
  useStore.getState().reset();
  sendToSession.mockClear();
});
afterEach(cleanup);

function leaderSession(): SessionState {
  return {
    session_id: SESSION_ID,
    isOrchestrator: true,
    backend_type: "claude-sdk",
    model: "claude-opus",
    cwd: "/tmp/takode",
    tools: [],
    permissionMode: "default",
    claude_code_version: "",
    mcp_servers: [],
    agents: [],
    slash_commands: [],
    skills: [],
    total_cost_usd: 0,
    num_turns: 0,
    context_used_percent: 0,
    is_compacting: false,
    git_branch: "main",
    is_worktree: false,
    is_containerized: false,
    repo_root: "/tmp/takode",
    git_ahead: 0,
    git_behind: 0,
    total_lines_added: 0,
    total_lines_removed: 0,
  };
}

function doneQuest(overrides: Partial<Extract<QuestmasterTask, { status: "done" }>> = {}): QuestmasterTask {
  return {
    id: "completion-summary-quest",
    questId: QUEST_ID,
    version: 2,
    title: "Speed up quest writes",
    description: "Make quest writes fast.",
    status: "done",
    createdAt: 1,
    // The worker completes the quest after the leader's answer and before the
    // herd turn_end that starts the leader's wrap-up turn.
    completedAt: COMPLETED_AT,
    verificationItems: [],
    debrief: DEBRIEF,
    debriefTldr: TLDR,
    quizItems: [{ id: "why", question: "Why were writes slow?", answer: "Every write re-read the store." }],
    ...overrides,
  };
}

function assistant(id: string, text: string, historyIndex: number): Assistant {
  return {
    type: "assistant",
    timestamp: 1_700_000_000_000 + historyIndex,
    parent_tool_use_id: null,
    leaderThreadRole: "commentary",
    ...route,
    message: {
      id,
      type: "message",
      role: "assistant",
      model: "claude-opus",
      content: [{ type: "text", text }],
      stop_reason: "end_turn",
      usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    },
  };
}

/** An answered request followed by the Memory wrap-up turn the leader runs on the worker's turn_end. */
function wrapUpHistory(wrapUpText: string): BrowserIncomingMessage[] {
  const history: BrowserIncomingMessage[] = [];
  history.push({
    type: "user_message",
    id: "request-1",
    content: "Please speed up quest writes.",
    timestamp: 1_700_000_000_000,
    leaderUserMessageId: "u1",
    leaderResponseCoverageVersion: 1,
    ...route,
  });
  const answer = assistant("answer-1", "Writes are fast now; Memory is closing the quest.", history.length);
  answer.leaderThreadRole = "answer";
  answer.leaderAnswerUserMessageIds = ["u1"];
  answer.leaderAnswerObservedHistoryLength = history.length;
  history.push(answer);
  expect(finalizeRoutedLeaderResponseMessage({ id: SESSION_ID, messageHistory: history }, answer).finalized).toBe(true);
  history.push({
    type: "user_message",
    id: "herd-wrap-up",
    content: "1 event from 1 session\n\n#12 | turn_end | complete",
    timestamp: 1_700_000_000_010,
    agentSource: { sessionId: "herd-events", sessionLabel: "Herd Events" },
    ...route,
  });
  history.push(assistant("wrap-up", wrapUpText, history.length));
  return history;
}

/** A later human message in the quest thread and the leader's reply to it. */
function laterExchange(history: BrowserIncomingMessage[]): BrowserIncomingMessage[] {
  const later: BrowserIncomingMessage[] = [
    ...history,
    {
      type: "user_message",
      id: "later-request",
      content: "One more question about the writes.",
      timestamp: 1_700_000_000_020,
      ...route,
    },
  ];
  later.push(assistant("later-reply", "Here is the answer to the later question.", 21));
  return later;
}

function installHistory(history: BrowserIncomingMessage[], quest: QuestmasterTask | null): void {
  // Use the shared producer so the browser receives the normal thread window shape.
  const projection = buildLeaderThreadResponseState({ id: SESSION_ID, messageHistory: history }, QUEST_ID).projection;
  const sync = buildThreadWindowSync({
    messageHistory: history,
    threadKey: QUEST_ID,
    fromItem: 0,
    itemCount: 10,
    sectionItemCount: 10,
    visibleItemCount: 4,
    currentThreadResponseProjection: projection,
  });
  act(() => {
    handleMessage(SESSION_ID, { type: "session_init", session: leaderSession() });
    if (quest) useStore.getState().upsertQuestDetail(quest, { etag: '"summary"' });
    handleMessage(SESSION_ID, {
      type: "thread_window_sync",
      thread_key: QUEST_ID,
      entries: sync.entries,
      window: sync.window,
      response_state: sync.threadResponseProjection,
    });
  });
}

function wrapUpTurn(): HTMLElement {
  return screen.getByText(/turn_end/).closest<HTMLElement>("[data-turn-id]")!;
}

describe("MessageFeed quest completion summary", () => {
  it("shows the debrief TLDR above a quiz-only wrap-up through collapse toggles", () => {
    // The reported case: the wrap-up turn's only content is the Quiz directive.
    installHistory(wrapUpHistory(QUIZ_DIRECTIVE), doneQuest());
    render(<MessageFeed sessionId={SESSION_ID} threadKey={QUEST_ID} />);
    const turn = wrapUpTurn();
    const assertCardAboveQuiz = () => {
      const cards = within(turn).getAllByTestId("quest-completion-summary");
      expect(cards).toHaveLength(1);
      expect(cards[0]).toHaveTextContent(TLDR);
      const quiz = within(turn).getByRole("region", { name: "Quest quiz" });
      expect(cards[0].compareDocumentPosition(quiz) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    };

    assertCardAboveQuiz();
    // The latest turn starts expanded; collapsing must keep the card with the Quiz.
    fireEvent.click(within(turn).getByRole("button", { name: /Hide turn activity/ }));
    assertCardAboveQuiz();
    fireEvent.click(within(turn).getByRole("button", { name: /Show turn activity/ }));
    assertCardAboveQuiz();
    expect(screen.getAllByTestId("quest-completion-summary")).toHaveLength(1);

    fireEvent.click(within(turn).getByRole("button", { name: "Show full debrief" }));
    expect(within(turn).getByTestId("quest-completion-summary")).toHaveTextContent(DEBRIEF);
  });

  it("ends the thread with the card when the leader posted no Quiz", () => {
    installHistory(wrapUpHistory("Quest closed."), doneQuest({ quizItems: undefined }));
    render(<MessageFeed sessionId={SESSION_ID} threadKey={QUEST_ID} />);
    const cards = screen.getAllByTestId("quest-completion-summary");
    expect(cards).toHaveLength(1);
    const turn = wrapUpTurn();
    expect(turn).toContainElement(cards[0]);
    expect(cards[0]).toHaveTextContent(TLDR);
    fireEvent.click(within(turn).getByRole("button", { name: /Hide turn activity/ }));
    expect(within(turn).getByTestId("quest-completion-summary")).toHaveTextContent(TLDR);
  });

  it("places the card at the completion time, between an earlier answer and a later new result", () => {
    // The reported case: a leader answered, the quest completed, and an hour later
    // the leader posted a new result (an answer naming no message) in the same turn.
    // Ending the turn with the card put the older debrief under the newer result.
    const history = wrapUpHistory(QUIZ_DIRECTIVE);
    const laterResult = assistant("later-result", "The change is now merged.", history.length);
    laterResult.timestamp = COMPLETED_AT + 60 * 60_000;
    laterResult.leaderThreadRole = "answer";
    laterResult.leaderAnswerUserMessageIds = [];
    laterResult.leaderAnswerObservedHistoryLength = history.length;
    history.push(laterResult);
    expect(
      finalizeRoutedLeaderResponseMessage({ id: SESSION_ID, messageHistory: history }, laterResult).finalized,
    ).toBe(true);
    installHistory(history, doneQuest());
    render(<MessageFeed sessionId={SESSION_ID} threadKey={QUEST_ID} />);
    // The newer result folds the turn's earlier activity (the herd event), so find the turn by its request.
    const turn = document.querySelector<HTMLElement>('[data-turn-id="request-1"]')!;
    const assertTimeOrder = () => {
      const answer = within(turn).getByText("Writes are fast now; Memory is closing the quest.");
      const card = within(turn).getByTestId("quest-completion-summary");
      const result = within(turn).getByText("The change is now merged.");
      expect(answer.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(card.compareDocumentPosition(result) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // The first answer sits right under the request it answers, expanded or collapsed.
      expect(within(turn).getAllByTestId("thread-response-answer-reference")[0]).toHaveAttribute(
        "data-variant",
        "above",
      );
    };

    assertTimeOrder();
    fireEvent.click(within(turn).getByRole("button", { name: /Show turn activity/ }));
    assertTimeOrder();
    fireEvent.click(within(turn).getByRole("button", { name: /Hide turn activity/ }));
    assertTimeOrder();
    // In the collapsed card the result is marked as new, set off from the answer above it.
    const newResult = within(turn)
      .getAllByTestId("thread-response-answer-reference")
      .find((reference) => reference.dataset.variant === "new-result");
    expect(newResult).toBeDefined();
    expect(newResult!.closest('[data-testid="thread-response-current"]')).toHaveClass("border-t");
    expect(within(turn).getAllByRole("region", { name: "Quest quiz" })).toHaveLength(1);
  });

  it("folds the commentary before the Quest complete card when the card is the newest final", () => {
    // The quest completed after the leader's wrap-up note, so the card is the latest turn's
    // newest final: the note folds away while the answer and the card stay on screen.
    installHistory(wrapUpHistory("Memory is writing the debrief."), doneQuest({ completedAt: 1_700_000_000_100 }));
    render(<MessageFeed sessionId={SESSION_ID} threadKey={QUEST_ID} />);
    const turn = document.querySelector<HTMLElement>('[data-turn-id="request-1"]')!;
    expect(within(turn).queryByText("Memory is writing the debrief.")).not.toBeInTheDocument();
    expect(within(turn).getByText("Writes are fast now; Memory is closing the quest.")).toBeInTheDocument();
    expect(within(turn).getByTestId("quest-completion-summary")).toBeInTheDocument();

    fireEvent.click(within(turn).getByRole("button", { name: /Show turn activity/ }));
    expect(within(turn).getByText("Memory is writing the debrief.")).toBeInTheDocument();
  });

  it("keeps the card in the turn where the quest completed when later messages follow", () => {
    // The reported case: a later user message and the leader's reply must render
    // below the card instead of pushing it to the bottom of the thread. Leader turns
    // start at human messages, so the wrap-up herd event stays in the first turn.
    installHistory(laterExchange(wrapUpHistory("Quest closed.")), doneQuest({ quizItems: undefined }));
    render(<MessageFeed sessionId={SESSION_ID} threadKey={QUEST_ID} />);
    const card = screen.getByTestId("quest-completion-summary");
    const turns = Array.from(document.querySelectorAll<HTMLElement>(".turn-container[data-turn-id]"));
    expect(turns.map((turn) => turn.dataset.turnId)).toEqual(["request-1", "later-request"]);
    expect(turns[0]).toContainElement(card);
    expect(turns[1]).not.toContainElement(card);
  });

  it("shows the follow-up quests opened from the thread where they were opened, also with activity folded", () => {
    // The reported case: the leader filed a follow-up and said so only in commentary, which folds,
    // so the thread read as finished. Two filed one after the other share a line; the one filed from
    // the message that began a turn is named under that message already.
    const followUp = (questId: string, createdAt: number, startedFromMessageId?: string) => ({
      questId,
      kind: "has_follow_up" as const,
      explicit: true,
      createdAt,
      startedFromMessageId,
    });
    const relatedQuests = [
      followUp("q-71", 1_700_000_000_012),
      followUp("q-70", 1_700_000_000_011, "elsewhere"),
      followUp("q-72", 1_700_000_000_022),
      followUp("q-73", 1_700_000_000_023, "later-request"),
    ];
    act(() => useStore.getState().upsertQuestTitlePreview({ questId: "q-70", title: "The slow rest", version: 1 }));
    installHistory(
      laterExchange(wrapUpHistory("The rest goes on elsewhere.")),
      doneQuest({ quizItems: undefined, relatedQuests }),
    );
    render(<MessageFeed sessionId={SESSION_ID} threadKey={QUEST_ID} />);
    const [first, later] = Array.from(document.querySelectorAll<HTMLElement>(".turn-container[data-turn-id]"));
    const lines = (turn: HTMLElement) =>
      within(turn)
        .getAllByTestId("opened-follow-ups")
        .map((line) => line.textContent);
    const assertLines = () => {
      expect(lines(first)).toHaveLength(1);
      expect(lines(first)[0]).toMatch(/^Opened 2 follow-up quests:The slow rest.*q-71/);
      expect(lines(later)).toHaveLength(1);
      expect(lines(later)[0]).toMatch(/^Opened a follow-up quest: q-72/);
    };
    assertLines();
    for (const turn of [first, later]) {
      const toggle = within(turn).queryByRole("button", { name: /Hide turn activity/ });
      if (toggle) fireEvent.click(toggle);
    }
    expect(within(first).queryByText(/turn_end/)).not.toBeInTheDocument();
    assertLines();
  });

  it("lands a jump to a finished quest's result on the card, not on the message it names", () => {
    // The reported case: a quest-complete unread names the leader's last message before the
    // quest completed, here commentary. Opening it highlighted that commentary instead of the
    // Quest complete card the result is about.
    installHistory(wrapUpHistory("Final Memory is done."), doneQuest({ quizItems: undefined }));
    render(<MessageFeed sessionId={SESSION_ID} threadKey={QUEST_ID} />);
    const turn = wrapUpTurn();
    fireEvent.click(within(turn).getByRole("button", { name: /Hide turn activity/ }));
    act(() => {
      useStore.getState().requestScrollToMessage(SESSION_ID, "wrap-up");
      useStore.getState().setScrollToMessageLanding(SESSION_ID, "wrap-up", "quest-completion");
    });

    const cardSlot = screen.getByTestId("quest-completion-summary").closest("[data-feed-block-id]");
    expect(cardSlot).toHaveAttribute("data-feed-block-id", `quest-completion:${QUEST_ID}`);
    expect(cardSlot).toHaveClass("message-scroll-highlight");
    // The collapsed turn already shows the card, so the jump leaves it collapsed and the
    // commentary stays hidden.
    expect(within(turn).getByRole("button", { name: /Show turn activity/ })).toBeInTheDocument();
    expect(screen.queryByText("Final Memory is done.")).toBeNull();
  });

  it("lands on the named message when the quest shows no card", () => {
    // A reopened quest hides its card; the jump still lands near where the quest completed.
    installHistory(wrapUpHistory("Final Memory is done."), {
      ...doneQuest(),
      status: "in_progress",
    } as QuestmasterTask);
    render(<MessageFeed sessionId={SESSION_ID} threadKey={QUEST_ID} />);
    act(() => {
      useStore.getState().requestScrollToMessage(SESSION_ID, "wrap-up");
      useStore.getState().setScrollToMessageLanding(SESSION_ID, "wrap-up", "quest-completion");
    });

    expect(screen.queryByTestId("quest-completion-summary")).toBeNull();
    expect(screen.getByText("Final Memory is done.").closest(".message-scroll-highlight")).not.toBeNull();
  });

  it("lands on the answer after the named message when the quest shows no card", () => {
    // The reported case (a finished quest opened in its topic conversation, which draws no Quest
    // complete card): its result named the "Final Memory is done" commentary and Next landed there,
    // with the leader's answer below it. The jump now lands on that answer.
    const history = wrapUpHistory("Final Memory is done.");
    const followUp = assistant("follow-up-answer", "The hover swap has landed.", history.length);
    followUp.leaderThreadRole = "answer";
    history.push(followUp);
    installHistory(history, { ...doneQuest(), status: "in_progress" } as QuestmasterTask);
    render(<MessageFeed sessionId={SESSION_ID} threadKey={QUEST_ID} />);
    act(() => {
      useStore.getState().requestScrollToMessage(SESSION_ID, "wrap-up");
      useStore.getState().setScrollToMessageLanding(SESSION_ID, "wrap-up", "quest-completion");
    });

    expect(screen.queryByTestId("quest-completion-summary")).toBeNull();
    expect(screen.getByText("The hover swap has landed.").closest(".message-scroll-highlight")).not.toBeNull();
    expect(screen.getByText("Final Memory is done.").closest(".message-scroll-highlight")).toBeNull();
  });

  it("loads a missing quest record once and then shows the card", async () => {
    // The thread's opening description card and this card share one deduped request
    // for an uncached record; a current cached record needs no request at all.
    vi.mocked(api.getQuestValidated).mockClear();
    vi.mocked(api.getQuestValidated).mockResolvedValueOnce({ status: "fresh", etag: '"fresh"', data: doneQuest() });
    installHistory(wrapUpHistory("Quest closed."), null);
    render(<MessageFeed sessionId={SESSION_ID} threadKey={QUEST_ID} />);

    expect(await screen.findByTestId("quest-completion-summary")).toHaveTextContent(TLDR);
    expect(api.getQuestValidated).toHaveBeenCalledTimes(1);
    expect(api.getQuestValidated).toHaveBeenCalledWith(QUEST_ID, null);
  });

  it("follows the current quest record when the quest is reopened and completed again", () => {
    installHistory(wrapUpHistory(QUIZ_DIRECTIVE), doneQuest());
    render(<MessageFeed sessionId={SESSION_ID} threadKey={QUEST_ID} />);
    expect(screen.getByTestId("quest-completion-summary")).toHaveTextContent(TLDR);

    act(() => {
      useStore.getState().upsertQuestDetail({
        id: "completion-summary-quest",
        questId: QUEST_ID,
        version: 3,
        title: "Speed up quest writes",
        description: "Make quest writes fast.",
        status: "in_progress",
        createdAt: 1,
        sessionId: "worker",
        claimedAt: 3,
      });
    });
    expect(screen.queryByTestId("quest-completion-summary")).not.toBeInTheDocument();

    act(() => {
      useStore.getState().upsertQuestDetail(doneQuest({ version: 4, debriefTldr: "Reads are fast too." }));
    });
    expect(screen.getByTestId("quest-completion-summary")).toHaveTextContent("Reads are fast too.");
  });

  it("keeps each finished round's changes card where that round finished, below its Quest complete card", () => {
    // The user's decision: every round keeps its own changes card, while the Quest complete card
    // follows the current record and goes away when the quest is reopened. Round 1 finished in
    // the first turn; round 2 opened after the later request and finished at its end.
    const delivery = (id: string, recordedAt: number, sha: string, path: string) => ({
      id: id.repeat(32),
      recordedAt,
      actorSessionId: "worker",
      phaseOccurrenceId: "no-run",
      target: { repoRoot: "/repo", checkoutPath: "/repo", branch: "main", mode: "remote-backed" as const },
      targetHeadSha: sha,
      commits: [
        {
          sha,
          shortSha: sha.slice(0, 7),
          message: `Change ${path}`,
          timestamp: 1,
          additions: 5,
          deletions: 1,
          binaryFiles: 0,
          files: [{ path, additions: 5, deletions: 1 }],
        },
      ],
    });
    const rounds = [
      { openedAt: 1, closedAt: COMPLETED_AT, title: "Writes" },
      { openedAt: 1_700_000_000_015, title: "Reads" },
    ];
    const codeDeliveries = [
      delivery("a", 1_700_000_000_003, "1".repeat(40), "store.ts"),
      delivery("b", 1_700_000_000_025, "2".repeat(40), "reader.ts"),
    ];
    const commitShas = ["1".repeat(40), "2".repeat(40)];
    installHistory(laterExchange(wrapUpHistory("Quest closed.")), {
      id: "completion-summary-quest",
      questId: QUEST_ID,
      version: 3,
      title: "Speed up quest writes",
      description: "Make quest writes fast.",
      status: "in_progress",
      createdAt: 1,
      sessionId: "worker",
      claimedAt: 3,
      rounds,
      codeDeliveries,
      commitShas,
    } as QuestmasterTask);
    render(<MessageFeed sessionId={SESSION_ID} threadKey={QUEST_ID} />);
    const turn = (id: string) => document.querySelector<HTMLElement>(`.turn-container[data-turn-id="${id}"]`)!;
    // Reopened: no Quest complete card, but round 1's changes stay in the turn where it finished.
    expect(screen.queryByTestId("quest-completion-summary")).not.toBeInTheDocument();
    expect(screen.getAllByTestId("quest-round-changes")).toHaveLength(1);
    expect(within(turn("request-1")).getByTestId("quest-round-changes")).toHaveTextContent("Round 1 · Writes");

    act(() => {
      useStore.getState().upsertQuestDetail(
        doneQuest({
          version: 4,
          completedAt: 1_700_000_000_030,
          quizItems: undefined,
          rounds,
          codeDeliveries,
          commitShas,
        }),
      );
    });
    const later = turn("later-request");
    const complete = within(later).getByTestId("quest-completion-summary");
    const roundTwo = within(later).getByTestId("quest-round-changes");
    expect(roundTwo).toHaveTextContent("Round 2 · Reads");
    expect(roundTwo).toHaveTextContent("1 file changed · 1 commit");
    expect(complete.compareDocumentPosition(roundTwo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(turn("request-1")).getByTestId("quest-round-changes")).toHaveTextContent("Round 1 · Writes");
    expect(screen.getAllByTestId("quest-round-changes")).toHaveLength(2);
  });

  it.each([
    ["missing debrief", doneQuest({ debrief: undefined, debriefTldr: undefined })],
    ["cancelled quest", doneQuest({ cancelled: true })],
  ])("renders no card for a %s and keeps the Quiz", (_label, quest) => {
    installHistory(wrapUpHistory(QUIZ_DIRECTIVE), quest);
    render(<MessageFeed sessionId={SESSION_ID} threadKey={QUEST_ID} />);
    expect(screen.queryByTestId("quest-completion-summary")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Quest quiz" })).toBeInTheDocument();
  });

  it("shows the TLDR alone when the debrief adds nothing more", () => {
    installHistory(wrapUpHistory("Quest closed."), doneQuest({ debrief: TLDR }));
    render(<MessageFeed sessionId={SESSION_ID} threadKey={QUEST_ID} />);
    expect(screen.getByTestId("quest-completion-summary")).toHaveTextContent(TLDR);
    expect(screen.queryByRole("button", { name: "Show full debrief" })).not.toBeInTheDocument();
  });

  it("leads a side quest's card with the answer given where the user asked", async () => {
    // The quest was filed from a request the user asked in q-77, and the leader answered
    // it there. The server returns that answer; the card shows it, links to it, and keeps
    // the debrief behind the toggle.
    const answer = {
      messageId: "combined-answer",
      threadKey: "q-77",
      timestamp: COMPLETED_AT - 60_000,
      markdown: "Both checks agree.",
    };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ answer }));
    onTestFinished(() => fetchMock.mockRestore());
    const startedFrom = { sessionId: SESSION_ID, messageId: "compare-ask", threadKey: "q-77", timestamp: 1 };
    installHistory(wrapUpHistory("Quest closed."), doneQuest({ quizItems: undefined, relationships: { startedFrom } }));
    act(() =>
      useStore.getState().upsertQuestTitlePreview({ questId: "q-77", title: "Check the eval trend", version: 1 }),
    );
    render(<MessageFeed sessionId={SESSION_ID} threadKey={QUEST_ID} />);

    const card = screen.getByTestId("quest-completion-summary");
    await waitFor(() => expect(card).toHaveTextContent("Both checks agree."));
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/sessions/${SESSION_ID}/started-quests/${QUEST_ID}/answer`,
      expect.anything(),
    );
    expect(card).not.toHaveTextContent(TLDR);
    const answeredIn = within(card).getByTestId("quest-completion-answered-in");
    expect(answeredIn).toHaveTextContent("Answered in Check the eval trend");
    fireEvent.click(within(card).getByRole("button", { name: "Show debrief" }));
    expect(card).toHaveTextContent(DEBRIEF);
    fireEvent.click(answeredIn);
    expect(window.location.hash).toContain("/msg/combined-answer");
    expect(window.location.hash).toContain("thread=q-77");
  });
});
