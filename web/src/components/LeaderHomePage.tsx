import { useMemo, type ReactNode } from "react";
import { useHomeExtraRows } from "./home/home-threads.js";
import { threadApi } from "../api/threads.js";
import { useRecentSessionNodes } from "../hooks/useRecentSessionNodes.js";
import { useStore } from "../store.js";
import { rememberThreads } from "../utils/leader-threads.js";
import type { RecentSessionNode } from "../utils/recent-sessions.js";
import { navigateToSessionThread } from "../utils/routing.js";
import { openUniversalSearch } from "../utils/universal-search.js";
import { resolveSessionNavigation } from "../utils/session-navigation-resolver.js";
import { ALL_THREADS_KEY, MAIN_THREAD_KEY } from "../utils/thread-projection.js";
import { Composer } from "./Composer.js";
import { useComposerOverlayLift, useComposerScrollSpace } from "./ComposerFeedLayout.js";
import { SessionChangesChip } from "./DiffChip.js";
import { NotificationChip } from "./NotificationChip.js";
import { RecentlyViewedChip } from "./RecentlyViewed.js";
import { SearchBoxButton } from "./SearchBoxButton.js";
import { threadNameFromMessage } from "./side-column/thread-names.js";
import { useThreadsModeData } from "./sidebar-threads/SidebarThreadsMode.js";
import { ThreadsList } from "./sidebar-threads/ThreadsList.js";
import { MoveToSideButton, type MoveToSide } from "./ThreadStrip.js";
import { homeComposerDraftKey } from "../draft-sync-bridge.js";

/**
 * A leader's Home, where its Main conversation was: its threads (the Threads list for this leader
 * alone), then a link to the leader log, over a message box that starts a new thread,
 * which then opens here. Main's own messages are in the leader log; anything the user should read
 * lives in a thread.
 */
export function LeaderHomePage({ leaderId, onMoveToSide }: { leaderId: string; onMoveToSide?: MoveToSide }) {
  const composerOverlayLift = useComposerOverlayLift();
  // Room for what the composer lays over the page's bottom (its comment chips, an expanded desktop box).
  const composerRoom = useComposerScrollSpace(`leader-home:${leaderId}`);
  return (
    <>
      <div className="relative flex min-h-0 flex-1 flex-col">
        {/* Wider as the main view grows (by its own width: the side column takes room from it), so
            rows truncate no more than they must (Jiayi, Nov 1). The bottom room keeps the last row
            clear of the Next chip and of whatever the composer lays over the page. */}
        <div className="@container min-h-0 flex-1 overflow-y-auto" data-testid="leader-home">
          <div
            className="mx-auto w-full max-w-3xl px-1 pb-14 pt-2 @xl:px-6 @xl:pt-4 @5xl:max-w-4xl @6xl:max-w-5xl"
            style={composerRoom > 0 ? { paddingBottom: `calc(3.5rem + ${composerRoom}px)` } : undefined}
          >
            {/* This leader's threads and what the user wrote to it (Jiayi, Dec 22: Search Everything was
                hard to remember on a phone, behind the sessions panel). */}
            <div className="mb-2 px-1 @xl:mb-3 @xl:px-0">
              <SearchBoxButton
                label="Search this leader…"
                title="Search this leader's threads and your messages to it"
                tall
                onClick={() => openUniversalSearch(leaderId)}
                testId="leader-home-search"
              />
            </div>
            {/* With a scenic background, the list and its links sit on one sheet of paper (`scenic.css`). */}
            <div data-home-sheet="">
              <LeaderHomeContent
                leaderId={leaderId}
                composerBelow
                actions={
                  <>
                    {/* The leader's own changes; nothing shows while its checkout is clean. */}
                    <SessionChangesChip
                      sessionId={leaderId}
                      threadKey={MAIN_THREAD_KEY}
                      title="Show leader changes"
                      testId="leader-home-diff-chip"
                    />
                    {onMoveToSide && <MoveToSideButton onMove={onMoveToSide} />}
                  </>
                }
              />
            </div>
          </div>
        </div>
        {/* The leader's Next chip and the phone's Recently viewed, where a conversation has them
            (Jiayi, Nov 3: it was missing on Home). */}
        <div
          style={composerOverlayLift}
          className="pointer-events-none absolute bottom-2 right-2 z-10 flex items-end gap-1.5 sm:bottom-3 sm:right-3"
          data-testid="leader-home-next"
        >
          <RecentlyViewedChip />
          <NotificationChip sessionId={leaderId} />
        </div>
      </div>
      <NewThreadComposer leaderId={leaderId} />
    </>
  );
}

