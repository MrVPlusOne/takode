/**
 * A question that asks for nothing now: the user muted or snoozed it, or put it in Later. It stays
 * open and answerable, but shows no amber and is in no count, badge, ring or reminder.
 */
export function isQuietQuestion(question: { muted?: boolean; later?: boolean }): boolean {
  return question.muted === true || question.later === true;
}
