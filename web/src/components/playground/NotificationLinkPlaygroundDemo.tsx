import { useEffect } from "react";
import {
  LEADER_THREAD_TABS_PROJECTION,
  type LeaderThreadTabsProjectionValue,
} from "../../../shared/leader-thread-tabs-projection.js";
import { syncedProjectionEntryId } from "../../../shared/synced-projection.js";
import { useStore } from "../../store.js";
import type { QuestmasterTask, SessionNotification } from "../../types.js";
import { MarkdownContent } from "../MarkdownContent.js";

const DEMO_SESSION_ID = "playground-notification-link-worker";

const DEMO_NOTIFICATIONS: SessionNotification[] = [
  {
    id: "n-3",
    category: "needs-input",
    summary: "Approve the staged rollout?",
    questions: [{ prompt: "Roll out to all regions?" }, { prompt: "Keep the old flag for a week?" }],
    timestamp: Date.now() - 300_000,
    messageId: null,
    threadKey: "main",
    done: false,
  },
  {
    id: "n-4",
    category: "needs-input",
    summary: "Pick a cache eviction policy",
    timestamp: Date.now() - 200_000,
    messageId: null,
    threadKey: "main",
    done: false,
    muted: true,
    snoozedUntil: Date.now() + 3_600_000,
  },
  {
    id: "n-2",
    category: "needs-input",
    summary: "Rename the settings group?",
    timestamp: Date.now() - 900_000,
    messageId: null,
    threadKey: "main",
    done: true,
  },
];

/** Notification links in prose: each says whether it still waits on the user; hover shows the prompt, click opens the card's thread. */
export function PlaygroundNotificationLinkDemo() {
  // Other Playground sections replace sdkSessions when they mount, so re-seed whenever the demo session goes missing.
  const seeded = useStore(
    (state) =>
      state.sessionNotifications.has(DEMO_SESSION_ID) &&
      state.sdkSessions.some((session) => session.sessionId === DEMO_SESSION_ID),
  );
  useEffect(() => {
    if (seeded) return;
    useStore.setState((state) => {
      const sdkSessions = state.sdkSessions.some((session) => session.sessionId === DEMO_SESSION_ID)
        ? state.sdkSessions
        : [
            ...state.sdkSessions,
            {
              sessionId: DEMO_SESSION_ID,
              state: "connected" as const,
              cwd: "/Users/stan/Dev/takode",
              createdAt: Date.now() - 120_000,
              sessionNum: 5791,
              name: "Rollout Worker",
            },
          ];
      const sessionNotifications = new Map(state.sessionNotifications);
      sessionNotifications.set(DEMO_SESSION_ID, DEMO_NOTIFICATIONS);
      return { sdkSessions, sessionNotifications };
    });
  }, [seeded]);

  return (
    <MarkdownContent text="Waiting on [the rollout question](session:5791:notification:3), [the eviction policy](session:5791:notification:4) and [the settings rename](session:5791:notification:2). A link to a missing session renders muted: [old question](session:9999:notification:1)." />
  );
}

const DEMO_LEADER_ID = "playground-quest-link-leader";
const NOTHING = { needsInput: false, mutedNeedsInput: false, reviewUnread: false, updatedAt: 0, changedAt: 0 };
const DEMO_QUESTS = [
  { questId: "q-5791", title: "Staged rollout", attention: { ...NOTHING, needsInput: true } },
  { questId: "q-5792", title: "Cache eviction report", attention: { ...NOTHING, reviewUnread: true } },
  { questId: "q-5793", title: "Settings rename", attention: NOTHING },
  { questId: "q-5794", title: "Old flag cleanup", attention: NOTHING },
];

/** Quest links in chat: the thread icon after each says what the quest's thread still wants from the user. */
export function PlaygroundQuestLinkNeedDemo() {
  const entryId = syncedProjectionEntryId(LEADER_THREAD_TABS_PROJECTION, DEMO_LEADER_ID);
  const seeded = useStore(
    (state) =>
      state.syncedProjectionKeys.has(entryId) &&
      state.sdkSessions.some((session) => session.sessionId === DEMO_LEADER_ID),
  );
  useEffect(() => {
    if (seeded) return;
    useStore.setState((state) => ({
      sdkSessions: [
        ...state.sdkSessions.filter((session) => session.sessionId !== DEMO_LEADER_ID),
        {
          sessionId: DEMO_LEADER_ID,
          state: "connected" as const,
          cwd: "/Users/stan/Dev/takode",
          createdAt: 1,
          sessionNum: 5790,
          name: "Rollout Leader",
          isOrchestrator: true,
        },
      ],
      questDetails: new Map([
        ...state.questDetails,
        ...DEMO_QUESTS.map(
          ({ questId, title }) =>
            [
              questId,
              {
                id: questId,
                questId,
                title,
                version: 1,
                status: "in_progress",
                createdAt: 1,
                leaderSessionId: DEMO_LEADER_ID,
              } as unknown as QuestmasterTask,
            ] as const,
        ),
      ]),
      syncedProjectionKeys: new Set([...state.syncedProjectionKeys, entryId]),
      syncedProjectionValues: new Map(state.syncedProjectionValues).set(entryId, {
        currentQuestStateVersion: 1,
        tabState: null,
        tabs: DEMO_QUESTS.map(({ questId, title, attention }) => ({ threadKey: questId, questId, title, attention })),
        mainAttention: NOTHING,
        threadStatuses: {},
        activePhaseSummary: [],
        yourTurn: { "q-5793": { note: "Pick a new name", setAt: 1 } },
      } as unknown as LeaderThreadTabsProjectionValue),
    }));
  }, [entryId, seeded]);
  return (
    <MarkdownContent
      questLinkSurface="chat-feed"
      text="A question waits in [the rollout](quest:q-5791), [the eviction report](quest:q-5792) is unread, [the settings rename](quest:q-5793) is your turn, and [the old flag](quest:q-5794) needs nothing."
    />
  );
}
