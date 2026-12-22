import type { ActiveTurnRoute } from "../server/session-types.js";

/**
 * What a leader is doing about a message of yours, in the words shown under it. Takode reads the
 * step from what the leader runs; the leader writes none of it.
 */
export const MESSAGE_STEP_LABELS = {
  queued: "Up next",
  starting: "Starting up",
  condensing: "Summing up earlier work first",
  reading: "Reading your message",
  thinking: "Thinking it over",
  picture: "Looking at your picture",
  question: "Writing you a question",
  council: "Asking several models",
  worker: "Starting a worker",
  "new-quest": "Filing a quest",
  "tell-worker": "Writing to a worker",
  report: "Preparing a report",
  todo: "Updating your to-dos",
  quest: "Updating a quest",
  board: "Updating the work board",
  "check-workers": "Checking on the workers",
  "check-quest": "Looking up a quest",
  "past-messages": "Going through past messages",
  landing: "Checking what has landed",
  memory: "Checking memory notes",
  slack: "Reading Slack",
  web: "Searching the web",
  github: "Checking GitHub",
  guide: "Reading instructions",
  edit: "Editing files",
  files: "Looking through files",
  helper: "Asking a helper",
  command: "Running a command",
  tool: "Using a tool",
} as const;

export type MessageStep = keyof typeof MESSAGE_STEP_LABELS;

export interface MessageProgress {
  /** The user's message it shows under. */
  messageId: string;
  step: MessageStep;
  /** With `queued`: the thread the leader is still working in. */
  behind?: ActiveTurnRoute;
}
