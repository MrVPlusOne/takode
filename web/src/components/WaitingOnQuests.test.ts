import { describe, expect, it } from "vitest";
import type { QuestListPreview } from "../types.js";
import { describeWaitedOnQuest } from "./WaitingOnQuests.js";

// Where a waited-on quest stands when no loaded board holds it, as for a quest on another
// leader's board: the line falls back to the quest record (or its title preview).
describe("describeWaitedOnQuest", () => {
  const record = (overrides: Partial<QuestListPreview>) =>
    ({ questId: "q-5", title: "Review the redesign", status: "in_progress", ...overrides }) as QuestListPreview;

  it("uses the quest's status and its recorded leader when no board holds it", () => {
    const info = describeWaitedOnQuest("q-5", record({ leaderSessionId: "leader-2" }), null, null, []);
    expect(info).toMatchObject({
      title: "Review the redesign",
      stateLabel: "in progress",
      worker: null,
      leaderSessionId: "leader-2",
    });
  });

  it("reads a finished quest as Done, or Cancelled", () => {
    expect(describeWaitedOnQuest("q-5", record({ status: "done" }), null, null, []).stateLabel).toBe("Done");
    expect(
      describeWaitedOnQuest("q-5", record({ status: "done", cancelled: true } as never), null, null, []).stateLabel,
    ).toBe("Cancelled");
  });

  it("falls back to the title preview, and to opening the quest when no leader is known", () => {
    expect(describeWaitedOnQuest("q-5", null, "From the preview", null, [])).toMatchObject({
      title: "From the preview",
      stateLabel: null,
      leaderSessionId: null,
    });
  });
});
