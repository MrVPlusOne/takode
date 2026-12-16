/**
 * Source of the message that tells a session a memory note it read was corrected: a later
 * `memory commit --operation supersede` replaced what the note said.
 */
export const MEMORY_CORRECTION_MESSAGE_SOURCE = {
  sessionId: "memory-correction",
  sessionLabel: "Memory correction",
} as const;

/** First words of that message, which the feed's chip recognizes. */
export const MEMORY_CORRECTION_MESSAGE_TAG = "[Memory correction]";

/**
 * The message for a session that read notes before a commit corrected them. `removed` names
 * the ones the commit deleted; `by` says who corrected them (session number, quest).
 */
export function formatMemoryCorrectionNotice(input: {
  notes: string[];
  removed: string[];
  subject: string;
  by?: string;
}): string {
  const { notes, removed, subject, by } = input;
  const named = notes.map((path) => `\`${path}\``).join(", ");
  const reread = notes.filter((path) => !removed.includes(path));
  const one = notes.length === 1;
  return [
    `${MEMORY_CORRECTION_MESSAGE_TAG} ${named} ${one ? "was" : "were"} corrected after you read ${one ? "it" : "them"}: "${subject}"${by ? ` (${by})` : ""}.`,
    "",
    "If your work relies on what it said before, check it against the corrected version.",
    ...(reread.length ? [`Re-read: \`memory read ${reread.join(" ")}\``] : []),
    ...(removed.length
      ? [`Removed: ${removed.map((path) => `\`${path}\``).join(", ")} (see \`memory catalog diff\`).`]
      : []),
  ].join("\n");
}
