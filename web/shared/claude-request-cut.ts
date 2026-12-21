/**
 * Sender of the notice that continues a turn after the provider cut its model request: a Claude request
 * that ran 10 minutes, or an Antigravity request that stalled (see `antigravityStalledRequestNotice`).
 */
export const CLAUDE_REQUEST_CUT_SOURCE = {
  sessionId: "system:claude-request-cut",
  sessionLabel: "Request cut off",
} as const;

/** The notice Claude gets (and the feed shows) when a cut request's turn continues at a lower effort. */
export function claudeRequestCutNotice(from: string, to: string): string {
  return (
    `[Request cut off] Your last model request ran for over 10 minutes and the provider cut it off, so its output was lost. ` +
    `Takode lowered your reasoning effort from ${from} to ${to} for the rest of this turn so the next request ` +
    `can finish in time; it returns to normal when the turn ends. Continue the work from where you left off. ` +
    `Do not repeat steps that already completed.`
  );
}

/**
 * The notice an Antigravity session gets (and the feed shows) when its model request stalled: Copilot sent
 * nothing for nearly 5 minutes, after which it drops the answer. `to` is null when the effort is already lowest.
 */
export function antigravityStalledRequestNotice(from: string, to: string | null): string {
  const effort = to
    ? `Takode lowered your reasoning effort from ${from} to ${to} for the rest of this turn; it returns to normal when the turn ends. `
    : `Your reasoning effort is already ${from}, its lowest level. `;
  return (
    `[Request cut off] Your last model request sent nothing for nearly 5 minutes, and GitHub Copilot drops an ` +
    `answer that stays silent that long, so its output was lost. Copilot's Gemini models send a tool call only once ` +
    `it is completely written, so one tool call that writes a long file can take longer than that. Write long files ` +
    `in several smaller parts (for example, create the file with its first sections and add the rest in further ` +
    `edits). ${effort}Continue the work from where you left off. Do not repeat steps that already completed.`
  );
}

/** The effort change a request-cut notice names, or null when the text does not have it. */
export function parseClaudeRequestCutNotice(content: string): { from: string; to: string } | null {
  const match = content.match(/effort from (\w+) to (\w+)/);
  return match ? { from: match[1], to: match[2] } : null;
}
