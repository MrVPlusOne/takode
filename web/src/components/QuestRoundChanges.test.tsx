// @vitest-environment jsdom
/**
 * Each finished round of a quest gets its own changes card in the quest's thread: one summary
 * row (files, commits, lines) that expands to the changed files, where a file opens the diff
 * view at that file. These tests drive the card from producer-shaped quest records (rounds and
 * recorded deliveries) the way the feed shows it.
 */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { QuestmasterTask } from "../types.js";
import type { CommitFileStats, QuestCodeDelivery } from "../../shared/quest-delivery.js";
import { useStore } from "../store.js";
import { createDeliveryFixtureClient } from "../test-fixtures/commit-delivery-fixture.js";

// The diff view itself is covered by its own tests; here it only records what it was asked to open.
vi.mock("./QuestCommitChip.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./QuestCommitChip.js")>()),
  QuestDeliveryModal: (props: { delivery: { id: string }; initialSha: string; initialFile?: string }) => (
    <div
      data-testid="opened-diff"
      data-delivery={props.delivery.id}
      data-sha={props.initialSha}
      data-file={props.initialFile ?? ""}
    />
  ),
}));

import {
  QuestChangesClientContext,
  QuestRoundChangesCard,
  useQuestRoundChangesSlots,
  type QuestChangesClient,
} from "./QuestRoundChanges.js";
import { QuestRecordFetchContext } from "./QuestSummaryCard.js";

const QUEST_ID = "q-77";

function commit(sha: string, message: string, files?: CommitFileStats[]) {
  const additions = files?.reduce((sum, file) => sum + file.additions, 0) ?? 7;
  const deletions = files?.reduce((sum, file) => sum + file.deletions, 0) ?? 2;
  return {
    sha,
    shortSha: sha.slice(0, 7),
    message,
    timestamp: 1,
    additions,
    deletions,
    binaryFiles: 0,
    ...(files ? { files } : {}),
  };
}

function delivery(id: string, recordedAt: number, commits: QuestCodeDelivery["commits"]): QuestCodeDelivery {
  return {
    id: id.repeat(32),
    recordedAt,
    actorSessionId: "worker",
    phaseOccurrenceId: "no-run",
    target: { repoRoot: "/repo", checkoutPath: "/repo", branch: "main", mode: "remote-backed" },
    targetHeadSha: commits.at(-1)!.sha,
    commits,
  };
}

const FIRST = delivery("a", 500, [
  commit("1".repeat(40), "Add the parser", [{ path: "src/parser.ts", additions: 40, deletions: 0 }]),
]);
// Round 2 landed twice; the second landing has two commits touching one file again.
const SECOND = delivery("b", 2_500, [
  commit("2".repeat(40), "Show the summary", [
    { path: "web/src/components/Summary.tsx", additions: 30, deletions: 4 },
    { path: "web/src/components/Summary.test.tsx", additions: 12, deletions: 0 },
  ]),
]);
const THIRD = delivery("c", 2_700, [
  commit("3".repeat(40), "Tidy the summary", [{ path: "web/src/components/Summary.tsx", additions: 2, deletions: 2 }]),
  commit("4".repeat(40), "Add the logo", [{ path: "assets/logo.png", additions: 0, deletions: 0, binary: true }]),
]);

function quest(overrides: Partial<Record<string, unknown>> = {}): QuestmasterTask {
  const deliveries = (overrides.codeDeliveries as QuestCodeDelivery[] | undefined) ?? [FIRST, SECOND, THIRD];
  return {
    id: `${QUEST_ID}-v5`,
    questId: QUEST_ID,
    version: 5,
    title: "Summary panel",
    createdAt: 1,
    status: "done",
    completedAt: 3_000,
    description: "",
    rounds: [
      { openedAt: 1, closedAt: 1_000, title: "Parser" },
      { openedAt: 2_000, title: "Summary" },
    ],
    commitShas: deliveries.flatMap((item) => item.commits.map((c) => c.sha)),
    codeDeliveries: deliveries,
    ...overrides,
  } as unknown as QuestmasterTask;
}

function showDetail(record: QuestmasterTask) {
  act(() => useStore.setState({ questDetails: new Map([[QUEST_ID, record]]) }));
}

function Providers({ children, client }: { children: ReactNode; client?: QuestChangesClient }) {
  const content = <QuestRecordFetchContext.Provider value={false}>{children}</QuestRecordFetchContext.Provider>;
  return client ? (
    <QuestChangesClientContext.Provider value={client}>{content}</QuestChangesClientContext.Provider>
  ) : (
    content
  );
}

function renderCard(round: number, client?: QuestChangesClient) {
  return render(
    <Providers client={client}>
      <QuestRoundChangesCard questId={QUEST_ID} round={round} />
    </Providers>,
  );
}

afterEach(() => {
  cleanup();
  useStore.setState({ questDetails: new Map() });
});

