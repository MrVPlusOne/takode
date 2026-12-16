import { handleOpenInSideClick, openQuestInSide } from "../utils/side-column.js";
import { useState, useRef, useEffect, type MouseEvent, type ReactNode } from "react";
import { useStore } from "../store.js";
import type { QuestmasterTask } from "../types.js";
import { QuestHoverCard } from "./QuestHoverCard.js";
import {
  openQuestOverlayRouteAware,
  withQuestFeedbackInHash,
  withQuestIdInHash,
  withQuestRoundInHash,
} from "../utils/routing.js";
import { navigateTo } from "../utils/navigation.js";
import { useHashLocation } from "../utils/hash-location.js";
import { hydrateQuestDetail } from "../utils/quest-detail-hydration.js";
import { QuestFeedInlineLink } from "./QuestFeedInlineLink.js";
import { useHoverCardsSuppressed } from "./hover-card-suppression-context.js";
import { useResetOnConversationReturn } from "./KeptConversationViews.js";

const questIndexCache = new WeakMap<QuestmasterTask[], Map<string, QuestmasterTask>>();
function findQuestById(quests: QuestmasterTask[], questId: string): QuestmasterTask | null {
  let index = questIndexCache.get(quests);
  if (!index) {
    index = new Map(quests.map((quest) => [quest.questId.toLowerCase(), quest]));
    questIndexCache.set(quests, index);
  }
  return index.get(questId.toLowerCase()) ?? null;
}

export function QuestInlineLink({
  questId,
  children,
  className = "cc-quest-link hover:underline",
  stopPropagation = false,
  hoverCardZIndexClassName,
  onNavigate,
  onSessionNavigate,
  feedbackIndex,
  round,
  surface = "legacy",
}: {
  questId: string;
  feedbackIndex?: number;
  /** One-based round of a reopened quest to open at. */
  round?: number;
  children?: ReactNode;
  className?: string;
  stopPropagation?: boolean;
  hoverCardZIndexClassName?: string;
  onNavigate?: () => void;
  /** Chat-feed links only: called after going to a session (the quest's thread icon or the preview's session buttons). */
  onSessionNavigate?: () => void;
  surface?: "legacy" | "chat-feed";
}) {
  if (surface === "chat-feed") {
    return (
      <QuestFeedInlineLink
        key={`${questId.toLowerCase()}:${Number.isSafeInteger(feedbackIndex) ? feedbackIndex : round ? `round-${round}` : "quest"}`}
        questId={questId}
        feedbackIndex={feedbackIndex}
        round={round}
        className={className}
        stopPropagation={stopPropagation}
        onNavigate={onNavigate}
        onSessionNavigate={onSessionNavigate}
      >
        {children}
      </QuestFeedInlineLink>
    );
  }
  return (
    <LegacyQuestInlineLink
      questId={questId}
      feedbackIndex={feedbackIndex}
      round={round}
      className={className}
      stopPropagation={stopPropagation}
      hoverCardZIndexClassName={hoverCardZIndexClassName}
      onNavigate={onNavigate}
    >
      {children}
    </LegacyQuestInlineLink>
  );
}

function LegacyQuestInlineLink({
  questId,
  children,
  className,
  stopPropagation,
  hoverCardZIndexClassName,
  onNavigate,
  feedbackIndex,
  round,
}: {
  questId: string;
  feedbackIndex?: number;
  round?: number;
  children?: ReactNode;
  className: string;
  stopPropagation: boolean;
  hoverCardZIndexClassName?: string;
  onNavigate?: () => void;
}) {
  const hoverCardsSuppressed = useHoverCardsSuppressed();
  const quest = useStore((s) => s.questDetails?.get(questId.toLowerCase()) ?? findQuestById(s.quests ?? [], questId));
  const hash = useHashLocation();
  const [hoverRect, setHoverRect] = useState<DOMRect | null>(null);
  const [hoverFetchState, setHoverFetchState] = useState<"idle" | "loading" | "error">("idle");
  const hideHoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (hideHoverTimerRef.current) clearTimeout(hideHoverTimerRef.current);
    };
  }, []);
  // Back from a hidden kept conversation, a hover card open when it was hidden goes with it.
  useResetOnConversationReturn(() => setHoverRect(null));

  const normalizedFeedbackIndex =
    Number.isSafeInteger(feedbackIndex) && feedbackIndex! >= 0 ? feedbackIndex : undefined;
  const questHash = round
    ? withQuestRoundInHash(hash, questId, round)
    : normalizedFeedbackIndex === undefined
      ? withQuestIdInHash(hash, questId)
      : withQuestFeedbackInHash(hash, questId, normalizedFeedbackIndex);
  const targetLabel = round
    ? `${questId} round ${round}`
    : normalizedFeedbackIndex === undefined
      ? questId
      : `${questId} feedback #${normalizedFeedbackIndex}`;
  const title =
    hoverFetchState === "loading"
      ? `Loading ${questId} preview`
      : hoverFetchState === "error"
        ? `Preview unavailable for ${questId}`
        : `Open ${targetLabel}`;

  function handleLinkMouseEnter(e: MouseEvent<HTMLAnchorElement>) {
    if (hideHoverTimerRef.current) clearTimeout(hideHoverTimerRef.current);
    setHoverRect(e.currentTarget.getBoundingClientRect());
    setHoverFetchState("loading");
    void hydrateQuestDetail(questId)
      .then(() => {
        if (mountedRef.current) setHoverFetchState("idle");
      })
      .catch(() => {
        if (mountedRef.current) setHoverFetchState("error");
      });
  }

  function handleLinkMouseLeave() {
    if (hideHoverTimerRef.current) clearTimeout(hideHoverTimerRef.current);
    hideHoverTimerRef.current = setTimeout(() => setHoverRect(null), 100);
  }

  function handleHoverCardEnter() {
    if (hideHoverTimerRef.current) clearTimeout(hideHoverTimerRef.current);
  }

  function handleHoverCardLeave() {
    setHoverRect(null);
  }

  return (
    <>
      <a
        href={questHash}
        onClick={(e) => {
          if (stopPropagation) e.stopPropagation();
          const open = () => {
            if (normalizedFeedbackIndex === undefined && !round) {
              openQuestOverlayRouteAware(questId);
            } else {
              if (round) useStore.getState().openQuestOverlay(questId, undefined, undefined, round);
              else useStore.getState().openQuestOverlay(questId, undefined, normalizedFeedbackIndex);
              navigateTo(questHash);
            }
            onNavigate?.();
          };
          // The open-in-side click shows the quest's details in the side column, never a new window.
          if (e.button === 0 && handleOpenInSideClick(e, () => openQuestInSide(questId), open)) return;
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          open();
        }}
        onMouseEnter={hoverCardsSuppressed ? undefined : handleLinkMouseEnter}
        onMouseLeave={hoverCardsSuppressed ? undefined : handleLinkMouseLeave}
        className={className}
        title={title}
        // Its hover card says more than a tooltip would, and in the same place.
        data-tooltip={hoverCardsSuppressed ? undefined : "off"}
      >
        {children ?? questId}
      </a>
      {!hoverCardsSuppressed && quest && hoverRect && hoverFetchState === "idle" && (
        <QuestHoverCard
          quest={quest}
          anchorRect={hoverRect}
          onMouseEnter={handleHoverCardEnter}
          onMouseLeave={handleHoverCardLeave}
          zIndexClassName={hoverCardZIndexClassName}
          onOpenQuest={onNavigate}
        />
      )}
    </>
  );
}
