import { describe, expect, it } from "vitest";
import {
  memorySessionSpaceSlugForTreeGroup,
  memorySessionSpaceSlugsForTreeGroups,
  planSessionMemorySpaceBackfill,
} from "./session-memory-space.js";

const treeState = {
  groups: [
    { id: "default", name: "Default" },
    { id: "acme", name: "Acme" },
  ],
};

describe("session-memory-space", () => {
  it("derives default memory slugs from tree group names with default fallback", () => {
    expect(memorySessionSpaceSlugForTreeGroup(treeState, "acme", "Takode")).toBe("Acme");
    expect(memorySessionSpaceSlugForTreeGroup(treeState, "default", "Takode")).toBe("Takode");
    expect(memorySessionSpaceSlugForTreeGroup(treeState, undefined, "Takode")).toBe("Takode");
    expect(memorySessionSpaceSlugsForTreeGroups(treeState, "Takode")).toEqual(["Takode", "Acme"]);
  });

  it("plans non-destructive backfill for restored sessions missing memory space metadata", () => {
    const updates = planSessionMemorySpaceBackfill(
      [
        { sessionId: "dreamer", treeGroupId: "acme" },
        { sessionId: "stale-default", treeGroupId: "acme", memorySessionSpaceSlug: "Takode" },
        { sessionId: "already-fixed", treeGroupId: "acme", memorySessionSpaceSlug: "Acme" },
        { sessionId: "explicit-cross-space", treeGroupId: "acme", memorySessionSpaceSlug: "Research" },
        { sessionId: "takode-default", treeGroupId: "default" },
      ],
      treeState,
      "Takode",
    );

    expect(updates).toEqual([
      { sessionId: "dreamer", treeGroupId: "acme", memorySessionSpaceSlug: "Acme" },
      { sessionId: "stale-default", treeGroupId: "acme", memorySessionSpaceSlug: "Acme" },
    ]);
  });
});
