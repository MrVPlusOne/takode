import { Fragment, useRef, useSyncExternalStore, type ReactNode } from "react";
import { getViewportHandoffEntryCorrection, subscribeViewportHandoffClient } from "../utils/viewport-handoff-client.js";
import {
  useViewportHandoffSessionEntryReady,
  useViewportHandoffThreadEntryReady,
} from "../hooks/useViewportHandoffEntryReady.js";

/**
 * Holds a session back until it is known which of its threads was read last, so it opens that one.
 * With the thread named (`opensAtThread`), the session shows at once, message box and all, and only
 * the thread's own gate waits for the place it was read at.
 */
export function ViewportHandoffSessionEntryGate({
  sessionId,
  entryId,
  opensAtThread = false,
  fallback = null,
  children,
}: {
  sessionId: string | null | undefined;
  entryId?: string;
  opensAtThread?: boolean;
  fallback?: ReactNode;
  children: ReactNode;
}) {
  const ready = useViewportHandoffSessionEntryReady(sessionId, { entryId });
  const opened = useEverTrue(opensAtThread);
  return ready || opened ? children : fallback;
}

/**
 * Holds a thread back until the place it was last read at is known, so it opens there rather than
 * moving afterwards. One opened at a message needs no such place.
 */

export function ViewportHandoffThreadEntryGate({
  sessionId,
  threadKey,
  entryId,
  opensAtMessage = false,
  fallback = null,
  children,
}: {
  sessionId: string | null | undefined;
  threadKey: string | null | undefined;
  entryId?: string;
  opensAtMessage?: boolean;
  fallback?: ReactNode;
  children: ReactNode;
}) {
  const ready = useViewportHandoffThreadEntryReady(sessionId, threadKey, { entryId });
  // A corrected held entry remounts the conversation so it restores the corrected position.
  const correction = useSyncExternalStore(subscribeViewportHandoffClient, () =>
    sessionId && threadKey ? getViewportHandoffEntryCorrection(sessionId, threadKey) : 0,
  );
  const opened = useEverTrue(opensAtMessage);
  return ready || opened ? <Fragment key={correction}>{children}</Fragment> : fallback;
}

/** Whether `value` has been true since its gate was mounted: the address stops naming a message once it is shown. */
function useEverTrue(value: boolean): boolean {
  const ever = useRef(value);
  ever.current ||= value;
  return ever.current;
}
