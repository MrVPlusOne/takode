/**
 * A follow-up quest changes nothing in the record of the quest it follows, so a browser showing that
 * finished quest must learn from the follow-up's own update that its follow-up list is out of date.
 */
import { beforeEach, expect, it, vi } from "vitest";
import type { QuestmasterTask } from "./types.js";
import { useStore } from "./store.js";

const hydrate = vi.hoisted(() => vi.fn(() => Promise.resolve(null)));
vi.mock("./utils/quest-detail-hydration.js", () => ({ hydrateQuestDetail: hydrate }));

import { handleQuestListUpdated } from "./ws-quest-handlers.js";

const FOLLOWED = "q-1";
const OTHER = "q-7";

function load(relatedQuests: QuestmasterTask["relatedQuests"]) {
  const record = (questId: string, related: QuestmasterTask["relatedQuests"]) =>
    ({ questId, version: 1, title: questId, status: "done", relatedQuests: related }) as unknown as QuestmasterTask;
  useStore.setState({
    questDetails: new Map([
      [FOLLOWED, record(FOLLOWED, relatedQuests)],
      [OTHER, record(OTHER, [])],
    ]),
    refreshQuestAutocompleteCandidates: vi.fn(() => Promise.resolve()),
    refreshQuestSummary: vi.fn(() => Promise.resolve()),
  });
}
const update = (fields: { followUpOf?: string[] }) =>
  handleQuestListUpdated({
    type: "quest_list_updated",
    quest: { questId: "q-2", title: "Rest", version: 1, ...fields },
  });
const listed = { questId: "q-2", kind: "has_follow_up" as const, explicit: true };

beforeEach(() => hydrate.mockClear());

it.each([
  ["gains", [], [FOLLOWED]],
  ["loses", [listed], []],
])("reloads the followed quest when it %s a follow-up", (_, related, followUpOf) => {
  load(related);
  update({ followUpOf });
  expect(hydrate.mock.calls).toEqual([[FOLLOWED]]);
});

it("reloads nothing when the follow-up is listed already, or the update doesn't say", () => {
  load([listed]);
  update({ followUpOf: [FOLLOWED] });
  update({});
  expect(hydrate).not.toHaveBeenCalled();
});
