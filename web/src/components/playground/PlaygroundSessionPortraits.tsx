import { useEffect } from "react";
import { LEADER_PROFILE_PORTRAITS } from "../../../shared/leader-profile-portraits.js";
import { useStore } from "../../store.js";
import type { SdkSessionInfo } from "../../types.js";
import { SessionPortrait } from "../SessionPortrait.js";

const BASE = { state: "connected", cwd: "/Users/stan/Dev/takode", createdAt: 0, backendType: "codex" } as const;
const LEADER = {
  ...BASE,
  sessionId: "playground-portrait-leader",
  name: "Takode Leader",
  isOrchestrator: true,
  leaderProfilePortrait: LEADER_PROFILE_PORTRAITS[0],
} as SdkSessionInfo;
const WORKER = { ...BASE, sessionId: "playground-portrait-worker", herdedBy: LEADER.sessionId } as SdkSessionInfo;
const LONE = { ...BASE, sessionId: "playground-portrait-lone" } as SdkSessionInfo;
const SESSIONS = [LEADER, WORKER, LONE];

/** Every session's picture: a leader's own, a worker's (its leader's, marked) and a session's with neither. */
export function PlaygroundSessionPortraits() {
  // Other Playground sections replace sdkSessions when they mount, so re-seed whenever these go missing.
  const seeded = useStore((state) => state.sdkSessions.some((session) => session.sessionId === LONE.sessionId));
  useEffect(() => {
    if (!seeded) useStore.setState((state) => ({ sdkSessions: [...state.sdkSessions, ...SESSIONS] }));
  }, [seeded]);
  return (
    <div className="flex items-center gap-4 rounded-xl border border-cc-border bg-cc-sidebar p-3">
      {SESSIONS.map((session) => (
        <SessionPortrait
          key={session.sessionId}
          session={{ id: session.sessionId, leaderProfilePortrait: session.leaderProfilePortrait }}
          size="lg"
          statusRing={{ className: "ring-2 ring-blue-500", status: "unread" }}
        />
      ))}
    </div>
  );
}
