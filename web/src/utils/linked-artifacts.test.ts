/** A draft link turns into a green check once the user copied the whole draft (its newest version). */
import type { ArtifactDetail } from "../../shared/artifact-library.js";
import { isDraftCopied } from "./linked-artifacts.js";

const artifact = (kind: string, latest: { parts?: number; copied?: number[] }) =>
  ({ id: "a", kind, latest }) as unknown as ArtifactDetail;

describe("isDraftCopied", () => {
  it("needs every part of the newest version", () => {
    expect(isDraftCopied(artifact("post", {}))).toBe(false);
    expect(isDraftCopied(artifact("post", { copied: [0] }))).toBe(true);
    // A post with replies is out only when each of them was copied.
    expect(isDraftCopied(artifact("post", { parts: 3, copied: [0, 2] }))).toBe(false);
    expect(isDraftCopied(artifact("post", { parts: 3, copied: [0, 2, 1] }))).toBe(true);
  });

  it("is only about drafts", () => {
    expect(isDraftCopied(artifact("report", { copied: [0] }))).toBe(false);
    expect(isDraftCopied(null)).toBe(false);
    expect(isDraftCopied(undefined)).toBe(false);
  });
});
