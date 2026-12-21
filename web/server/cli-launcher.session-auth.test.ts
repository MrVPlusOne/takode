import { describe, expect, it } from "vitest";
import { CliLauncher } from "./cli-launcher.js";
import type { SdkSessionInfo } from "./session-info.js";

// Session auth tokens across archiving, with real random tokens (other launcher
// tests mock randomUUID, so they cannot tell an old token from a new one).
// Archiving refuses the session's token without discarding it, because an archive
// whose kill fails rolls back and leaves the process running; a session that
// really comes back from the archive gets a new token, so whatever kept the old
// one (leftover background commands, copies of its env) stays locked out.

function launcherWithSession(): { launcher: CliLauncher; id: string; info: SdkSessionInfo } {
  const launcher = new CliLauncher(3456, { serverId: "test-server-id" });
  const id = "session-1";
  const info = { sessionId: id, state: "connected", cwd: "/tmp", createdAt: 1 } as SdkSessionInfo;
  (launcher as unknown as { sessions: Map<string, SdkSessionInfo> }).sessions.set(id, info);
  return { launcher, id, info };
}

describe("session auth tokens across archiving", () => {
  it("refuses an archived session's token and gives it a different one when it comes back", () => {
    const { launcher, id } = launcherWithSession();
    const token = launcher.getSessionAuthToken(id)!;
    expect(launcher.verifySessionAuthToken(id, token)).toBe(true);

    launcher.setArchived(id, true);
    expect(launcher.verifySessionAuthToken(id, token)).toBe(false);
    expect(launcher.getSessionAuthToken(id)).toBeUndefined();

    // What the unarchive route and a replaced worker's restore do.
    launcher.setArchived(id, false);
    launcher.issueNewSessionAuthToken(id);
    const reissued = launcher.getSessionAuthToken(id)!;
    expect(reissued).not.toBe(token);
    expect(launcher.verifySessionAuthToken(id, token)).toBe(false);
    expect(launcher.verifySessionAuthToken(id, reissued)).toBe(true);
    expect(launcher.getSessionIdentityEnv(id)?.COMPANION_AUTH_TOKEN).toBe(reissued);
  });

  it("keeps the running process's token valid when a failed archive rolls back", () => {
    // archiveSingleSession marks the session archived, then kills it; when the kill
    // throws it unarchives again without issuing a token, and the process keeps going.
    const { launcher, id } = launcherWithSession();
    const token = launcher.getSessionIdentityEnv(id)!.COMPANION_AUTH_TOKEN;

    launcher.setArchived(id, true);
    launcher.setArchived(id, false);
    expect(launcher.verifySessionAuthToken(id, token)).toBe(true);
  });

  it("refuses the token in an archived session's identity env, before and after it comes back", () => {
    // Timer checks get the session's identity env; one firing just after archiving
    // must not yield a token that works then or once the session is unarchived.
    const { launcher, id } = launcherWithSession();
    launcher.setArchived(id, true);
    const token = launcher.getSessionIdentityEnv(id)!.COMPANION_AUTH_TOKEN;
    expect(token).toBeTruthy();
    expect(launcher.verifySessionAuthToken(id, token)).toBe(false);

    launcher.setArchived(id, false);
    launcher.issueNewSessionAuthToken(id);
    expect(launcher.verifySessionAuthToken(id, token)).toBe(false);
  });
});
