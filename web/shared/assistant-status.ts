/** What the assistant's place in the sessions panel says about it, sent whole on every change. */
export interface AssistantStatus {
  /** It gets no updates, so the Threads list isn't kept up. */
  paused: boolean;
  /** Its last turn failed, or it could not start; cleared by the next turn it finishes. */
  failing?: {
    /** When Takode tries again; in the past while a try is running. */
    retryAt: number;
    /** Whether it has a session at all: without one, starting it is what failed. */
    started: boolean;
  };
}
