import { readHistoryOnce, threadHistoryIndex } from "../../shared/thread-history-index.js";
import { currentThreadStatusFor } from "../../shared/thread-status-marker.js";
import {
  buildThreadWindowSync,
  getThreadWindowItemCount,
  normalizeSelectedFeedThreadKey,
  rawMessageId,
} from "../../shared/thread-window.js";
import { projectArtifactsInThreadEntries } from "../artifact-library.js";
import { buildLeaderThreadResponseState, buildLeaderThreadResponseStates } from "../leader-thread-response.js";
import { isRootAgentHistoryMessage } from "../root-agent-feed-message.js";
import type { BrowserIncomingMessage, SessionState } from "../session-types.js";
import { questConversationThreads, topicViewMembers } from "../topic-views.js";
import type { BoundedThreadViewRequest } from "./browser-conversation-window-policy.js";
import { deliverThreadWindow, heldWindowMayHave } from "./thread-window-versions.js";

/** A leader whose thread is shown, as far as its thread windows need it. */
export interface ThreadWindowSession {
  id: string;
  messageHistory: BrowserIncomingMessage[];
  state?: Pick<SessionState, "leaderThreadStatuses">;
}

export type ThreadWindowOptions = Omit<BoundedThreadViewRequest, "itemCount"> & { itemCount?: number };

/** Builds a thread's window and sends it with `send`; a jump's nearest messages go first. */
export function sendThreadWindow<Socket extends { data?: unknown }>(
  session: ThreadWindowSession,
  ws: Socket,
  options: ThreadWindowOptions,
  send: (ws: Socket, message: BrowserIncomingMessage) => boolean,
  nearestOnly = false,
): void {
  readHistoryOnce(() => {
    // Kept from here on, so the answer state reads only the messages that matter to it too.
    threadHistoryIndex(session.messageHistory, isRootAgentHistoryMessage);
    buildAndSend(session, ws, options, send, nearestOnly);
  });
}

/**
 * What a browser needs to show a thread before it is opened (`src/thread-window-preload.ts`): with a
 * window it holds (`cachedWindowHash`), that window brought up to date; else the target and what is
 * around it, as a jump gets first. Null when the thread or the target has nothing to show.
 */
export function preloadThreadWindow(
  session: ThreadWindowSession,
  options: ThreadWindowOptions,
): BrowserIncomingMessage | null {
  const sent: BrowserIncomingMessage[] = [];
  sendThreadWindow(
    session,
    {},
    options.cachedWindowHash ? { ...options, targetMessageId: undefined } : options,
    (_ws, message) => sent.push(message) > 0,
    !options.cachedWindowHash,
  );
  return sent[0] ?? null;
}

function buildAndSend<Socket extends { data?: unknown }>(
  session: ThreadWindowSession,
  ws: Socket,
  options: ThreadWindowOptions,
  send: (ws: Socket, message: BrowserIncomingMessage) => boolean,
  nearestOnly: boolean,
): void {
  const normalizedSectionItemCount = Math.max(1, Math.floor(options.sectionItemCount));
  const normalizedVisibleItemCount = Math.max(1, Math.floor(options.visibleItemCount));
  const normalizedItemCount = Math.max(
    1,
    Math.floor(options.itemCount || getThreadWindowItemCount(normalizedVisibleItemCount, normalizedSectionItemCount)),
  );
  const threadKey = normalizeSelectedFeedThreadKey(options.threadKey);
  // A topic conversation's quests, as the topic store says now; each keeps its own answer state.
  const members = topicViewMembers(threadKey);
  const responseState = members ? null : buildLeaderThreadResponseState(session, threadKey);
  // The quests of a topic share one reading of the history for their answer state.
  const memberResponseStates = members ? buildLeaderThreadResponseStates(session) : null;
  const memberResponseProjection = memberResponseStates
    ? (questId: string) => memberResponseStates(questId).projection
    : undefined;
  const build = (itemCount: number) => {
    const sync = buildThreadWindowSync({
      messageHistory: session.messageHistory,
      threadKey,
      fromItem: options.fromItem,
      itemCount,
      sectionItemCount: normalizedSectionItemCount,
      visibleItemCount: normalizedVisibleItemCount,
      targetMessageId: options.targetMessageId,
      targetHistoryIndex: options.targetHistoryIndex,
      throughLatest: options.throughLatest,
      includeMessage: isRootAgentHistoryMessage,
      currentThreadResponseProjection: responseState?.projection,
      memberResponseProjection,
      ...(members ? { topicMembers: members } : { joinedThreads: questConversationThreads(threadKey) }),
    });
    sync.entries = projectArtifactsInThreadEntries(session.id, sync.entries);
    if (members) sync.window = { ...sync.window, topic_members: members };
    return sync;
  };
  // A jump shows the target and what surrounds it while the rest is built, sent and rendered,
  // unless the browser may hold the target already (the full window is then usually a cache hit).
  const { targetMessageId: target, cachedWindowHash: held } = options;
  const status = currentThreadStatusFor(session.state?.leaderThreadStatuses, threadKey);
  if (
    target &&
    normalizedItemCount > NEAREST_FIRST_ITEM_COUNT &&
    !heldWindowMayHave(session, threadKey, held, target)
  ) {
    const near = build(NEAREST_FIRST_ITEM_COUNT);
    const hasTarget = near.entries.some((entry) => rawMessageId(entry.message, entry.history_index) === target);
    if (hasTarget && (nearestOnly || near.window.total_items > NEAREST_FIRST_ITEM_COUNT))
      deliverThreadWindow(session, ws, near, null, send, status);
  }
  if (nearestOnly) return;
  deliverThreadWindow(session, ws, build(normalizedItemCount), held, send, status);
}

/** A jump's first window: the target's conversation and one on each side. */
const NEAREST_FIRST_ITEM_COUNT = 3;
