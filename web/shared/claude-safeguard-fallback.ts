/** Sender of the notice that a session's turn goes on with another model after its own model's safeguards stopped it. */
export const CLAUDE_SAFEGUARD_SOURCE = {
  sessionId: "system:claude-safeguard-fallback",
  sessionLabel: "Model switched",
} as const;

/** What Anthropic's refusal categories are called in a sentence; others show without a name. */
const CATEGORY_NAMES: Record<string, string> = {
  frontier_llm: "frontier AI development",
  bio: "biology",
  cyber: "cybersecurity",
  cryptanalysis: "cryptography research",
};

export interface SafeguardSwitch {
  /** The model whose safeguards stopped the request, and the one that goes on, as people call them ("Opus 5.6"). */
  from: string;
  to: string;
  /** The model the session returns to, and after how many turns. */
  chosen: string;
  turns: number;
  category: string | null;
}

/**
 * The notice of a switch, for the feed and, unless Claude Code already continued the turn itself
 * (`continued`), for the model that takes over.
 */
export function claudeSafeguardNotice(change: SafeguardSwitch, { continued }: { continued: boolean }): string {
  const topic = categoryNote(change.category);
  return (
    `[Model switched] ${change.from}'s safeguards stopped this request${topic}, which can happen with safe, ` +
    `normal work. This session continues on ${change.to} and returns to ${change.chosen} after ` +
    `${change.turns} turns.` +
    (continued
      ? ""
      : ` Your last turn ended without an answer: do now what its message asked, from where you left off, ` +
        `without repeating steps that already completed.`)
  );
}

/** What a turn says when its request was stopped and no other model may take over. */
export function claudeSafeguardStoppedText(from: string, category: string | null): string {
  const topic = categoryNote(category);
  return (
    `${from}'s safeguards stopped this request${topic}, which can happen with safe, normal work, ` +
    `and no other model Takode may switch to is available here. Choose another model for this session and send the ` +
    `message again, or give this topic to a Codex session. Relaunching the session doesn't help.`
  );
}

/** The switch a notice reports, or null when the text does not have it. */
export function parseClaudeSafeguardNotice(
  content: string,
): Pick<SafeguardSwitch, "from" | "to" | "chosen" | "turns"> | null {
  const match = content.match(
    /^\[Model switched\] (.+?)'s safeguards .*? continues on (.+?) and returns to (.+?) after (\d+) turns/,
  );
  return match ? { from: match[1]!, to: match[2]!, chosen: match[3]!, turns: Number(match[4]) } : null;
}

function categoryNote(category: string | null): string {
  const name = category ? CATEGORY_NAMES[category] : undefined;
  return name ? ` (category: ${name})` : "";
}
