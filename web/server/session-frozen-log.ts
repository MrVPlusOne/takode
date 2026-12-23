import type { PersistedSession } from "./session-store.js";

type Messages = PersistedSession["messageHistory"];
type ToolResults = NonNullable<PersistedSession["toolResults"]>;

/** What a small session's frozen log holds. */
export interface FrozenLog {
  messages: Messages;
  toolResults: ToolResults;
  /** After each whole line: how many rows the log holds up to there, and how many bytes. */
  lines: Array<{ messages: number; toolResults: number; bytes: number }>;
  /** Some line could not be read, so rows are missing between those that could. */
  damaged: boolean;
}

/** A small session's history from its two files: the rows of the log it counts on, and those after them. */
export interface SettledHistory {
  messages: Messages;
  toolResults: ToolResults;
  hotMessages: Messages;
  hotToolResults: ToolResults;
  /**
   * Size of the log up to the rows it counts on, where the next append goes. Undefined when the log has to be
   * written again instead: something after those rows is used, or they are not the start of the history.
   */
  bytes: number | undefined;
}

/**
 * Puts a small session's history together from its two files.
 *
 * The hot JSON says how many rows of the log it counts on and holds every later one itself, so these are the last
 * save. A process that died after adding a finished turn to the log, but before writing the hot JSON that counts
 * it, leaves more rows. When they hold all messages of the hot JSON, they are newer than any save, and are taken
 * instead of those, as rows of the unfinished turn. Every tool result is kept, the newest version of each last:
 * older servers could leave one that counts after one that no longer does.
 */
export function settleFrozenLog(log: FrozenLog, hot: PersistedSession): SettledHistory {
  const counted = { messages: hot._frozenCount ?? 0, toolResults: hot._frozenToolResultCount ?? 0 };
  const later = log.messages.slice(counted.messages);
  const toolResults = log.toolResults.slice(0, counted.toolResults);
  const known = new Map([...toolResults, ...(hot.toolResults ?? [])]);
  const laterToolResults = log.toolResults.slice(counted.toolResults).filter(([id, result]) => {
    const isKnown = JSON.stringify(known.get(id)) === JSON.stringify(result);
    known.set(id, result);
    return !isKnown;
  });
  const hotToolResults = [...(hot.toolResults ?? []), ...laterToolResults];

  if (log.damaged && later.length > 0) {
    // Which rows the count means is not known; take every one, and those of the hot JSON after as many.
    const hotMessages = hot.messageHistory.slice(later.length);
    return { messages: log.messages, toolResults, hotMessages, hotToolResults, bytes: undefined };
  }
  const goesOn =
    later.length > 0 &&
    later.length >= hot.messageHistory.length &&
    hot.messageHistory.every((message, index) => isSameMessage(message, later[index]!));
  const uniqueTools = new Set(toolResults.map(([id]) => id)).size === toolResults.length;
  const end = log.lines.find(
    (line) => line.messages === counted.messages && line.toolResults === counted.toolResults,
  )?.bytes;
  return {
    messages: log.messages.slice(0, counted.messages),
    toolResults,
    hotMessages: goesOn ? later : hot.messageHistory,
    hotToolResults,
    bytes: !goesOn && laterToolResults.length === 0 && uniqueTools ? end : undefined,
  };
}

/** The same message, which may have grown since it was saved. */
function isSameMessage(left: Messages[number], right: Messages[number]): boolean {
  if (left.type !== right.type) return false;
  const id = messageId(left);
  return id !== undefined ? id === messageId(right) : JSON.stringify(left) === JSON.stringify(right);
}

function messageId(message: Messages[number]): string | undefined {
  if (message.type === "assistant") return message.message?.id;
  const { id } = message as { id?: unknown };
  return typeof id === "string" ? id : undefined;
}
