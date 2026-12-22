/** Phase note edits a leader sends with a board update: checked, then applied to a Journey. */

export interface PhaseNoteEdit {
  index: number;
  note?: string;
}

/** The edits as sent, or null when they are malformed. */
export function normalizePhaseNoteEdits(value: unknown): PhaseNoteEdit[] | null {
  if (!Array.isArray(value)) return null;
  const edits: PhaseNoteEdit[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") return null;
    const index = (entry as { index?: unknown }).index;
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0) return null;
    const rawNote = (entry as { note?: unknown }).note;
    if (rawNote === null) {
      edits.push({ index });
      continue;
    }
    if (typeof rawNote !== "string") return null;
    const note = rawNote.trim();
    edits.push(note ? { index, note } : { index });
  }
  return edits;
}

export function applyPhaseNoteEdits(
  existingNotes: Record<string, string> | undefined,
  edits: readonly PhaseNoteEdit[],
  phaseCount: number,
): Record<string, string> | undefined {
  const nextNotes = new Map<string, string>(Object.entries(existingNotes ?? {}));
  for (const edit of edits) {
    if (edit.index >= phaseCount) {
      throw new Error(`Phase note index ${edit.index + 1} is out of range for the current Journey.`);
    }
    const key = String(edit.index);
    if (edit.note) nextNotes.set(key, edit.note);
    else nextNotes.delete(key);
  }
  return nextNotes.size > 0
    ? Object.fromEntries([...nextNotes.entries()].sort((a, b) => Number(a[0]) - Number(b[0])))
    : undefined;
}
