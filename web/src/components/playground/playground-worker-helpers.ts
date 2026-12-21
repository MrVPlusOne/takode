import type { SessionHelper } from "../../../shared/session-helpers.js";

const MINUTE = 60_000;

const EPISODES = [
  ["Replicators", "I reproduced a counting bug: a copy split by an insertion still counts as two whole copies."],
  ["A boiling soup", "Both sketches hold 17 ms frames at phone width with a 4x CPU slowdown."],
  ["Batteries on a membrane", "The retest passed; the locked-turbine case now keeps a small proton leak."],
  ["Four letters", "Checked the 36 and 190 code-table layouts with a second method."],
  ["Folding", "Three contact limits cut the candidate chains from 1,832 to 5."],
  ["Gene switches", "The valley sketch takes 50 ms per frame on terrain changes; simplifying it."],
  ["The great merger", "Replaced the flying gold dots with diffusing hydrogen the reader can drag."],
  ["Shuffling genes", "Separating playback cost from continuous dragging in the report."],
  ["No blueprint", "The flag sketch reached 33 ms in one run; checking key presses for stalls."],
  ["From mouse to whale", "Both sketches run; reducing repeated drawing before the second slowdown test."],
  ["Two learning machines", "The germinal-centre example separates lineage changes from binding changes."],
  ["Bodies that age", "The second prototype lets the reader drag the onset month."],
  ["Old rules", "A third of the searches still miss after 30 steps; contrasting a never-repeat search."],
  ["What comes next", "Raising one plant gains 31 beams of light and its neighbour loses 31."],
] as const;

/**
 * A worker waiting on one background shell that started a `codex exec` reviewer per episode,
 * as the quest card and waiting preview show them: the shell, then each reviewer with its task
 * and latest message.
 */
export function playgroundReviewerHelpers(now: number): SessionHelper[] {
  const started = now - 7 * MINUTE;
  return [
    {
      id: "playground-shell",
      kind: "command",
      program: "Background command",
      task: "Run 14 episode simulation reviewers in parallel",
      startedAt: started,
    },
    ...EPISODES.map(
      ([title, doing], index): SessionHelper => ({
        id: `pid:${4000 + index}`,
        kind: "agent",
        program: "codex exec",
        task: `You are the simulation reviewer for episode ${index + 1} of the course ("${title}"). First read the shared brief and follow it exactly.`,
        startedAt: started + (index + 1) * 2_000,
        doing,
      }),
    ),
  ];
}

/** A helper session's own sub-agent, for a card that lists helpers of more than one session. */
export function playgroundSubagentHelper(now: number): SessionHelper {
  return {
    id: "playground-subagent",
    kind: "subagent",
    program: "Claude sub-agent",
    task: "Check every episode's links",
    startedAt: now - 2 * MINUTE,
    doing: "WebFetch https://example.org/reference",
  };
}
