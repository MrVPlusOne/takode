// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import type { SessionNotification } from "../types.js";

const mockHoldNotificationProceed = vi.fn();

vi.mock("../api.js", () => ({
  api: { holdNotificationProceed: (...args: unknown[]) => mockHoldNotificationProceed(...args) },
}));

const mockAskStanding = vi.fn();
vi.mock("./AttentionLaterControl.js", () => ({ useAskStanding: () => mockAskStanding() }));

import { useStore } from "../store.js";
import { defaultAnswerLabels, NeedsInputProceedLine } from "./NeedsInputProceedLine.js";

const PROCEED_AT = new Date(2026, 11, 21, 16, 10).getTime();

const question: SessionNotification = {
  id: "n-3",
  category: "needs-input",
  summary: "Build the rain check next?",
  suggestedAnswers: ["Build it", "Not yet"],
  defaultAnswer: "Build it",
  proceedAt: PROCEED_AT,
  timestamp: PROCEED_AT - 30 * 60_000,
  messageId: null,
  done: false,
};

function renderLine(notification: SessionNotification) {
  useStore.setState({ sessionNotifications: new Map([["s1", [notification]]]) });
  return render(<NeedsInputProceedLine sessionId="s1" notification={notification} />);
}

beforeEach(() => {
  mockHoldNotificationProceed.mockReset();
  mockAskStanding.mockReset().mockReturnValue(null);
});

// The card says what the agent goes ahead with and when, and Wait for me keeps it waiting instead.
describe("NeedsInputProceedLine", () => {
  it("shows the plan and holds it on Wait for me", async () => {
    mockHoldNotificationProceed.mockResolvedValue({ ok: true, notification: { ...question, proceedHeldAt: 1 } });
    renderLine(question);

    expect(screen.getByTestId("needs-input-proceed-line")).toHaveTextContent("Goes ahead with “Build it” at");
    fireEvent.click(screen.getByRole("button", { name: "Wait for me" }));

    await waitFor(() => expect(mockHoldNotificationProceed).toHaveBeenCalledWith("s1", "n-3"));
    await waitFor(() => expect(useStore.getState().sessionNotifications.get("s1")?.[0]?.proceedHeldAt).toBe(1));
  });

  it("after the agent went ahead, says nothing lands before the answer and offers Stop and wait", () => {
    renderLine({ ...question, proceededAt: PROCEED_AT, guardedQuestIds: ["q-12"] });
    expect(screen.getByTestId("needs-input-proceed-line")).toHaveTextContent("nothing lands until you answer");
    expect(screen.getByRole("button", { name: "Stop and wait" })).toBeInTheDocument();
  });

  // A question tied to no quest cannot be guarded, so the card does not promise it.
  it("promises nothing about landing when no quest is guarded", () => {
    renderLine({ ...question, proceededAt: PROCEED_AT });
    expect(screen.getByTestId("needs-input-proceed-line")).toHaveTextContent("your answer still counts");
  });

  // A replacement without a default of its own still shows that work went ahead and offers Stop and wait.
  it("shows the went-ahead state a replacement carries", () => {
    renderLine({
      ...question,
      defaultAnswer: undefined,
      proceededAt: PROCEED_AT,
      guardedQuestIds: ["q-12"],
      replaces: "n-2",
    });
    expect(screen.getByTestId("needs-input-proceed-line")).toHaveTextContent(
      "Went ahead with the earlier question's default",
    );
    expect(screen.getByRole("button", { name: "Stop and wait" })).toBeInTheDocument();
  });

  // A replacement with a default of its own still names the earlier default: its own never went ahead.
  it("names the earlier default on a replacement with a default of its own", () => {
    renderLine({ ...question, defaultAnswer: "Not yet", proceededAt: PROCEED_AT, replaces: "n-2" });
    expect(screen.getByTestId("needs-input-proceed-line")).toHaveTextContent(
      "Went ahead with the earlier question's default",
    );
  });

  it("shows only that the agent waits once the user held it", () => {
    renderLine({ ...question, proceededAt: PROCEED_AT, proceedHeldAt: PROCEED_AT + 1 });
    expect(screen.getByTestId("needs-input-proceed-line")).toHaveTextContent("The agent waits for your answer");
    expect(screen.queryByRole("button")).toBeNull();
  });

  // Later and snooze don't stop a default (the user's decision): the line says so beside Wait for me.
  it("says a snoozed question still goes ahead", () => {
    renderLine({ ...question, snoozedUntil: PROCEED_AT + 60 * 60_000 });
    expect(screen.getByTestId("needs-input-proceed-line")).toHaveTextContent("Snoozed, but goes ahead with “Build it”");
    expect(screen.getByRole("button", { name: "Wait for me" })).toBeInTheDocument();
  });

  it("says a question in Later still goes ahead", () => {
    mockAskStanding.mockReturnValue({ inLater: true, lookedAt: true });
    renderLine(question);
    expect(screen.getByTestId("needs-input-proceed-line")).toHaveTextContent(
      "In Later, but goes ahead with “Build it”",
    );
    expect(screen.getByRole("button", { name: "Wait for me" })).toBeInTheDocument();
  });

  it("shows nothing for a question without a default", () => {
    const { container } = renderLine({ ...question, defaultAnswer: undefined, proceedAt: undefined });
    expect(container).toBeEmptyDOMElement();
  });

  it("names the question of each default when there are several", () => {
    expect(
      defaultAnswerLabels({
        ...question,
        defaultAnswer: undefined,
        questions: [
          { prompt: "Run the smoke?", suggestedAnswers: ["Yes", "No"] },
          { prompt: "Build the judge?", suggestedAnswers: ["Build it", "No"], defaultAnswer: "Build it" },
        ],
      }),
    ).toEqual(["“Build it” (question 2)"]);
  });
});