describe("useQuestRoundChangesSlots", () => {
  const slots = () =>
    renderHook(() => useQuestRoundChangesSlots(QUEST_ID), {
      wrapper: ({ children }) => <Providers>{children}</Providers>,
    }).result.current;

  it("gives every finished round a card at the time it finished", () => {
    showDetail(quest());
    expect(slots()).toEqual([
      { round: 1, at: 1_000 },
      { round: 2, at: 3_000 },
    ]);
  });

  it("keeps an earlier round's card after reopening, and none for the open round", () => {
    // The Quest complete card goes away when a quest is reopened; the round's changes card stays.
    showDetail(quest({ status: "in_progress", completedAt: undefined }));
    expect(slots()).toEqual([{ round: 1, at: 1_000 }]);
  });

  it("gives a cancelled quest's last round no card", () => {
    showDetail(quest({ cancelled: true }));
    expect(slots()).toEqual([{ round: 1, at: 1_000 }]);
  });

  it("waits for the full record, since a preview has no deliveries", () => {
    expect(slots()).toEqual([]);
  });
});

describe("QuestRoundChangesCard", () => {
  it("sums the round's landings into one row and lists each commit's files under its title", () => {
    showDetail(quest());
    renderCard(2);
    expect(screen.getByTestId("quest-round-changes-round").textContent).toBe("Round 2 · Summary");
    // Distinct files across both landings: Summary.tsx is counted once.
    const toggle = screen.getByTestId("quest-changes-toggle");
    expect(toggle.textContent).toContain("3 files changed · 3 commits");
    expect(toggle.textContent).toContain("+44");
    expect(toggle.textContent).toContain("−6");
    expect(screen.queryByTestId("quest-changes-files")).toBeNull();

    fireEvent.click(toggle);
    expect(screen.getAllByTestId("quest-changes-commit").map((row) => row.textContent)).toEqual([
      "Show the summary",
      "Tidy the summary",
      "Add the logo",
    ]);
    const files = screen.getAllByTestId("quest-changes-file");
    expect(files.map((row) => row.getAttribute("title"))).toEqual([
      "web/src/components/Summary.tsx",
      "web/src/components/Summary.test.tsx",
      "web/src/components/Summary.tsx",
      "assets/logo.png",
    ]);
    expect(files[3]!.textContent).toContain("binary");
  });

  it("opens the diff of the commit that changed a tapped file, at that file", () => {
    showDetail(quest());
    renderCard(2);
    fireEvent.click(screen.getByTestId("quest-changes-toggle"));
    fireEvent.click(screen.getAllByTestId("quest-changes-file")[2]!);
    const opened = screen.getByTestId("opened-diff");
    expect(opened.dataset.delivery).toBe(THIRD.id);
    expect(opened.dataset.sha).toBe("3".repeat(40));
    expect(opened.dataset.file).toBe("web/src/components/Summary.tsx");
  });

  it("shows only its own round's changes, with no round line for a one-round quest", () => {
    showDetail(quest());
    renderCard(1);
    expect(screen.getByTestId("quest-changes-toggle").textContent).toContain("1 file changed · 1 commit");

    cleanup();
    showDetail(quest({ rounds: undefined, codeDeliveries: [FIRST] }));
    renderCard(1);
    expect(screen.queryByTestId("quest-round-changes-round")).toBeNull();
    expect(screen.getByTestId("quest-changes-toggle").textContent).toContain("1 file changed");
  });

  it("says a round without deliveries changed no code", () => {
    showDetail(quest({ codeDeliveries: [SECOND] }));
    renderCard(1);
    expect(screen.getByTestId("quest-changes-none").textContent).toBe("No code changes");
  });

  it("shows nothing for a round whose changes are unknown, but still shows rounds with deliveries", () => {
    // Commits recorded before deliveries existed belong to no delivery, so a round without
    // deliveries may have made them: "No code changes" could be wrong.
    showDetail(quest({ codeDeliveries: [SECOND], commitShas: ["9".repeat(40), "2".repeat(40)] }));
    renderCard(1);
    expect(screen.queryByTestId("quest-round-changes")).toBeNull();
    cleanup();
    renderCard(2);
    expect(screen.getByTestId("quest-changes-toggle").textContent).toContain("2 files changed");
  });

  it("reads an older delivery's file list once, and says when it cannot", async () => {
    const legacy = delivery("d", 2_500, [commit("5".repeat(40), "Older delivery"), commit("6".repeat(40), "Gone")]);
    const files = vi.fn(async () => ({
      commits: [
        { sha: "5".repeat(40), files: [{ path: "a.ts", additions: 7, deletions: 2 }] },
        { sha: "6".repeat(40), files: null },
      ],
    }));
    showDetail(quest({ codeDeliveries: [legacy] }));
    renderCard(2, { files, delivery: createDeliveryFixtureClient() });
    // Until every commit's files are known, the row names no file count.
    expect(screen.getByTestId("quest-changes-toggle").textContent).toContain("Changes · 2 commits");
    fireEvent.click(screen.getByTestId("quest-changes-toggle"));
    await waitFor(() => expect(screen.getByText("File list unavailable. Open the commit")).toBeTruthy());
    expect(screen.getAllByTestId("quest-changes-file").map((row) => row.getAttribute("title"))).toEqual(["a.ts"]);
    expect(files).toHaveBeenCalledTimes(1);
    expect(files).toHaveBeenCalledWith(QUEST_ID, legacy.id);
  });
});
