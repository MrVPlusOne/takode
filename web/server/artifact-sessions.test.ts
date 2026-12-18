import { describe, expect, it } from "vitest";
import type { ArtifactDetail, ArtifactVersionSummary } from "../shared/artifact-library.js";
import { artifactSessions, type ArtifactSessionsDeps } from "./artifact-sessions.js";

/**
 * Which sessions an artifact's side chat can be with: each live session once, under its first
 * reason, in the order writers (newest version first), sharers (newest share first), then the
 * leaders herding the writers.
 */

function version(n: number, sessionId: string, threadKey = "main"): ArtifactVersionSummary {
  return { n, at: n, bytes: 1, kept: true, source: { sessionId, messageId: `m${n}`, threadKey, at: n } };
}

function detailOf(versions: ArtifactVersionSummary[]): ArtifactDetail {
  return { versions } as ArtifactDetail;
}

const listed: Record<string, { archived?: boolean; herdedBy?: string }> = {
  "worker-a": { herdedBy: "leader-1" },
  "worker-b": { herdedBy: "leader-2" },
  "leader-1": {},
  "leader-2": {},
  "leader-3": {},
  gone: { archived: true },
};

function deps(overrides: Partial<ArtifactSessionsDeps> = {}): ArtifactSessionsDeps {
  return {
    session: (id) => listed[id],
    shownIn: [],
    messageThread: () => undefined,
    claimedQuest: () => undefined,
    ...overrides,
  };
}

describe("artifactSessions", () => {
  it("lists writers newest first, then sharers newest first, then the writers' leaders", () => {
    const detail = detailOf([version(1, "worker-a"), version(2, "worker-b")]);
    const sessions = artifactSessions(
      detail,
      deps({
        shownIn: [
          { sessionId: "worker-a", messageId: "m1" },
          { sessionId: "leader-3", messageId: "s1" },
          { sessionId: "leader-1", messageId: "s2" },
        ],
        messageThread: (sessionId, messageId) => ({ s1: "q-7", s2: "t-3", m1: "main" })[messageId],
        claimedQuest: (sessionId) => (sessionId === "worker-b" ? "q-9" : undefined),
      }),
    );
    expect(sessions).toEqual([
      { sessionId: "worker-b", relation: "wrote", threadKey: "main" },
      { sessionId: "worker-a", relation: "wrote", threadKey: "main" },
      // leader-1 both shared it and leads worker-a: its share comes first and names the thread.
      { sessionId: "leader-1", relation: "shared", threadKey: "t-3" },
      { sessionId: "leader-3", relation: "shared", threadKey: "q-7" },
      // leader-2 leads worker-b only: its thread is the quest worker-b is on.
      { sessionId: "leader-2", relation: "leads", threadKey: "q-9" },
    ]);
  });

  it("leaves out archived and unlisted sessions, and shares whose message is gone", () => {
    const detail = detailOf([version(1, "gone"), version(2, "unlisted")]);
    const sessions = artifactSessions(
      detail,
      deps({
        shownIn: [
          { sessionId: "leader-3", messageId: "deleted" },
          { sessionId: "leader-1", messageId: "s1" },
        ],
        messageThread: (_sessionId, messageId) => (messageId === "s1" ? "q-1" : undefined),
      }),
    );
    expect(sessions).toEqual([{ sessionId: "leader-1", relation: "shared", threadKey: "q-1" }]);
  });
});
