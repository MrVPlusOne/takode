import { describe, expect, it } from "vitest";
import { buildBatchItemInstructions, itemPermissions } from "./batch-item-instructions.js";

/**
 * What a batch item starts with: its permissions follow its owner's leader the way
 * `takode spawn` gives them to a leader's workers, and how it waits depends on whether
 * its backend tells it when a background command ends.
 */
describe("itemPermissions", () => {
  it("runs items without prompts only when the leader does", () => {
    expect(itemPermissions("bypassPermissions", "claude")).toEqual({ askPermission: false });
    expect(itemPermissions("bypassPermissions", "codex")).toEqual({
      permissionMode: "codex-full-access",
      askPermission: false,
    });
    // An asking leader's items ask too (Claude starts in plan mode, as workers do).
    expect(itemPermissions("plan", "claude")).toEqual({});
    expect(itemPermissions("default", "codex")).toEqual({});
    expect(itemPermissions(undefined, "claude")).toEqual({});
    // A Codex leader's own profile carries over to Codex items.
    expect(itemPermissions("codex-auto-review", "codex")).toEqual({ permissionMode: "codex-auto-review" });
  });
});

describe("buildBatchItemInstructions", () => {
  const link = {
    batchId: "bt-1",
    batchName: "figures",
    itemKey: "a",
    ownerSessionId: "o",
    questId: "q-1",
    worktree: true,
  };

  it("tells Codex and Antigravity items to wait on a timer, since they get no notice when a command ends", () => {
    for (const backend of ["codex", "antigravity"]) {
      expect(buildBatchItemInstructions({ ...link, ownerNum: 7, backend })).toContain("takode timer");
    }
    expect(buildBatchItemInstructions({ ...link, ownerNum: 7, backend: "claude" })).not.toContain("takode timer");
  });
});
