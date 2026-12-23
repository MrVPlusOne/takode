import { useEffect } from "react";
import { onStartedQuestsChanged } from "../api/started-quests.js";
import { useStore } from "../store.js";
import type { QuestmasterTask } from "../types.js";
import { hydrateQuestDetail } from "../utils/quest-detail-hydration.js";
import { QuestInlineLink } from "./QuestInlineLink.js";

/** A follow-up opened from a quest: when, and the user's message it was filed from, if any. */
export interface OpenedFollowUp {
  questId: string;
  at: number;
  startedFromMessageId?: string;
}

/** The follow-ups opened from this quest, oldest first. */
export function openedFollowUps(quest: QuestmasterTask | null): OpenedFollowUp[] {
  return (quest?.relatedQuests ?? [])
    .flatMap(({ kind, questId, createdAt, startedFromMessageId }) =>
      kind === "has_follow_up" && createdAt !== undefined ? [{ questId, at: createdAt, startedFromMessageId }] : [],
    )
    .sort((a, b) => a.at - b.at);
}

/**
 * Reloads a thread's quest when its session reconnects, in case a follow-up was filed meanwhile.
 * While connected, quest updates do this (`refreshFollowedQuests`).
 */
export function useFollowUpsAfterReconnect(questId: string | null, sessionId: string): void {
  useEffect(() => {
    if (!questId) return;
    return onStartedQuestsChanged((changed) => {
      if (changed !== sessionId) return;
      hydrateQuestDetail(questId).catch((error: unknown) =>
        console.warn(`[follow-up-quests] ${questId} refresh failed`, error),
      );
    });
  }, [questId, sessionId]);
}

/**
 * Says, where it happened in a quest's thread, that work went on in other quests, each a plain link.
 * It stands on its own among the turn's rows, so folding the leader's activity never hides it.
 */
export function OpenedFollowUpsLine({ questIds }: { questIds: readonly string[] }) {
  const single = questIds.length === 1;
  return (
    <div className="min-w-0 max-w-3xl text-sm text-cc-muted" data-testid="opened-follow-ups">
      {single ? "Opened a follow-up quest: " : `Opened ${questIds.length} follow-up quests:`}
      {single ? (
        <TitledQuestLink questId={questIds[0]} />
      ) : (
        <ul className="mt-0.5 space-y-0.5 pl-3">
          {questIds.map((questId) => (
            <li key={questId}>
              <TitledQuestLink questId={questId} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Opens a follow-up's own thread with the quests it follows. */
export function FollowUpOfLine({ questIds }: { questIds: readonly string[] }) {
  return (
    <div className="mb-2 ml-9 max-w-3xl text-[12px] text-cc-muted" data-testid="quest-follow-up-of">
      Follow-up of{" "}
      {questIds.map((questId, index) => (
        <span key={questId}>
          {index > 0 && ", "}
          <TitledQuestLink questId={questId} />
        </span>
      ))}
    </div>
  );
}

function TitledQuestLink({ questId }: { questId: string }) {
  const title = useStore((state) => state.questTitlePreviews.get(questId)?.title);
  useEffect(() => {
    if (!title) void useStore.getState().hydrateQuestTitles([questId]);
  }, [questId, title]);
  return (
    <QuestInlineLink questId={questId} surface="chat-feed">
      {title ?? questId}
    </QuestInlineLink>
  );
}
