import { useEffect } from "react";
import { projectQuestDelivery, type QuestCodeDelivery } from "../../../shared/quest-delivery.js";
import { useStore } from "../../store.js";
import type { QuestCommitLookup } from "../../api.js";
import { QuestChangesClientContext, type QuestChangesClient } from "../QuestRoundChanges.js";
import { message, messageTimestamp, QuestThread } from "./PlaygroundQuestSummaryCards.js";
import { Card, Section } from "./shared.js";

const ROUNDS_QUEST_ID = "q-9041";
const NO_CODE_QUEST_ID = "q-9042";

function commit(sha: string, message: string, files: Array<[path: string, additions: number, deletions: number]>) {
  return {
    sha,
    shortSha: sha.slice(0, 7),
    message,
    timestamp: messageTimestamp(1),
    additions: files.reduce((sum, [, additions]) => sum + additions, 0),
    deletions: files.reduce((sum, [, , deletions]) => sum + deletions, 0),
    binaryFiles: 0,
    comparison: { method: "first-parent-v1" as const, baseSha: "0".repeat(40), parentCount: 1 },
    files: files.map(([path, additions, deletions]) => ({ path, additions, deletions })),
  };
}

function delivery(id: string, recordedAt: number, commits: QuestCodeDelivery["commits"]): QuestCodeDelivery {
  return {
    id: id.repeat(32),
    recordedAt,
    actorSessionId: "playground-worker",
    phaseOccurrenceId: "playground-work",
    target: { repoRoot: "/playground/repo", checkoutPath: "/playground/repo", branch: "main", mode: "remote-backed" },
    targetHeadSha: commits.at(-1)!.sha,
    commits,
  };
}

// Round 1 landed once; round 2 landed twice (Work, a checkpoint, then more Work).
const DELIVERIES = [
  delivery("d", messageTimestamp(1), [
    commit("1".repeat(40), "feat(quests): serve quest reads from memory", [
      ["web/server/quest-store.ts", 84, 31],
      ["web/server/quest-store-cache.ts", 120, 0],
      ["web/server/quest-store.test.ts", 46, 3],
    ]),
  ]),
  delivery("e", messageTimestamp(4), [
    commit("2".repeat(40), "perf(quests): write only the changed quest file", [
      ["web/server/quest-store.ts", 22, 40],
      ["web/server/quest-files.ts", 61, 0],
    ]),
  ]),
  delivery("f", messageTimestamp(4) + 20_000, [
    commit("3".repeat(40), "test(quests): cover concurrent writes", [["web/server/quest-files.test.ts", 73, 0]]),
  ]),
];

const history = [
  message(ROUNDS_QUEST_ID, "human", "rounds-ask", "Quest reads are slow. Can you make them fast?", 0),
  message(
    ROUNDS_QUEST_ID,
    "assistant",
    "rounds-reads",
    "Reads now come from memory; the worker is closing round 1.",
    1,
  ),
  message(ROUNDS_QUEST_ID, "herd", "rounds-done-1", "1 event from 1 session\n\n#12 | turn_end | quest completed", 2),
  message(ROUNDS_QUEST_ID, "human", "rounds-again", "Writes still take 100 ms. Fix those too.", 3),
  message(ROUNDS_QUEST_ID, "assistant", "rounds-writes", "Writes now touch only the changed quest's file.", 4),
  message(ROUNDS_QUEST_ID, "herd", "rounds-done-2", "1 event from 1 session\n\n#12 | turn_end | quest completed", 5),
];

const noCodeHistory = [
  message(NO_CODE_QUEST_ID, "human", "nocode-ask", "Why did yesterday's eval drop?", 0),
  message(
    NO_CODE_QUEST_ID,
    "assistant",
    "nocode-answer",
    "A tokenizer change shortened every prompt; no code needed.",
    1,
  ),
  message(NO_CODE_QUEST_ID, "herd", "nocode-done", "1 event from 1 session\n\n#12 | turn_end | quest completed", 2),
];

/** Serves the fixture commits' diffs, so tapping a file opens a real diff view without a server. */
const CLIENT: QuestChangesClient = {
  files: async (_questId, deliveryId) => {
    const record = DELIVERIES.find((item) => item.id === deliveryId)!;
    return { commits: record.commits.map(({ sha, files }) => ({ sha, files: files ?? null })) };
  },
  delivery: {
    delivery: async (questId, deliveryId) =>
      projectQuestDelivery(questId, DELIVERIES.find((item) => item.id === deliveryId)!),
    commit: async (_questId, _deliveryId, sha, _review, includeDiff): Promise<QuestCommitLookup> => {
      const found = DELIVERIES.flatMap((item) => item.commits).find((item) => item.sha === sha)!;
      const diff = found.files!.map(
        ({ path, additions }) =>
          `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1,${additions} @@\n-// before\n${Array.from(
            { length: Math.min(additions, 6) },
            (_, line) => `+// line ${line + 1} of ${path}\n`,
          ).join("")}`,
      );
      return { ...found, available: true, ...(includeDiff ? { diff: diff.join(""), truncated: false } : {}) };
    },
    review: async () => ({ snapshots: [], commitShas: [] }),
  },
};

export function PlaygroundQuestRoundChanges() {
  useEffect(() => {
    useStore.setState((state) => ({
      questDetails: new Map(state.questDetails)
        .set(ROUNDS_QUEST_ID, {
          id: "playground-round-changes",
          questId: ROUNDS_QUEST_ID,
          version: 4,
          title: "Faster quest store",
          description: "Make quest reads and writes fast.",
          status: "done",
          createdAt: 1,
          completedAt: messageTimestamp(4) + 40_000,
          verificationItems: [],
          debriefTldr: "- Quest writes now touch only the changed quest's file and take about 5 ms.",
          rounds: [
            { openedAt: 1, closedAt: messageTimestamp(1) + 30_000, title: "Faster quest reads" },
            { openedAt: messageTimestamp(3) - 1, title: "Faster quest writes" },
          ],
          codeDeliveries: DELIVERIES,
          commitShas: DELIVERIES.flatMap((item) => item.commits.map((entry) => entry.sha)),
        })
        .set(NO_CODE_QUEST_ID, {
          id: "playground-round-no-code",
          questId: NO_CODE_QUEST_ID,
          version: 2,
          title: "Eval drop on Tuesday",
          description: "Find out why the eval dropped.",
          status: "done",
          createdAt: 1,
          completedAt: messageTimestamp(1) + 30_000,
          verificationItems: [],
          debriefTldr: "- A tokenizer change shortened every prompt; the eval itself is fine.",
        }),
    }));
  }, []);

  return (
    <Section
      title="Quest Round Changes"
      description="Every finished round of a quest gets its own changes card where the round finished, below the Quest complete card when it is the latest round: files, commits and lines changed in one row, which expands to each file with its counts; tapping a file opens the diff view at that file. A reopened quest loses its Quest complete card but keeps earlier rounds' changes cards. A round without code says so."
    >
      <QuestChangesClientContext.Provider value={CLIENT}>
        <div className="grid min-w-0 gap-4 xl:grid-cols-2">
          <Card label="Two rounds · each round's changes where it finished (round 2 landed twice)">
            <QuestThread questId={ROUNDS_QUEST_ID} history={history} testId="playground-round-changes" />
          </Card>
          <Card label="Investigation · no code changes">
            <QuestThread questId={NO_CODE_QUEST_ID} history={noCodeHistory} testId="playground-round-no-code" />
          </Card>
        </div>
      </QuestChangesClientContext.Provider>
    </Section>
  );
}
