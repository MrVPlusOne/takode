import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";
import { useStore } from "../store.js";
import type { SdkSessionInfo, SessionNotification } from "../types.js";
import { inArtifactWindow } from "./artifact-window.js";
import { inMediaWindow } from "./media-window.js";
import { countGlobalNeedsInputNotifications } from "./global-needs-input.js";
import { showAppBadge } from "./web-push.js";

interface DocumentTitleAttentionState {
  sdkSessions: SdkSessionInfo[];
  sessionNotifications: Map<string, SessionNotification[]>;
}

export function getDocumentTitleAttentionCount(state: DocumentTitleAttentionState): number {
  return countGlobalNeedsInputNotifications({
    sessionNotifications: state.sessionNotifications,
    sdkSessions: state.sdkSessions,
  });
}

export function formatDocumentTitle(base: string, needsInputCount: number): string {
  return needsInputCount > 0 ? `(${needsInputCount}) ${base}` : base;
}

/**
 * Keeps the browser tab's "(N)" prefix and the app icon's badge on the open questions across
 * sessions. Mounted with the app, not the sessions panel: the desktop panel unmounts while closed.
 */
export function useDocumentTitleAttention(): void {
  const { serverName, sessionNotifications, sdkSessions } = useStore(
    useShallow((s) => ({
      serverName: s.serverName,
      sessionNotifications: s.sessionNotifications,
      sdkSessions: s.sdkSessions,
    })),
  );
  useEffect(() => {
    const needsInputCount = getDocumentTitleAttentionCount({ sdkSessions, sessionNotifications });
    const suffix = import.meta.env.DEV ? "[DEV] Takode" : "Takode";
    const base = serverName ? `${serverName} — ${suffix}` : suffix;
    // A window for one artifact or film is named after it.
    if (!inArtifactWindow() && !inMediaWindow()) document.title = formatDocumentTitle(base, needsInputCount);
    showAppBadge(needsInputCount);
  }, [serverName, sessionNotifications, sdkSessions]);
}