/**
 * A Home's threads, then a link to the leader log. What is clicked there opens in the main view, also
 * from a Home in the side column. Its list is the Threads list scoped to the leader (Jiayi, Dec 20:
 * one order, one row and one row menu wherever threads are listed), with the leader's older finished
 * quests and moved threads.
 */
export function LeaderHomeContent({
  leaderId,
  composerBelow = false,
  actions,
}: {
  leaderId: string;
  /** A message box under it starts threads, which the empty Home points to. */
  composerBelow?: boolean;
  /** Shown at the end of the list's first line. */
  actions?: ReactNode;
}) {
  const nodes = useLeaderListed(leaderId);
  const { leaders } = useThreadsModeData(nodes, true, leaderId);
  const extraRows = useHomeExtraRows(leaders.find((input) => input.node.leader.id === leaderId));
  const currentSessionId = useStore((state) => state.currentSessionId);
  return (
    <>
      <ThreadsList
        leaders={leaders}
        currentSessionId={currentSessionId}
        onOpened={NOTHING}
        home={{
          leaderId,
          extraRows,
          headerEnd: actions,
          empty: (
            <p className="px-1 py-6 text-center text-[13px] text-cc-muted" data-testid="leader-home-empty">
              {composerBelow ? "No threads yet. Write below to start one." : "No threads yet."}
            </p>
          ),
        }}
      />
      <div className="mt-3 flex gap-4 px-3 text-[12.5px] text-cc-muted">
        <button
          type="button"
          className="hover:text-cc-fg"
          onClick={() => navigateToSessionThread(leaderId, ALL_THREADS_KEY)}
          data-testid="leader-home-log"
        >
          Leader log
        </button>
      </div>
    </>
  );
}

/**
 * The message box of a leader's Home and leader log: what you write starts a new thread with the
 * leader (named after its first words until the assistant names it), which then opens in the main view.
 */
export function NewThreadComposer({ leaderId }: { leaderId: string }) {
  const newThread = useMemo(
    () => ({
      start: async (text: string) => {
        const { thread } = await threadApi.startThread(
          leaderId,
          threadNameFromMessage(text),
          undefined,
          text.slice(0, 400),
        );
        rememberThreads(leaderId, [thread], false);
        return thread.key;
      },
      started: (threadKey: string) => navigateToSessionThread(leaderId, threadKey),
    }),
    [leaderId],
  );
  return (
    <Composer sessionId={leaderId} threadKey="main" draftKey={homeComposerDraftKey(leaderId)} newThread={newThread} />
  );
}

/**
 * The session cards the Threads list reads, with this leader's even when the sessions panel leaves
 * it out (archived), so its Home still lists its threads.
 */
function useLeaderListed(leaderId: string): readonly RecentSessionNode[] {
  const nodes = useRecentSessionNodes();
  const item = useStore((state) => resolveSessionNavigation(state, leaderId)?.sidebarItem);
  return useMemo(() => {
    if (nodes.some((node) => node.leader.id === leaderId) || !item?.isOrchestrator) return nodes;
    return [...nodes, { leader: item, workers: [], reviewers: [], spaceId: "", spaceName: "", recentAt: 0 }];
  }, [nodes, item, leaderId]);
}

const NOTHING = () => {};
