import type { ReactNode } from "react";
import type { LeaderProfilePortrait } from "../../shared/leader-profile-portraits.js";
import { useStore } from "../store.js";
import type { AppState } from "../store-types.js";
import type { SdkSessionInfo } from "../types.js";
import { backendLabel, backendLogo } from "../utils/backend-identity.js";
import {
  LEADER_PORTRAIT_SIZE_CLASS,
  LeaderProfilePortraitImage,
  type LeaderProfilePortraitImageProps,
} from "./LeaderProfilePortraitButton.js";
import { SessionRoleIcon } from "./SessionRoleLabel.js";

/** A session as a row or card knows it. */
interface PortrayedSession {
  id: string;
  leaderProfilePortrait?: LeaderProfilePortrait | null;
}

/**
 * The picture of any session, wherever one stands for it: a leader's own portrait; for a worker, the
 * portrait of the leader it works for with a worker mark on its corner, since those faces are the ones
 * people know; for a session with neither, its backend's logo. Never an empty ring, which reads as a
 * picture that failed to load.
 */
export function SessionPortrait({
  session,
  cornerBadge,
  ...image
}: { session: PortrayedSession } & Omit<LeaderProfilePortraitImageProps, "portrait">) {
  const known = useStore((state) => sessionOf(state, session.id));
  const leader = useLeaderOfSession(session.id);
  if (session.leaderProfilePortrait)
    return <LeaderProfilePortraitImage portrait={session.leaderProfilePortrait} cornerBadge={cornerBadge} {...image} />;
  if (leader?.leaderProfilePortrait)
    return (
      <LeaderProfilePortraitImage
        portrait={leader.leaderProfilePortrait}
        cornerBadge={cornerBadge || <WorkerMark leader={leader} />}
        {...image}
      />
    );
  return (
    <span
      className={`relative inline-flex ${LEADER_PORTRAIT_SIZE_CLASS[image.size ?? "sm"]} shrink-0 items-center justify-center rounded-full bg-cc-hover text-cc-muted ${image.statusRing?.className ?? "ring-1 ring-cc-border/70"}`}
      data-testid={image.testId}
      data-status={image.statusRing?.status}
      style={image.statusRing?.style}
    >
      {known?.backendType ? (
        <img src={backendLogo(known.backendType)} alt="" className="h-3/5 w-3/5 object-contain" draggable={false} />
      ) : (
        <SessionRoleIcon role="Worker" className="h-3/5 w-3/5" />
      )}
      {cornerBadge && <span className="absolute -bottom-px -right-px flex">{cornerBadge}</span>}
    </span>
  );
}

/**
 * What a session's picture says when it is not its own portrait, in plain words; null when it is.
 * For the row menu, since a phone has no hover.
 */
export function sessionPortraitMeaning(session: PortrayedSession): string | null {
  if (session.leaderProfilePortrait) return null;
  const state = useStore.getState();
  const leader = leaderOf(state, session.id);
  if (leader?.leaderProfilePortrait) return workerMarkMeaning(leader);
  const backend = sessionOf(state, session.id)?.backendType;
  return backend ? `${backendLabel(backend)} logo: a session's own chat, which runs on ${backendLabel(backend)}` : null;
}

/** The leader a session works for, when this browser knows both. */
export function useLeaderOfSession(sessionId: string): SdkSessionInfo | undefined {
  return useStore((state) => leaderOf(state, sessionId));
}

function WorkerMark({ leader }: { leader: SdkSessionInfo }): ReactNode {
  return (
    <span
      className="flex translate-x-1 translate-y-1 rounded-full bg-cc-bg p-px text-cc-fg"
      title={workerMarkMeaning(leader)}
      data-testid="session-portrait-worker"
    >
      <SessionRoleIcon role="Worker" className="h-2.5 w-2.5" />
    </span>
  );
}

function workerMarkMeaning(leader: SdkSessionInfo): string {
  return `Screen on the picture: a worker's own chat. The picture is its leader's, ${leader.name ?? "a leader"}`;
}

function sessionOf(state: Pick<AppState, "sdkSessions">, sessionId: string): SdkSessionInfo | undefined {
  return state.sdkSessions.find((session) => session.sessionId === sessionId);
}

function leaderOf(state: Pick<AppState, "sdkSessions">, sessionId: string): SdkSessionInfo | undefined {
  const leaderId = sessionOf(state, sessionId)?.herdedBy;
  return leaderId ? sessionOf(state, leaderId) : undefined;
}
