import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

let tempDir: string;
let questStore: typeof import("./quest-store.js");

const mockHomedir = vi.hoisted(() => {
  let dir = "";
  return {
    get: () => dir,
    set: (next: string) => {
      dir = next;
    },
  };
});

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => mockHomedir.get() };
});

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "quest-relationships-test-"));
  mockHomedir.set(tempDir);
  vi.resetModules();
  questStore = await import("./quest-store.js");
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("quest store relationships", () => {
  it("persists explicit follow-up relationships and derives backlinks on read", async () => {
    // Covers the persisted store path plus the read-time backlink enrichment used by CLI/API consumers.
    const earlier = await questStore.createQuest({ title: "Original" });
    const followUp = await questStore.createQuest({
      title: "Follow-up",
      relationships: { followUpOf: [earlier.questId] },
    });

    expect(followUp.relationships).toEqual({ followUpOf: [earlier.questId] });

    const storedEarlier = await questStore.getQuest(earlier.questId);
    const storedFollowUp = await questStore.getQuest(followUp.questId);

    expect(storedEarlier?.relatedQuests).toEqual([
      { questId: followUp.questId, kind: "has_follow_up", explicit: true, createdAt: followUp.createdAt },
    ]);
    expect(storedFollowUp?.relatedQuests).toEqual([{ questId: earlier.questId, kind: "follow_up_of", explicit: true }]);
  });

  it("updates follow-up relationships through patchQuest", async () => {
    // Ensures same-stage edits can add or replace explicit relationships without a status transition.
    const earlier = await questStore.createQuest({ title: "Original" });
    const followUp = await questStore.createQuest({ title: "Follow-up" });

    await questStore.patchQuest(followUp.questId, { relationships: { followUpOf: [earlier.questId] } });

    expect((await questStore.getQuest(earlier.questId))?.relatedQuests).toEqual([
      { questId: followUp.questId, kind: "has_follow_up", explicit: true, createdAt: followUp.createdAt },
    ]);
  });

  it("keeps the message a quest started from when follow-ups change, and the follow-ups when it is recorded", async () => {
    // Relationship edits apply key by key: `quest edit --clear-follow-up-of` must not drop
    // the source message, and `--source-message` must not drop follow-ups. Both survive a
    // status transition, which builds a new quest version.
    const startedFrom = { sessionId: "leader-1", messageId: "msg-1", threadKey: "main", timestamp: 5 };
    const earlier = await questStore.createQuest({ title: "Original" });
    const quest = await questStore.createQuest({
      title: "Forked",
      relationships: { followUpOf: [earlier.questId] },
    });

    await questStore.patchQuest(quest.questId, { relationships: { startedFrom } });
    expect((await questStore.getQuest(quest.questId))?.relationships).toEqual({
      followUpOf: [earlier.questId],
      startedFrom,
    });

    await questStore.patchQuest(quest.questId, { relationships: { followUpOf: [] } });
    await questStore.transitionQuest(quest.questId, { status: "refined", description: "Refined" });
    expect((await questStore.getQuest(quest.questId))?.relationships).toEqual({ startedFrom });
  });

  it("keeps the own-thread mark on a source message through create, edit and transition", async () => {
    // `quest create/edit --own-thread` sets ownThread on startedFrom; the store once dropped it
    // while normalizing, so every such quest stayed a side quest of the thread it was asked in.
    const startedFrom = { sessionId: "leader-1", messageId: "msg-1", threadKey: "q-7", timestamp: 5, ownThread: true };
    const created = await questStore.createQuest({ title: "Batch", relationships: { startedFrom } });
    expect(created.relationships?.startedFrom).toEqual(startedFrom);

    const { ownThread: _ownThread, ...sideQuestSource } = startedFrom;
    const edited = await questStore.createQuest({ title: "Side", relationships: { startedFrom: sideQuestSource } });
    await questStore.patchQuest(edited.questId, { relationships: { startedFrom } });
    await questStore.transitionQuest(edited.questId, { status: "refined", description: "Refined" });
    expect((await questStore.getQuest(edited.questId))?.relationships?.startedFrom).toEqual(startedFrom);
  });

  it("drops a malformed source message instead of storing it", async () => {
    const quest = await questStore.createQuest({
      title: "Forked",
      relationships: { startedFrom: { sessionId: "leader-1", messageId: "", threadKey: "main", timestamp: 5 } },
    });
    expect(quest.relationships).toBeUndefined();
  });
});
