import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** One-off credentials of a runner process: the token it gets, and the hash the server keeps. */
export function issueRunnerToken(): { token: string; tokenHash: string } {
  const token = randomBytes(24).toString("hex");
  return { token, tokenHash: createHash("sha256").update(token).digest("hex") };
}

export function runnerTokenMatches(tokenHash: string, token: string): boolean {
  return timingSafeEqual(Buffer.from(tokenHash, "hex"), createHash("sha256").update(token).digest());
}
