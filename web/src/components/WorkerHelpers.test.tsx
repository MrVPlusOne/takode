// @vitest-environment jsdom
import { fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildLeaderThreadRowsFromSummaries } from "../../shared/leader-projection.js";
import type { SessionHelper } from "../../shared/session-helpers.js";
import { useStore } from "../store.js";
import { QuestThreadFeedChips } from "./QuestThreadBanner.js";
import { helperTaskLabels, useWorkerHelpers } from "./WorkerHelpers.js";

const getSessionHelpers = vi.fn();
vi.mock("../api.js", () => ({
  api: { getSessionHelpers: (...args: unknown[]) => getSessionHelpers(...args) },
}));

function helper(id: string, task: string, overrides: Partial<SessionHelper> = {}): SessionHelper {
  return { id, kind: "agent", program: "codex exec", task, startedAt: Date.now() - 3 * 60_000, ...overrides };
}

describe("helperTaskLabels", () => {
  it("drops the opening that helpers started from one template share, keeping the last shared word", () => {
    // Fourteen reviewers, one per episode, all begin "You are the simulation reviewer for episode";
    // truncated, every row would read the same. Episode 1 and 10 also share the "1".
    const labels = helperTaskLabels([
      helper("a", "You are the simulation reviewer for episode 1 of the course"),
      helper("b", "You are the simulation reviewer for episode 10 of the course"),
      helper("c", "Summarize the reports", { program: "claude -p" }),
    ]);
    expect([...labels.values()]).toEqual([
      "…episode 1 of the course",
      "…episode 10 of the course",
      "Summarize the reports",
    ]);
  });

  it("keeps tasks whole when what they share is short or all there is", () => {
    const short = helperTaskLabels([helper("a", "Review apples"), helper("b", "Review bananas")]);
    expect([...short.values()]).toEqual(["Review apples", "Review bananas"]);
    const same = helperTaskLabels([
      helper("a", "Run the same long shared task again"),
      helper("b", "Run the same long shared task again"),
    ]);
    expect([...same.values()]).toEqual(["Run the same long shared task again", "Run the same long shared task again"]);
  });
});

describe("quest Work card helpers", () => {
  beforeEach(() => {
    useStore.getState().reset();
    getSessionHelpers.mockReset();
  });

  it("lists the helpers each of the quest's sessions runs inside itself under their chips", async () => {
    // The user saw only "Worker #4100" while that worker ran 14 `codex exec` reviewers. The card
    // now lists them under the worker chips, with each one's task, running time and latest
    // message, and names the session when more than one of the quest's sessions runs helpers.
    getSessionHelpers.mockImplementation(async (sessionId: string) => ({
      sessionId,
      helpers:
        sessionId === "worker"
          ? [
              helper("pid:1", "Review episode 1", { doing: "Both sketches run" }),
              helper("t1", "Audit the glossary", { kind: "subagent", program: "Claude sub-agent" }),
            ]
          : [helper("pid:2", "Draft the launch post", { program: "claude -p" })],
    }));
    const row = buildLeaderThreadRowsFromSummaries({
      activeBoard: [
        {
          questId: "q-9001",
          title: "Course simulation upgrades",
          status: "WORKING",
          worker: "worker",
          workerNum: 10,
          waitFor: ["#11"],
          createdAt: 1,
          updatedAt: 2,
          journey: { mode: "active", phaseIds: ["work", "memory"], currentPhaseId: "work", activePhaseIndex: 0 },
        },
      ],
      completedBoard: [],
      threadSummaries: [],
      quests: [],
      rowSessionStatuses: {
        "q-9001": {
          worker: { sessionId: "worker", sessionNum: 10, status: "idle" },
          reviewer: null,
          helpers: [{ sessionId: "helper-a", sessionNum: 11, status: "running" }],
        },
      },
    })[0];
    render(<QuestThreadFeedChips row={row} threadKey="q-9001" />);
    // Nothing is fetched until the card opens.
    expect(getSessionHelpers).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("quest-thread-journey-hover-target"));
    const list = within(await screen.findByTestId("worker-helper-list"));
    expect(getSessionHelpers.mock.calls.map(([id]) => id)).toEqual(["worker", "helper-a"]);
    expect(list.getByText("Helpers · 3 running")).toBeInTheDocument();
    expect(list.getByText("#10")).toBeInTheDocument();
    expect(list.getByText("#11")).toBeInTheDocument();
    const rows = list.getAllByTestId("worker-helper-row").map((row) => row.textContent);
    expect(rows).toEqual([
      "codex execReview episode 13mBoth sketches run",
      "sub-agentAudit the glossary3m",
      "claude -pDraft the launch post3m",
    ]);
  });
});

describe("useWorkerHelpers", () => {
  // The worker preview is mounted anew when it moves under a leader's next turn; its helper tab
  // used to vanish until the server answered again, about 300 ms later.
  it("starts a new mount from the last answer, and only while that is recent", async () => {
    const answer = { sessionId: "mover", helpers: [helper("pid:9", "Sweep the tests")] };
    getSessionHelpers.mockReset().mockResolvedValue(answer);
    const mount = () => renderHook(() => useWorkerHelpers([{ sessionId: "mover", sessionNum: 12 }]));
    const first = mount();
    expect(first.result.current).toBeNull();
    await waitFor(() => expect(first.result.current?.[0]?.helpers).toEqual(answer.helpers));
    first.unmount();

    getSessionHelpers.mockReturnValue(new Promise(() => {}));
    const second = mount();
    expect(second.result.current?.[0]?.helpers).toEqual(answer.helpers);
    second.unmount();

    const later = Date.now() + 60_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(later);
    expect(mount().result.current).toBeNull();
    clock.mockRestore();
  });
});
