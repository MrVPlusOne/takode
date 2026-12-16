import { Activity, createContext, useContext, useLayoutEffect, useRef, type ReactNode } from "react";

const ConversationShownContext = createContext(true);

/**
 * Whether the conversation this component belongs to is on screen; true outside kept views.
 * A hidden Activity hides its own DOM but not what its components portal elsewhere, which is why
 * app code portals through `conversation-portal.tsx`, whose portals leave with their conversation.
 */
export function useConversationShown(): boolean {
  return useContext(ConversationShownContext);
}

/**
 * Calls `reset` whenever the kept conversation this component belongs to is shown again, before it
 * paints. A hidden conversation runs no effects, so a hover card open when it was hidden missed the
 * pointer leaving and every other way it closes; its owner drops it here instead of showing it again,
 * open with nothing under the pointer.
 */
export function useResetOnConversationReturn(reset: () => void): void {
  const resetRef = useRef(reset);
  resetRef.current = reset;
  const shownBefore = useRef(false);
  // Layout effects run again when a hidden Activity is shown: after the first run, that is a return.
  useLayoutEffect(() => {
    if (shownBefore.current) resetRef.current();
    shownBefore.current = true;
  }, []);
}

/**
 * Recently viewed conversations, kept mounted. Only `visibleSessionId` is shown; the others
 * stay in a hidden Activity, which keeps their DOM and state but runs none of their effects,
 * so a hidden conversation does nothing nobody can see and never counts as being viewed:
 * it marks nothing read, records no viewed tab and listens for nothing.
 */
export function KeptConversationViews({
  conversations,
  visibleSessionId,
}: {
  /** In a stable order: a kept view's DOM never moves, which could lose its scroll position. */
  conversations: ReadonlyArray<{ sessionId: string; view: ReactNode }>;
  visibleSessionId: string | null;
}) {
  return conversations.map(({ sessionId, view }) => {
    const shown = sessionId === visibleSessionId;
    return (
      <Activity key={sessionId} mode={shown ? "visible" : "hidden"}>
        <ConversationShownContext.Provider value={shown}>{view}</ConversationShownContext.Provider>
      </Activity>
    );
  });
}
