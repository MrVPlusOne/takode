import { type BatchItemView, type BatchView, batchProgress, formatBatchProgress } from "../../../shared/batches.js";

const MINUTE = 60_000;

/**
 * A quest's batch of 28 per-figure builds for the Playground, as `GET /api/batches` shows it:
 * 13 merged, 2 done waiting for the owner, 1 blocked, 8 running and 4 queued.
 */
export function playgroundFigureBatch(questId: string, now: number): BatchView {
  const keys = [
    "nerve-impulse",
    "oxygen-line",
    "turing-fish",
    "eye-optics",
    "skin-cells",
    "protein-fold",
    "maize-jumping",
    "mega-plate",
    "red-queen",
    "leaf-flash",
    "blood-vessels",
    "hydrogen-partners",
    "moving-valley",
    "sickle-race",
    "pea-coat",
    "dna-bands",
    "germinal-centre",
    "rotor-noise",
    "two-colour-reporter",
    "mitochondria",
    "ear-cooling",
    "lattice-fold",
    "oxygen-atp",
    "two-bells",
    "bubble-paradox",
    "random-drop",
    "proofreading-cost",
    "flag-model",
  ];
  const items: BatchItemView[] = keys.map((key, index) => {
    const base = { key, attempt: 1, queuedAt: now - 70 * MINUTE, model: "gpt-6.3-astra" };
    const session = { sessionId: `playground-batch-item-${index}`, sessionNum: 4106 + index };
    if (index < 13) {
      return {
        ...base,
        ...session,
        state: "done",
        decision: "merged",
        startedAt: now - (70 - index * 3) * MINUTE,
        endedAt: now - (55 - index * 3) * MINUTE,
        branch: `jiayi-wt-${4106 + index}`,
        commit: "4f1a9c2e7b3d",
        reportHead: `Done: upgraded the ${key} simulation and committed it; checked at phone and desktop width.`,
        archived: true,
      };
    }
    if (index < 15) {
      return {
        ...base,
        ...session,
        state: "done",
        startedAt: now - 30 * MINUTE,
        endedAt: now - (index - 12) * MINUTE,
        branch: `jiayi-wt-${4106 + index}`,
        commit: "9b2e04c1d8aa",
        reportHead: `Done: rebuilt the ${key} figure with draggable controls; one commit on its branch.`,
      };
    }
    if (index === 15) {
      return {
        ...base,
        ...session,
        state: "blocked",
        startedAt: now - 24 * MINUTE,
        endedAt: now - 2 * MINUTE,
        reportHead: "Blocked: the band positions in the source data disagree with the figure caption; which is right?",
      };
    }
    if (index < 24) {
      return { ...base, ...session, state: "running", startedAt: now - (20 - index + 16) * MINUTE };
    }
    return { ...base, state: "queued" };
  });
  const batch = { items: items as never };
  const progress = batchProgress(batch);
  return {
    id: "bt-playgrd1",
    name: "figures",
    questId,
    ownerSessionId: "playground-batch-owner",
    ownerNum: 4105,
    createdAt: now - 70 * MINUTE,
    defaults: { backend: "codex", model: "gpt-6.3-astra", worktree: true },
    pool: "fan-out",
    concurrency: 8,
    wake: "each",
    progress,
    progressText: formatBatchProgress(progress),
    items,
  };
}
