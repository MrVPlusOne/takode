/** Sender of the notice that continues a Claude turn Takode interrupted to compact its conversation. */
export const CLAUDE_SLOW_UPLOAD_SOURCE = {
  sessionId: "system:claude-slow-upload",
  sessionLabel: "Compacted mid-turn",
} as const;

/** The notice Claude gets, and the feed shows, when such a turn goes on. */
export const CLAUDE_SLOW_UPLOAD_NOTICE =
  `[Compacted mid-turn] The images in this conversation had made its model requests too slow to upload on this ` +
  `machine's current connection, so Takode interrupted this turn and compacted the conversation. Continue the work ` +
  `from where you left off, and do not repeat steps that already completed. Read an image again if you still need it.`;
