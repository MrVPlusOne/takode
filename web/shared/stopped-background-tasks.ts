/** A sub-agent (resumable after its process ends), a shell command, or another kind of background task. */
export type BackgroundTaskKind = "agent" | "shell" | "other";

/** A background task a session's Claude process last reported running, kept with the session. */
export interface LiveBackgroundTask {
  /** Claude's task id; for a sub-agent, the agent id `SendMessage` resumes it by. */
  id: string;
  description: string;
  kind: BackgroundTaskKind;
  /** A sub-agent started by another sub-agent. */
  nested?: boolean;
}

/** A background task that finished just before the process ended, its result still unread. */
export interface FinishedBackgroundTask {
  /** What Claude says of it, such as `Background command "make" completed (exit code 0)`. */
  summary: string;
  outputFile?: string;
}

export const FINISHED_TASKS_HEADING = "These background tasks had finished just before";

/** What the session reads: the results it missed, the sub-agents it can resume, and the rest it can only rerun. */
export function stoppedBackgroundTasksNotice(
  tasks: readonly LiveBackgroundTask[],
  finished: readonly FinishedBackgroundTask[] = [],
): string {
  const line = (task: LiveBackgroundTask) => `- ${task.description || "(no description)"}`;
  const agents = tasks.filter((task) => task.kind === "agent" && !task.nested);
  const nested = tasks.filter((task) => task.kind === "agent" && task.nested);
  const others = tasks.filter((task) => task.kind !== "agent");
  const lost = tasks.length > 0 ? ", and the background tasks it ran stopped with it" : "";
  const parts = [
    `Your Claude process ended (for example for a Takode restart or update)${lost}. Nothing you did caused this.`,
  ];
  if (finished.length > 0) {
    parts.push(
      [
        `${FINISHED_TASKS_HEADING}, and you may not have seen their results. Continue the work that waited for them:`,
        ...finished.map(({ summary, outputFile }) => `- ${summary}${outputFile ? ` Output: ${outputFile}` : ""}`),
      ].join("\n"),
    );
  }
  if (agents.length > 0) {
    parts.push(
      [
        "These sub-agents stopped; their transcripts are kept. Resume each one you still need with `SendMessage` to its ID, and tell it to check what it already did before redoing anything: the step it was in may have partly run.",
        ...agents.map((task) => `- \`${task.id}\`: ${task.description || "(no description)"}`),
      ].join("\n"),
    );
  }
  if (nested.length > 0) {
    parts.push(
      `${nested.length === 1 ? "1 sub-agent" : `${nested.length} sub-agents`} that your sub-agents started stopped too; a resumed sub-agent can resume its own.`,
    );
  }
  if (others.length > 0) {
    parts.push(
      [
        "These background commands stopped and cannot be resumed; rerun the ones you still need:",
        ...others.map(line),
        "",
        "If one of them was waiting for a `takode exec` command, that command keeps running on its machine until about 5 minutes after anything last asked about it (`takode exec status` counts), then Takode stops it and tells you: finding it still running now does not mean it survived.",
      ].join("\n"),
    );
  }
  return parts.join("\n\n");
}
