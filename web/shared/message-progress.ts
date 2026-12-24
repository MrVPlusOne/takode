import type { ActiveTurnRoute } from "../server/session-types.js";

/**
 * What a session is doing in its running turn, in the words shown under the newest message in view.
 * Takode reads the step from what the agent runs, on any backend; the agent writes none of it.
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
  tests: "Running tests",
  browser: "Trying it in the browser",
  commit: "Saving the change",
  "hand-in": "Handing in the change",
  files: "Looking through files",
  helper: "Asking a helper",
  command: "Running a command",
  tool: "Using a tool",
} as const;

export type MessageStep = keyof typeof MESSAGE_STEP_LABELS;

/** Where the words above speak of your message: what is said when the turn is about something else. */
const NOT_ABOUT_YOUR_MESSAGE: Partial<Record<MessageStep, string>> = {
  reading: "Reading what came in",
  picture: "Looking at a picture",
};

/** The step in words, under a message of the user's or for a turn an agent or an event started. */
export function messageStepLabel(step: MessageStep, aboutUsersMessage: boolean): string {
  return (aboutUsersMessage ? undefined : NOT_ABOUT_YOUR_MESSAGE[step]) ?? MESSAGE_STEP_LABELS[step];
}

/** What a session's running turn is doing right now, and about each message it hasn't answered yet. */
export interface TurnProgress {
  step: MessageStep;
  /** Messages the turn took in and hasn't written about, whose step may differ from the turn's. */
  messages: MessageProgress[];
}

export interface MessageProgress {
  /** The message it shows under: the user's, or in a worker its leader's. */
  messageId: string;
  step: MessageStep;
  /** With `queued`: the thread the leader is still working in. */
  behind?: ActiveTurnRoute;
}
