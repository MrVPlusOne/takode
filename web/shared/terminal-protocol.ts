/** What the server tells a page about its terminal, beside the output itself (binary frames). */
export type TerminalServerMessage =
  | {
      /** Sent first: the output that follows starts at `offset`, in bytes since the terminal started. */
      type: "attached";
      offset: number;
      /** The page's own copy can't be continued: the output that follows replaces it. */
      reset: boolean;
      /**
       * Output up to here was already shown on a page, which answered what programs asked of the
       * terminal in it (such as its cursor position); answering again would type into the shell.
       */
      shownBefore: number;
    }
  /** Whether a command is running in the foreground. */
  | { type: "busy"; busy: boolean }
  | { type: "exit"; exitCode: number }
  /** The server has no such terminal: it ended while the page was away. */
  | { type: "gone" }
  /** Another window took the terminal over. */
  | { type: "moved" }
  | { type: "pong" };
