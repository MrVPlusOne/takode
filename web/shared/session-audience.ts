/**
 * Whom a session's news is for. Some sessions work for another agent: a leader's herded workers, the
 * items of a batch and the members of an AI council, and the assistant that keeps the Threads list in
 * order. The user hears nothing of the turns those sessions run on their own: no unread mark, sound,
 * phone alert or place in an attention list. Only a turn the user's own message started is theirs.
 *
 * Every server and browser surface asks here, so a new kind of internal session is added once.
 */
export interface SessionAudienceInfo {
  /** The leader that herds it. */
  herdedBy?: string | null;
  /** Set for a batch item and a council member (see `server/batch-item-instructions.ts`). */
  batchItem?: object;
  /** The assistant that keeps the Threads list in order. */
  assistant?: boolean;
}

/** Whether the session's own turns are housekeeping for another agent, never news for the user. */
export function isInternalSession(session: SessionAudienceInfo | null | undefined): boolean {
  return asksAnAgent(session) || session?.assistant === true;
}

/**
 * Whether the session's questions go to an agent, which asks the user when it must: a leader's
 * worker, a batch item or a council member. The assistant's questions are for the user.
 */
export function asksAnAgent(session: SessionAudienceInfo | null | undefined): boolean {
  return !!session?.herdedBy || !!session?.batchItem;
}
