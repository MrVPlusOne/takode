/**
 * The one rule for reading the line markers agents write (`{[(Thread Waiting: …)]}`, `{[(Quiet: …)]}`,
 * `{[(Quest Quiz: q-N)]}`, `[thread:q-N:C]`, `# thread:q-N`): whitespace and invisible characters around
 * a marker don't count. Models sometimes put an invisible character next to a marker (GPT-6.3 Astra
 * ended status lines with U+2063 INVISIBLE SEPARATOR), which `trim()` keeps, so the marker was shown
 * as text and never took effect. Only the edges of a marker line are affected; text that is no marker
 * stays as written, so emoji sequences joined by U+200D keep their joiners.
 */

/**
 * Invisible format characters a marker line may carry at its edges: soft hyphen, Mongolian vowel
 * separator, zero-width space, non-joiner and joiner, direction marks, bidi embeddings and
 * isolates, word joiner and the invisible operators (U+2060-U+2064), and the byte order mark.
 */
export const INVISIBLE_CHARACTERS = "\\u00AD\\u180E\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2064\\u2066-\\u2069\\uFEFF";

const EDGES = new RegExp(`^[\\s${INVISIBLE_CHARACTERS}]+|[\\s${INVISIBLE_CHARACTERS}]+$`, "g");
const LEADING = new RegExp(`^[\\s${INVISIBLE_CHARACTERS}]+`);
const LEADING_INVISIBLE = new RegExp(`^[${INVISIBLE_CHARACTERS}]+`);
const VISIBLE = new RegExp(`[^\\s${INVISIBLE_CHARACTERS}]`);

/** A line as marker parsers read it: without whitespace or invisible characters at either end. */
export function markerLineText(line: string): string {
  return line.replace(EDGES, "");
}

/** The line without whitespace or invisible characters at its start. */
export function trimMarkerLineStart(line: string): string {
  return line.replace(LEADING, "");
}

/** The text without invisible characters at its start (whitespace kept). */
export function trimLeadingInvisible(text: string): string {
  return text.replace(LEADING_INVISIBLE, "");
}

/** Index of the first character that is neither whitespace nor invisible, or null when there is none. */
export function firstVisibleIndex(text: string): number | null {
  const match = VISIBLE.exec(text);
  return match ? match.index : null;
}

const QUEST_QUIZ_DIRECTIVE_RE = /^\{\[\(Quest Quiz:\s*(q-\d+)\)\]\}$/i;

/** The quest a standalone `{[(Quest Quiz: q-N)]}` line names (lower case), or null when the line is not one. */
export function parseQuestQuizDirectiveLine(line: string): string | null {
  return QUEST_QUIZ_DIRECTIVE_RE.exec(markerLineText(line))?.[1]?.toLowerCase() ?? null;
}
