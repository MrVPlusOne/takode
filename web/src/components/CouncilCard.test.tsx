// @vitest-environment jsdom
import { act, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import type { CouncilView } from "../../shared/council.js";
import { CouncilCard } from "./CouncilCard.js";
import { MessageBubble } from "./MessageBubble.js";

const getCouncil = vi.hoisted(() => vi.fn());

vi.mock("../api.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../api.js")>();
  return { ...original, api: { ...original.api, getCouncil } };
});

const MINUTE = 60_000;
const members = [
  { backend: "claude" as const, model: "fable" },
  { backend: "codex" as const },
  { backend: "antigravity" as const },
];

function council(overrides: Partial<CouncilView> = {}): CouncilView {
  const now = Date.now();
  return {
    id: "ac-1",
    title: "Where next",
    threadKey: "q-7",
    askerSessionId: "asker",
    askerNum: 7,
    phase: "answer",
    createdAt: now - 5 * MINUTE,
    members: [
      {
        key: "claude",
        name: "Claude",
        backend: "claude",
        model: "fable",
        sessionNum: 11,
        working: true,
        since: now - 5 * MINUTE,
        answers: {},
      },
      {
        key: "codex",
        name: "Codex",
        backend: "codex",
        sessionId: "codex-session",
        sessionNum: 12,
        working: false,
        answers: { answer: { at: now, ms: 4 * MINUTE, chars: 10 } },
      },
      {
        key: "antigravity",
        name: "Gemini",
        backend: "antigravity",
        sessionNum: 13,
        working: false,
        answers: {},
        missing: { round: "answer", reason: "made no progress for 15 minutes twice" },
      },
    ],
    ...overrides,
  };
}

/** The card asks the server while the council runs, and stops once it is over. */
describe("CouncilCard", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    getCouncil.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it("names every member before the council has loaded, then shows the round and what each does", async () => {
    let answer: (value: { council: CouncilView }) => void = () => {};
    getCouncil.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    render(<CouncilCard councilId="ac-1" title="Where next" members={members} />);
    expect(screen.getAllByTestId("council-member").map((row) => row.textContent)).toEqual([
      "Claudefable",
      "Codex",
      "Gemini",
    ]);

    await act(async () => answer({ council: council() }));
    // Gemini dropped out, so the round waits for two.
    expect(screen.getByTestId("council-progress")).toHaveTextContent("Round 1 of 3: answering, 1 of 2 done · 5m");
    const [claude, codex, gemini] = screen.getAllByTestId("council-member");
    expect(claude).toHaveTextContent("answering 5m");
    expect(codex).toHaveTextContent("answered 4m");
    expect(gemini).toHaveTextContent("dropped out: made no progress for 15 minutes twice");
    expect(screen.getByLabelText("Open Codex's conversation")).toBeInTheDocument();
  });

  // Two members of one provider: the card tells them apart by their own names and keys.
  it("shows members that share a provider under their own names", async () => {
    const [claude] = council().members;
    const sharing = [
      { ...claude!, key: "skeptical", name: "Skeptical Fable" },
      {
        ...claude!,
        key: "opus-5.6",
        name: "Opus 5.6",
        working: false,
        answers: { answer: { at: 0, ms: 2 * MINUTE, chars: 1 } },
      },
    ];
    getCouncil.mockResolvedValue({ council: council({ members: sharing }) });
    render(<CouncilCard councilId="ac-1" title="Where next" members={sharing} />);
    expect(await screen.findByText("answered 2m")).toBeInTheDocument();
    const [skeptical, opus] = screen.getAllByTestId("council-member");
    expect(skeptical).toHaveTextContent(/^Skeptical Fable.*answering/);
    expect(opus).toHaveTextContent(/^Opus 5\.6.*answered/);
    // "Skeptical Fable" already says the model.
    expect(skeptical).not.toHaveTextContent("fable");
  });

  it("keeps asking while the council runs and stops when it is over", async () => {
    getCouncil.mockResolvedValue({ council: council() });
    render(<CouncilCard councilId="ac-1" title="Where next" members={members} />);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(getCouncil).toHaveBeenCalledTimes(2);
    getCouncil.mockResolvedValue({ council: council({ phase: "done", endedAt: Date.now() }) });
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(screen.getByTestId("council-progress")).toHaveTextContent(/^Merged after 5m/);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(getCouncil).toHaveBeenCalledTimes(3);
  });

  it("says so when the server no longer has the council's record", async () => {
    getCouncil.mockRejectedValue(new Error("No council ac-gone on record"));
    render(<CouncilCard councilId="ac-gone" title="Where next" members={members} />);
    expect(await screen.findByText("Its record is no longer kept")).toBeInTheDocument();
  });

  it("is what a council's feed row renders", async () => {
    getCouncil.mockResolvedValue({ council: council() });
    render(
      <MessageBubble
        message={{
          id: "council-ac-1",
          role: "system",
          content: "Where next",
          timestamp: 1,
          metadata: { council: { councilId: "ac-1", members } },
        }}
      />,
    );
    expect(await screen.findByLabelText("AI council: Where next")).toBeInTheDocument();
  });
});
