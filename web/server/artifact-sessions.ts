import type { ArtifactDetail, ArtifactSession } from "../shared/artifact-library.js";

export interface ArtifactSessionsDeps {
  /** A session as listed: whether it is archived, and the leader herding it. Undefined when not listed. */
  session: (sessionId: string) => { archived?: boolean; herdedBy?: string } | undefined;
  /** The messages showing the artifact, oldest link first. */
  shownIn: Array<{ sessionId: string; messageId: string }>;
  /** The thread of a session's message; undefined when it is no longer there. */
  messageThread: (sessionId: string, messageId: string) => string | undefined;
  /** The quest a session has claimed, whose thread its leader talks about it in. */
  claimedQuest: (sessionId: string) => string | undefined;
}

/**
 * The live sessions tied to an artifact (see `ArtifactDetail.sessions`): the sessions that wrote its
 * versions, newest first; then the sessions that showed it in a message of their own (a leader
 * sharing a worker's report into a quest thread), newest first; then the leaders herding the
 * writers. Archived and unlisted sessions are left out.
 */
export function artifactSessions(detail: ArtifactDetail, deps: ArtifactSessionsDeps): ArtifactSession[] {
  const sessions = new Map<string, ArtifactSession>();
  const add = (sessionId: string, relation: ArtifactSession["relation"], threadKey: string) => {
    const session = deps.session(sessionId);
    if (!session || session.archived || sessions.has(sessionId)) return;
    sessions.set(sessionId, { sessionId, relation, threadKey });
  };
  const writers = [...detail.versions].reverse().map((version) => version.source);
  for (const source of writers) add(source.sessionId, "wrote", source.threadKey);
  for (const { sessionId, messageId } of [...deps.shownIn].reverse()) {
    const threadKey = deps.messageThread(sessionId, messageId);
    if (threadKey) add(sessionId, "shared", threadKey);
  }
  for (const { sessionId } of writers) {
    const leader = deps.session(sessionId)?.herdedBy;
    if (leader) add(leader, "leads", deps.claimedQuest(sessionId) ?? "main");
  }
  return [...sessions.values()];
}
