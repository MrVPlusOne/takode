import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  forwardRef,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type MutableRefObject,
  type PointerEvent,
  type ReactNode,
} from "react";
import { createHoverPreviewPortal } from "./HoverPreview.js";
import { useResetOnConversationReturn } from "./KeptConversationViews.js";
import { useOutsidePress } from "../hooks/useOutsidePress.js";
import { THREAD_NEED_LABELS, useThreadNeed, type ThreadNeed } from "../utils/thread-need.js";
import { AttentionKindIcon, attentionTone, type AttentionKind } from "./AttentionKind.js";
import { useLongPress } from "../hooks/useLongPress.js";
import { getQuestOwnerSessionId } from "../utils/quest-helpers.js";
import { questMenuItems } from "../utils/quest-menu.js";
import { selectedTextWithin } from "../utils/selection-text.js";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu.js";
import { isDeletedQuestFeedbackEntry } from "../../shared/quest-feedback.js";
import { useStore } from "../store.js";
import {
  handleOpenInSideClick,
  isPaneClick,
  wantsSideClick,
  openConversationInSide,
  openQuestInSide,
} from "../utils/side-column.js";
import type { AppState } from "../store-types.js";
import type { QuestListPreview, QuestmasterTask } from "../types.js";
import { navigateTo } from "../utils/navigation.js";
import { currentCachedQuestDetail, hydrateQuestDetail } from "../utils/quest-detail-hydration.js";
import { getQuestRecordStatusTheme } from "../utils/quest-status-theme.js";
import { getQuestStatusPresentation } from "../utils/quest-status-presentation.js";
import { findQuestJourneyContext, resolveQuestSessionTargets } from "../utils/quest-journey-context.js";
import { selectCanonicalQuestTitle } from "../utils/quest-title-index.js";
import { useHashLocation } from "../utils/hash-location.js";
import {
  isSessionThreadRoute,
  navigateToSessionThread,
  openQuestOverlayRouteAware,
  withQuestFeedbackInHash,
  withQuestIdInHash,
  withQuestRoundInHash,
} from "../utils/routing.js";
import {
  QuestPreviewCardContent,
  QuestPreviewHeaderAction,
  QuestPreviewSessionActions,
} from "./QuestPreviewCardContent.js";
import { chooseLegacyQuestHoverPlacement } from "./quest-hover-card-placement.js";
import { usePreviewSheetHistoryEntry } from "./quest-preview-sheet-history.js";
import {
  chooseQuestRichPopoverPlacement,
  chooseQuestTitlePlacement,
  collectNonEmptyClientRects,
  getVisualViewportRect,
  previewRectVisibleInViewport,
  type PreviewPlacement,
  type PreviewPoint,
  type PreviewRect,
} from "./quest-feed-preview-geometry.js";

/** How the thread icon looks while the quest's thread still wants something from the user. */
const NEED_KIND: Record<ThreadNeed, AttentionKind> = {
  question: "needs-input",
  "your-turn": "your-turn",
  unread: "unread",
};

const HOVER_ARM_MS = 250;
const MICRO_LEAVE_GRACE_MS = 150;
const TITLE_LOGICAL_WIDTH_PX = 320;
const RICH_LOGICAL_WIDTH_PX = 560;
const RICH_MAX_LOGICAL_HEIGHT_PX = 544;
const NARROW_RICH_BREAKPOINT_PX = 640;
const NEARBY_CONTROL_GAP_PX = 72;

const FOCUSABLE_CONTROL_SELECTOR =
  'a[href],area[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),summary,iframe,audio[controls],video[controls],[contenteditable]:not([contenteditable="false"]),[tabindex]:not([tabindex="-1"])';

const questIndexCache = new WeakMap<QuestmasterTask[], Map<string, QuestmasterTask>>();

function findQuestById(quests: QuestmasterTask[], questId: string): QuestmasterTask | null {
  let index = questIndexCache.get(quests);
  if (!index) {
    index = new Map(quests.map((quest) => [quest.questId.toLowerCase(), quest]));
    questIndexCache.set(quests, index);
  }
  return index.get(questId.toLowerCase()) ?? null;
}

/**
 * The leader whose thread tab belongs to the quest, as far as the browser already knows: from the
 * quest's record when loaded, else from a loaded board that holds it. Resolved like the preview's
 * Open Thread button.
 */
function selectQuestThreadLeaderId(
  state: AppState,
  questId: string,
  fetched: QuestmasterTask | null = null,
): string | null {
  const quest =
    fetched ??
    state.questDetails?.get(questId) ??
    findQuestById(state.quests ?? [], questId) ??
    ({ questId } as QuestListPreview);
  const context = findQuestJourneyContext(
    quest,
    state.sessionBoards,
    state.sessionCompletedBoards,
    state.sessionBoardRowStatuses,
  );
  return resolveQuestSessionTargets(quest, context, state.sdkSessions).leaderSessionId;
}

function questRecordLoaded(state: AppState, questId: string): boolean {
  return state.questDetails?.has(questId) === true || findQuestById(state.quests ?? [], questId) !== null;
}

type PreviewPhase = "idle" | "arming" | "micro" | "rich-loading" | "rich-ready" | "rich-error";
type ControlKey = "link" | "preview" | "link-proxy" | "rich";
type RichOpenMode = "hover" | "explicit";
type RichPlacement =
  | ({
      kind: "popover";
      width: number;
      maxHeight: number;
      /** Where the hover card covers the hovered link fragment or the icon, which then stay reachable. */
      linkBridgeRect?: PreviewRect;
      iconBridgeRect?: PreviewRect;
    } & PreviewPlacement)
  | { kind: "bottom-sheet"; left: number; top: number; width: number; maxHeight: number };

type ActivePreviewOwner = { id: string; kind: "transient" | "rich"; close: () => void };
let activePreviewOwner: ActivePreviewOwner | null = null;

function claimActivePreview(owner: ActivePreviewOwner): boolean {
  if (activePreviewOwner?.id === owner.id) {
    activePreviewOwner = owner;
    return true;
  }
  if (activePreviewOwner?.kind === "rich" && owner.kind === "transient") return false;
  activePreviewOwner?.close();
  activePreviewOwner = owner;
  return true;
}

function releaseActivePreview(id: string): void {
  if (activePreviewOwner?.id === id) activePreviewOwner = null;
}

function clearTimer(timer: MutableRefObject<ReturnType<typeof setTimeout> | null>): void {
  if (timer.current) clearTimeout(timer.current);
  timer.current = null;
}

function isFineHoverPointer(pointerType: string): boolean {
  return pointerType === "mouse" || pointerType === "pen";
}

// A preview opened by a touch or on a phone-width screen is a bottom sheet; otherwise it opens next
// to its link, whatever pointers the device also has.
function shouldUseBottomSheet(zoomLevel: number): boolean {
  return getVisualViewportRect().width / zoomLevel < NARROW_RICH_BREAKPOINT_PX;
}

function samePlacement(a: RichPlacement | null, b: RichPlacement | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

function placementCoversRect(
  placement: PreviewPlacement,
  layerSize: { width: number; height: number },
  target: PreviewRect,
): boolean {
  return (
    placement.left < target.right &&
    placement.left + layerSize.width > target.left &&
    placement.top < target.bottom &&
    placement.top + layerSize.height > target.top
  );
}

/** The index of the rect (a wrapped link's line) nearest to the point, or 0 when there are none. */
function nearestRectIndex(rects: readonly PreviewRect[], point: PreviewPoint): number {
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const [index, rect] of rects.entries()) {
    const dx = Math.max(rect.left - point.x, point.x - rect.right, 0);
    const dy = Math.max(rect.top - point.y, point.y - rect.bottom, 0);
    const distance = Math.hypot(dx, dy);
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  }
  return best;
}

function hitProxyStyle(rect: PreviewRect) {
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

function sameMicroPlacement(a: PreviewPlacement | null | undefined, b: PreviewPlacement | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.left === b.left && a.top === b.top && a.direction === b.direction;
}

function updateIfChanged<T>(setValue: (updater: (current: T) => T) => void, next: T, equal: (a: T, b: T) => boolean) {
  setValue((current) => (equal(current, next) ? current : next));
}

function interactiveRectsNearSource(
  source: HTMLAnchorElement,
  preview: HTMLButtonElement,
  ignoredPortal: HTMLElement | null,
  anchorRects: readonly PreviewRect[],
  nearbyGap: number,
) {
  // Both preview layers are fixed-position portals, so inspect the whole
  // document but treat only controls near the source/eye as hard exclusions.
  // Far-away app chrome may be temporarily occluded by a hover card; requiring
  // every viewport control to remain uncovered makes dense feeds impossible to
  // preview and previously caused explicit activation to look inert.
  const viewport = getVisualViewportRect();
  const rects = [];
  for (const element of document.body.querySelectorAll<HTMLElement>(FOCUSABLE_CONTROL_SELECTOR)) {
    if (element === source || element === preview || ignoredPortal?.contains(element)) continue;
    if (element.hidden || element.getAttribute("aria-hidden") === "true" || element.closest("[inert]")) {
      continue;
    }
    const style = getComputedStyle(element);
    const opacity = Number.parseFloat(style.opacity);
    const untabbable = element.tabIndex < 0;
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse" ||
      (untabbable && style.pointerEvents === "none") ||
      (untabbable && Number.isFinite(opacity) && opacity <= 0.01)
    ) {
      continue;
    }
    rects.push(
      ...collectNonEmptyClientRects(element).filter((rect) => {
        if (!previewRectVisibleInViewport(rect, viewport)) return false;
        return anchorRects.some((anchor) => {
          const horizontalGap = Math.max(anchor.left - rect.right, rect.left - anchor.right, 0);
          const verticalGap = Math.max(anchor.top - rect.bottom, rect.top - anchor.bottom, 0);
          return Math.hypot(horizontalGap, verticalGap) <= nearbyGap;
        });
      }),
    );
  }
  return rects;
}

function findNextFocusableAfter(element: HTMLElement): HTMLElement | null {
  const candidates = Array.from(document.querySelectorAll<HTMLElement>(FOCUSABLE_CONTROL_SELECTOR)).filter(
    (candidate) =>
      !candidate.hidden && candidate.getAttribute("aria-hidden") !== "true" && !candidate.closest("[inert]"),
  );
  const index = candidates.indexOf(element);
  return index >= 0 ? (candidates[index + 1] ?? null) : null;
}

function describeLoadError(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return "Quest preview could not be loaded.";
}

function previewFocusableControls(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_CONTROL_SELECTOR)).filter((control) => {
    if (control.hidden || control.getAttribute("aria-hidden") === "true" || control.closest("[inert]")) return false;
    if (control.tabIndex < 0) return false;
    const style = getComputedStyle(control);
    return style.display !== "none" && style.visibility !== "hidden" && style.visibility !== "collapse";
  });
}

export function QuestFeedInlineLink({
  questId,
  children,
  className,
  stopPropagation,
  onNavigate,
  onSessionNavigate,
  feedbackIndex,
  round,
  loadQuest = hydrateQuestDetail,
}: {
  questId: string;
  feedbackIndex?: number;
  /** One-based round of a reopened quest to open at. */
  round?: number;
  children?: ReactNode;
  className: string;
  stopPropagation: boolean;
  onNavigate?: () => void;
  /** Called after going to a session (the quest's thread, or a session from the preview), so a covering view can close. */
  onSessionNavigate?: () => void;
  loadQuest?: (questId: string) => Promise<QuestmasterTask | null>;
}) {
  const normalizedQuestId = questId.toLowerCase();
  const quest = useStore(
    (state) => state.questDetails?.get(normalizedQuestId) ?? findQuestById(state.quests ?? [], normalizedQuestId),
  );
  const canonicalTitle = useStore((state) => {
    const listQuest = findQuestById(state.quests ?? [], normalizedQuestId);
    const detailQuest = state.questDetails?.get(normalizedQuestId) ?? null;
    const titlePreviews = state.questTitlePreviews;
    return selectCanonicalQuestTitle({
      questId: normalizedQuestId,
      listQuest,
      detailQuest,
      titlePreview: titlePreviews?.get(normalizedQuestId),
      titlePreviewKnown: titlePreviews?.has(normalizedQuestId) ?? false,
    });
  });
  const threadLeaderSessionId = useStore((state) => selectQuestThreadLeaderId(state, normalizedQuestId));
  const zoomLevel = useStore((state) => state.zoomLevel ?? 1);
  const darkMode = useStore((state) => state.darkMode);
  const hash = useHashLocation();
  const ownerId = useId();
  const dialogId = `${ownerId.replace(/:/g, "")}-quest-preview`;
  const headingId = `${dialogId}-heading`;
  const normalizedFeedbackIndex =
    Number.isSafeInteger(feedbackIndex) && feedbackIndex! >= 0 ? feedbackIndex : undefined;
  const questHash = round
    ? withQuestRoundInHash(hash, questId, round)
    : normalizedFeedbackIndex === undefined
      ? withQuestIdInHash(hash, questId)
      : withQuestFeedbackInHash(hash, questId, normalizedFeedbackIndex);
  const parentQuestHash = withQuestIdInHash(hash, questId);
  const targetLabel = round
    ? `${questId} round ${round}`
    : normalizedFeedbackIndex === undefined
      ? questId
      : `${questId} feedback #${normalizedFeedbackIndex}`;
  const linkRef = useRef<HTMLAnchorElement>(null);
  const previewRef = useRef<HTMLButtonElement>(null);
  const microRef = useRef<HTMLDivElement>(null);
  const richRef = useRef<HTMLDivElement>(null);
  const phaseRef = useRef<PreviewPhase>("idle");
  const [phase, setPhaseState] = useState<PreviewPhase>("idle");
  const [microPlacement, setMicroPlacement] = useState<PreviewPlacement | null | undefined>(undefined);
  const [microHydrationFailed, setMicroHydrationFailed] = useState(false);
  const [validatedMicroQuest, setValidatedMicroQuest] = useState<QuestmasterTask | null>(null);
  // Same status label as the quest preview and quest view: the Journey phase while one is active.
  const microStatusLabel = useStore((state) =>
    validatedMicroQuest
      ? getQuestStatusPresentation(
          validatedMicroQuest,
          findQuestJourneyContext(
            validatedMicroQuest,
            state.sessionBoards,
            state.sessionCompletedBoards,
            state.sessionBoardRowStatuses,
          ),
        ).label
      : null,
  );
  const [richPlacement, setRichPlacement] = useState<RichPlacement | null>(null);
  const [richError, setRichError] = useState<string | null>(null);
  const [validatedRichQuest, setValidatedRichQuest] = useState<QuestmasterTask | null>(null);
  const [richOpenMode, setRichOpenModeState] = useState<RichOpenMode | null>(null);
  const richOpenModeRef = useRef<RichOpenMode | null>(null);
  const epochRef = useRef(0);
  const threadLookupRef = useRef(0);
  const hydrationEpochRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const hoverTargetsRef = useRef(new Set<ControlKey>());
  const focusTargetsRef = useRef(new Set<ControlKey>());
  const pointerFocusedRef = useRef(new Set<ControlKey>());
  const armTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const richArmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The last fine-pointer position on the link, and the line of a wrapped link the hover card sits under.
  const linkPointerRef = useRef<PreviewPoint | null>(null);
  const hoverAnchorIndexRef = useRef(0);
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusSuppressionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointerFocusSuppressedRef = useRef(false);
  const pendingPreviewPointerTypeRef = useRef<string | null>(null);
  const linkPointerTypeRef = useRef<string | null>(null);
  const hoverActivationPointerDownRef = useRef(false);
  const suppressedUntilExitRef = useRef(false);
  const openingPointerRef = useRef<PreviewPoint | null>(null);
  const lastActivationPointerTypeRef = useRef<string | null>(null);
  const nextFocusableRef = useRef<HTMLElement | null>(null);
  const focusedRichEpochRef = useRef<number | null>(null);
  const collectGeometryRef = useRef<() => void>(() => {});
  const pointerGeometryFrameRef = useRef<number | null>(null);
  const closeAllRef = useRef<(returnFocus?: boolean, dismissalModality?: string) => void>(() => {});
  const initialHashRef = useRef(hash);
  const hitProxySelector = `[data-quest-feed-preview-hit-proxy][data-preview-owner="${dialogId}"]`;

  const syncPreviewColor = useCallback(() => {
    const link = linkRef.current;
    const preview = previewRef.current;
    if (!link || !preview) return;
    const color = getComputedStyle(link).color.trim();
    if (color) preview.style.setProperty("--cc-feed-preview-link-color", color);
    else preview.style.removeProperty("--cc-feed-preview-link-color");
  }, []);

  const schedulePreviewColorSync = useCallback(() => {
    requestAnimationFrame(syncPreviewColor);
  }, [syncPreviewColor]);

  useLayoutEffect(() => {
    syncPreviewColor();
  }, [className, darkMode, syncPreviewColor]);

  const setPhase = useCallback((next: PreviewPhase) => {
    phaseRef.current = next;
    setPhaseState(next);
  }, []);

  const setRichOpenMode = useCallback((next: RichOpenMode | null) => {
    richOpenModeRef.current = next;
    setRichOpenModeState(next);
  }, []);

  const resetSuppressionAfterExit = useCallback(() => {
    if (phaseRef.current.startsWith("rich")) return;
    if (hoverTargetsRef.current.size === 0 && focusTargetsRef.current.size === 0) {
      suppressedUntilExitRef.current = false;
      pointerFocusSuppressedRef.current = false;
      clearTimer(focusSuppressionTimerRef);
    }
  }, []);

  const closeAll = useCallback(
    (returnFocus = false, dismissalModality?: string) => {
      const focusReturnModality = dismissalModality ?? lastActivationPointerTypeRef.current;
      epochRef.current += 1;
      hydrationEpochRef.current = null;
      clearTimer(armTimerRef);
      clearTimer(richArmTimerRef);
      clearTimer(leaveTimerRef);
      if (pointerGeometryFrameRef.current != null && pointerGeometryFrameRef.current >= 0) {
        cancelAnimationFrame(pointerGeometryFrameRef.current);
      }
      pointerGeometryFrameRef.current = null;
      setMicroPlacement(undefined);
      setMicroHydrationFailed(false);
      setValidatedMicroQuest(null);
      openingPointerRef.current = null;
      pendingPreviewPointerTypeRef.current = null;
      hoverActivationPointerDownRef.current = false;
      setRichPlacement(null);
      setRichError(null);
      setValidatedRichQuest(null);
      hoverTargetsRef.current.delete("link-proxy");
      setRichOpenMode(null);
      setPhase("idle");
      focusedRichEpochRef.current = null;
      hoverTargetsRef.current.delete("rich");
      releaseActivePreview(ownerId);
      if (!returnFocus && hoverTargetsRef.current.size === 0 && focusTargetsRef.current.size === 0) {
        suppressedUntilExitRef.current = false;
        pointerFocusSuppressedRef.current = false;
        clearTimer(focusSuppressionTimerRef);
      }
      if (returnFocus) {
        if (focusReturnModality === "keyboard") {
          suppressedUntilExitRef.current = false;
          pointerFocusSuppressedRef.current = false;
          clearTimer(focusSuppressionTimerRef);
        }
        const suppressRestoredFocus = focusReturnModality !== null && focusReturnModality !== "keyboard";
        if (suppressRestoredFocus) {
          pointerFocusSuppressedRef.current = true;
          if (focusReturnModality === "touch") suppressedUntilExitRef.current = true;
        }
        requestAnimationFrame(() => {
          if (!mountedRef.current) return;
          previewRef.current?.focus({ preventScroll: true });
          if (suppressRestoredFocus && focusReturnModality !== "touch") {
            clearTimer(focusSuppressionTimerRef);
            focusSuppressionTimerRef.current = setTimeout(() => {
              pointerFocusSuppressedRef.current = false;
            }, 0);
          }
        });
      }
    },
    [ownerId, setPhase, setRichOpenMode],
  );
  closeAllRef.current = closeAll;

  const claimThisPreview = useCallback(
    (kind: "transient" | "rich") => claimActivePreview({ id: ownerId, kind, close: () => closeAllRef.current(false) }),
    [ownerId],
  );

  const beginHydrationForEpoch = useCallback(
    (epoch: number) => {
      if (hydrationEpochRef.current === epoch) return;
      hydrationEpochRef.current = epoch;
      void loadQuest(questId)
        .then((hydrated) => {
          if (!mountedRef.current || epochRef.current !== epoch) return;
          if (phaseRef.current === "arming" || phaseRef.current === "micro") {
            setValidatedMicroQuest(hydrated);
          }
        })
        .catch(() => {
          if (!mountedRef.current || epochRef.current !== epoch) return;
          if (phaseRef.current === "arming" || phaseRef.current === "micro") {
            setMicroHydrationFailed(true);
          }
        });
    },
    [loadQuest, questId],
  );

  const startRichHydration = useCallback(
    (epoch: number) => {
      hydrationEpochRef.current = epoch;
      // Like the full quest view, show a current cached body at once and refresh it in place:
      // waiting for the round trip made the preview open about a second late on a phone.
      const cached = currentCachedQuestDetail(questId);
      if (cached) {
        setValidatedRichQuest(cached);
        setPhase("rich-ready");
      }
      void loadQuest(questId)
        .then((hydrated) => {
          if (!mountedRef.current || epochRef.current !== epoch || !phaseRef.current.startsWith("rich")) return;
          if (!hydrated) throw new Error(`Quest ${questId} is unavailable.`);
          setRichError(null);
          setValidatedRichQuest(hydrated);
          setPhase("rich-ready");
        })
        .catch((error) => {
          // A failed refresh keeps a cached body that is already showing.
          if (!mountedRef.current || epochRef.current !== epoch || phaseRef.current !== "rich-loading") return;
          setValidatedRichQuest(null);
          setRichError(describeLoadError(error));
          setPhase("rich-error");
        });
    },
    [loadQuest, questId, setPhase],
  );

  const beginMicroIntent = useCallback(
    (kind: "source-pointer" | "focus", pointer?: PreviewPoint) => {
      if (phaseRef.current.startsWith("rich") || suppressedUntilExitRef.current) return;
      clearTimer(leaveTimerRef);
      if (!claimThisPreview("transient")) return;
      let epoch = epochRef.current;
      if (phaseRef.current === "idle") {
        epoch = ++epochRef.current;
        hydrationEpochRef.current = null;
        setMicroHydrationFailed(false);
        setValidatedMicroQuest(null);
      }
      beginHydrationForEpoch(epoch);
      openingPointerRef.current = kind === "focus" ? null : (pointer ?? null);
      if (kind === "focus") {
        clearTimer(armTimerRef);
        setPhase("micro");
        return;
      }
      if (phaseRef.current === "micro" || phaseRef.current === "arming") return;
      setPhase("arming");
      clearTimer(armTimerRef);
      armTimerRef.current = setTimeout(() => {
        if (!mountedRef.current || epochRef.current !== epoch || suppressedUntilExitRef.current) return;
        if (hoverTargetsRef.current.size === 0) return;
        setPhase("micro");
      }, HOVER_ARM_MS);
    },
    [beginHydrationForEpoch, claimThisPreview, setPhase],
  );

  const beginHoverRichPreview = useCallback(
    (pointerType: string) => {
      if (suppressedUntilExitRef.current) return;
      if (phaseRef.current.startsWith("rich") && richOpenModeRef.current === "explicit") return;
      clearTimer(armTimerRef);
      clearTimer(leaveTimerRef);
      if (!claimThisPreview("transient")) return;
      if (phaseRef.current.startsWith("rich") && richOpenModeRef.current === "hover") return;
      setMicroPlacement(undefined);
      setMicroHydrationFailed(false);
      setValidatedMicroQuest(null);
      openingPointerRef.current = null;
      pendingPreviewPointerTypeRef.current = null;
      lastActivationPointerTypeRef.current = pointerType;
      setRichPlacement(null);
      setRichError(null);
      setValidatedRichQuest(null);
      setRichOpenMode("hover");
      nextFocusableRef.current = null;
      focusedRichEpochRef.current = null;
      const epoch = ++epochRef.current;
      hydrationEpochRef.current = null;
      setPhase("rich-loading");
      startRichHydration(epoch);
    },
    [claimThisPreview, setPhase, setRichOpenMode, startRichHydration],
  );

  // Hovering the link shows the full preview after the same dwell as the icon's title card, so a
  // pointer passing over text does not flash cards. It opens under the line of the link the pointer is on.
  const armHoverRichPreview = useCallback(
    (pointerType: string) => {
      clearTimer(richArmTimerRef);
      if (suppressedUntilExitRef.current || phaseRef.current.startsWith("rich")) return;
      richArmTimerRef.current = setTimeout(() => {
        richArmTimerRef.current = null;
        const link = linkRef.current;
        if (!mountedRef.current || !link || !hoverTargetsRef.current.has("link")) return;
        const pointer = linkPointerRef.current;
        hoverAnchorIndexRef.current = pointer ? nearestRectIndex(collectNonEmptyClientRects(link), pointer) : 0;
        beginHoverRichPreview(pointerType);
      }, HOVER_ARM_MS);
    },
    [beginHoverRichPreview],
  );

  const closeHoverRichAndRestoreLinkFocus = useCallback(() => {
    const restoreLinkFocus =
      !suppressedUntilExitRef.current &&
      focusTargetsRef.current.has("link") &&
      document.activeElement === linkRef.current;
    closeAllRef.current(false);
    if (restoreLinkFocus) beginMicroIntent("focus");
  }, [beginMicroIntent]);

  const scheduleTransientClose = useCallback(() => {
    clearTimer(leaveTimerRef);
    leaveTimerRef.current = setTimeout(() => {
      if (phaseRef.current.startsWith("rich") && richOpenModeRef.current === "hover") {
        if (hoverTargetsRef.current.size > 0) return;
        closeHoverRichAndRestoreLinkFocus();
        resetSuppressionAfterExit();
        return;
      }
      if (hoverTargetsRef.current.size > 0 || focusTargetsRef.current.size > 0) return;
      if (phaseRef.current === "arming" || phaseRef.current === "micro") {
        closeAllRef.current(false);
      }
      resetSuppressionAfterExit();
    }, MICRO_LEAVE_GRACE_MS);
  }, [closeHoverRichAndRestoreLinkFocus, resetSuppressionAfterExit]);

  const dismissTransientWithEscape = useCallback(() => {
    const transientRich = phaseRef.current.startsWith("rich") && richOpenModeRef.current === "hover";
    if (phaseRef.current !== "arming" && phaseRef.current !== "micro" && !transientRich) return false;
    suppressedUntilExitRef.current = true;
    closeAllRef.current(false);
    return true;
  }, []);

  const schedulePointerGeometry = useCallback(() => {
    if (pointerGeometryFrameRef.current != null) return;
    // The -1 sentinel also behaves correctly in tests whose RAF callback runs
    // synchronously before requestAnimationFrame returns its numeric handle.
    pointerGeometryFrameRef.current = -1;
    const frame = requestAnimationFrame(() => {
      pointerGeometryFrameRef.current = null;
      collectGeometryRef.current();
    });
    if (pointerGeometryFrameRef.current === -1) pointerGeometryFrameRef.current = frame;
  }, []);

  const handlePointerMove = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      if (!isFineHoverPointer(event.pointerType)) return;
      if (event.currentTarget === linkRef.current) linkPointerRef.current = { x: event.clientX, y: event.clientY };
      if (phaseRef.current !== "arming" && phaseRef.current !== "micro") return;
      openingPointerRef.current = { x: event.clientX, y: event.clientY };
      if (phaseRef.current === "micro") schedulePointerGeometry();
    },
    [schedulePointerGeometry],
  );

  const handlePointerEnter = useCallback(
    (control: ControlKey, event: PointerEvent<HTMLElement>) => {
      hoverTargetsRef.current.add(control);
      clearTimer(leaveTimerRef);
      if (!isFineHoverPointer(event.pointerType)) return;
      // The link shows the full preview; the icon, which jumps to the thread, only the title card,
      // which takes no clicks.
      if (control === "link") {
        linkPointerRef.current = { x: event.clientX, y: event.clientY };
        armHoverRichPreview(event.pointerType);
        return;
      }
      if (control !== "preview") return;
      clearTimer(richArmTimerRef);
      if (phaseRef.current.startsWith("rich") && richOpenModeRef.current === "hover") {
        closeAllRef.current(false);
      }
      beginMicroIntent("source-pointer", {
        x: event.clientX,
        y: event.clientY,
      });
    },
    [armHoverRichPreview, beginMicroIntent],
  );

  const handlePointerLeave = useCallback(
    (control: ControlKey, event: PointerEvent<HTMLElement>) => {
      hoverTargetsRef.current.delete(control);
      if (control === "link") clearTimer(richArmTimerRef);
      const relatedControl =
        event.relatedTarget instanceof Element
          ? event.relatedTarget.closest<HTMLElement>(FOCUSABLE_CONTROL_SELECTOR)
          : null;
      const enteredOwnRichPreview =
        event.relatedTarget instanceof Node && richRef.current?.contains(event.relatedTarget);
      const enteredOwnActivationProxy =
        event.relatedTarget instanceof Element && event.relatedTarget.closest(hitProxySelector) != null;
      const enteredOtherInteractive =
        !enteredOwnRichPreview &&
        !enteredOwnActivationProxy &&
        relatedControl != null &&
        relatedControl !== linkRef.current &&
        relatedControl !== previewRef.current;
      const transientPhase =
        phaseRef.current === "arming" ||
        phaseRef.current === "micro" ||
        (phaseRef.current.startsWith("rich") && richOpenModeRef.current === "hover");
      if (enteredOtherInteractive && transientPhase) {
        if (phaseRef.current.startsWith("rich") && richOpenModeRef.current === "hover") {
          closeHoverRichAndRestoreLinkFocus();
        } else {
          closeAllRef.current(false);
        }
        return;
      }
      if (control === "preview" && phaseRef.current === "arming") {
        closeAllRef.current(false);
      }
      if (
        hoverTargetsRef.current.size === 0 &&
        (richOpenModeRef.current === "hover" || focusTargetsRef.current.size === 0)
      ) {
        scheduleTransientClose();
      }
    },
    [closeHoverRichAndRestoreLinkFocus, hitProxySelector, scheduleTransientClose],
  );

  const handleFocus = useCallback(
    (control: ControlKey) => {
      clearTimer(leaveTimerRef);
      // Focus a click gave (a link keeps it while the quest view it opened is up) owns no preview, or
      // leaving the link would never close the card. The browser hands that focus back when the window
      // regains focus, so it stays click focus until the control really loses focus.
      if (pointerFocusSuppressedRef.current || pointerFocusedRef.current.has(control)) {
        pointerFocusedRef.current.add(control);
        focusTargetsRef.current.delete(control);
        return;
      }
      focusTargetsRef.current.add(control);
      if (control === "preview") {
        if (phaseRef.current === "arming" || phaseRef.current === "micro") closeAllRef.current(false);
        return;
      }
      if (control === "rich") return;
      if (phaseRef.current.startsWith("rich") && richOpenModeRef.current === "hover") {
        closeAllRef.current(false);
      }
      beginMicroIntent("focus");
    },
    [beginMicroIntent],
  );

  const handleBlur = useCallback(
    (control: ControlKey, event: FocusEvent<HTMLElement>) => {
      focusTargetsRef.current.delete(control);
      // When the window loses focus the control stays the active element.
      if (document.activeElement !== event.currentTarget) pointerFocusedRef.current.delete(control);
      const next = event.relatedTarget;
      if (next === linkRef.current) focusTargetsRef.current.add("link");
      if (next === previewRef.current) focusTargetsRef.current.add("preview");
      setTimeout(() => {
        if (!mountedRef.current) return;
        if (document.activeElement !== linkRef.current && document.activeElement !== previewRef.current) {
          focusTargetsRef.current.clear();
        }
        if (hoverTargetsRef.current.size === 0 && focusTargetsRef.current.size === 0) scheduleTransientClose();
      }, 0);
    },
    [scheduleTransientClose],
  );

  const handlePointerDown = useCallback((control: ControlKey, event: PointerEvent<HTMLElement>) => {
    const pointerType = event.pointerType || "mouse";
    lastActivationPointerTypeRef.current = pointerType;
    clearTimer(richArmTimerRef);
    if (control === "preview") pendingPreviewPointerTypeRef.current = pointerType;
    if (control === "link-proxy") hoverActivationPointerDownRef.current = true;
    pointerFocusSuppressedRef.current = true;
    clearTimer(focusSuppressionTimerRef);
    if (pointerType === "touch") {
      suppressedUntilExitRef.current = true;
    } else {
      focusSuppressionTimerRef.current = setTimeout(() => {
        pointerFocusSuppressedRef.current = false;
      }, 0);
    }
    const shouldCloseTransient =
      phaseRef.current === "arming" ||
      phaseRef.current === "micro" ||
      (control === "link" && phaseRef.current.startsWith("rich") && richOpenModeRef.current === "hover");
    if (shouldCloseTransient) {
      closeAllRef.current(false);
    }
  }, []);

  const openExplicitRichPreview = useCallback(
    (activationPointerType: string) => {
      claimThisPreview("rich");
      pendingPreviewPointerTypeRef.current = null;
      hoverActivationPointerDownRef.current = false;
      lastActivationPointerTypeRef.current = activationPointerType;
      clearTimer(armTimerRef);
      clearTimer(leaveTimerRef);
      setMicroPlacement(undefined);
      setMicroHydrationFailed(false);
      setValidatedMicroQuest(null);
      hoverTargetsRef.current.delete("link-proxy");
      openingPointerRef.current = null;
      nextFocusableRef.current = previewRef.current ? findNextFocusableAfter(previewRef.current) : null;
      if (phaseRef.current.startsWith("rich")) {
        if (richOpenModeRef.current === "hover") {
          setRichOpenMode("explicit");
          focusedRichEpochRef.current = null;
        }
        return;
      }
      setRichPlacement(null);
      setRichError(null);
      setValidatedRichQuest(null);
      const epoch = ++epochRef.current;
      hydrationEpochRef.current = null;
      focusedRichEpochRef.current = null;
      setRichOpenMode("explicit");
      setPhase("rich-loading");
      startRichHydration(epoch);
    },
    [claimThisPreview, setPhase, setRichOpenMode, startRichHydration],
  );

  // The icon after the link goes to the quest's thread in its leader, like the preview's Open Thread;
  // hovering it shows only the title card. When the browser holds nothing about the quest it looks the
  // quest up first. Inside that thread already it does nothing (it is shown dimmed); only a quest known
  // to have no thread opens the preview instead, whose Open quest goes on to the quest.
  const activateTrigger = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      if (stopPropagation) event.stopPropagation();
      const activationPointerType = pendingPreviewPointerTypeRef.current ?? (event.detail === 0 ? "keyboard" : "mouse");
      const goToThread = (fetched: QuestmasterTask | null = null) => {
        const state = useStore.getState();
        const leaderSessionId = selectQuestThreadLeaderId(state, normalizedQuestId, fetched);
        if (!leaderSessionId) {
          openExplicitRichPreview(activationPointerType);
          return;
        }
        if (isSessionThreadRoute(window.location.hash, leaderSessionId, normalizedQuestId)) return;
        const leaderSessionNum = state.sdkSessions.find((session) => session.sessionId === leaderSessionId)?.sessionNum;
        closeAllRef.current(false);
        navigateToSessionThread(leaderSessionId, normalizedQuestId, false, leaderSessionNum ?? leaderSessionId);
        onNavigate?.();
        onSessionNavigate?.();
      };
      const state = useStore.getState();
      const leaderSessionId = selectQuestThreadLeaderId(state, normalizedQuestId);
      // The open-in-side click shows what a plain click shows, the quest's conversation, in its
      // leader's side column; with another leader on screen, the quest's details in that one's.
      // In a side pane the roles swap: a plain click opens it there, the other click in the main view.
      if (wantsSideClick(event)) {
        closeAllRef.current(false);
        if (leaderSessionId && openConversationInSide(leaderSessionId, normalizedQuestId)) return;
        if (openQuestInSide(normalizedQuestId)) return;
      }
      if (leaderSessionId || questRecordLoaded(state, normalizedQuestId)) {
        goToThread();
        return;
      }
      // Going to another page meanwhile, or clicking again, drops this lookup's jump.
      const request = ++threadLookupRef.current;
      const requestedHash = window.location.hash;
      void Promise.resolve()
        .then(() => loadQuest(questId))
        .catch(() => null)
        .then((fetched) => {
          if (!mountedRef.current || threadLookupRef.current !== request) return;
          if (window.location.hash === requestedHash) goToThread(fetched);
        });
    },
    [loadQuest, normalizedQuestId, onNavigate, onSessionNavigate, openExplicitRichPreview, questId, stopPropagation],
  );

  const openQuestView = useCallback(() => {
    if (normalizedFeedbackIndex === undefined && !round) {
      openQuestOverlayRouteAware(questId);
    } else {
      if (round) useStore.getState().openQuestOverlay(questId, undefined, undefined, round);
      else useStore.getState().openQuestOverlay(questId, undefined, normalizedFeedbackIndex);
      navigateTo(questHash);
    }
    onNavigate?.();
  }, [normalizedFeedbackIndex, onNavigate, questHash, questId, round]);

  const handleLinkClick = useCallback(
    (event: MouseEvent<HTMLAnchorElement>) => {
      if (stopPropagation) event.stopPropagation();
      const pointerType =
        (event.nativeEvent as Partial<globalThis.PointerEvent>).pointerType || linkPointerTypeRef.current;
      linkPointerTypeRef.current = null;
      // The open-in-side click shows what a plain click shows, the quest's details, in the side column.
      if (event.button === 0) {
        closeAllRef.current(false);
        // In a side pane a plain click replaces the pane: with the quest's conversation when it is
        // the pane's leader's, else with its details.
        const inSide = () => {
          const leader = isPaneClick() ? selectQuestThreadLeaderId(useStore.getState(), normalizedQuestId) : null;
          return (!!leader && openConversationInSide(leader, normalizedQuestId)) || openQuestInSide(normalizedQuestId);
        };
        if (handleOpenInSideClick(event, inSide, openQuestView)) return;
      }
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      // A touch tap previews the quest, keeping the conversation in view; the preview's Open quest is
      // one more tap. A mouse or keyboard click opens the full view; hovering the link previews.
      if (pointerType === "touch" && event.detail !== 0) {
        openExplicitRichPreview("touch");
        return;
      }
      openQuestView();
    },
    [normalizedQuestId, openExplicitRichPreview, openQuestView, stopPropagation],
  );

  // Right-click (or long-press on touch): the quest actions search results offer, in place of the
  // browser's link menu. Any preview closes first, so the menu is the only thing open.
  const [menu, setMenu] = useState<{ items: ContextMenuItem[]; x: number; y: number } | null>(null);
  const linkLongPress = useLongPress((x, y) => {
    closeAllRef.current(false);
    const state = useStore.getState();
    setMenu({
      x,
      y,
      items: questMenuItems({
        questId: normalizedQuestId,
        open: openQuestView,
        leaderSessionId: selectQuestThreadLeaderId(state, normalizedQuestId),
        workerSessionId: quest ? getQuestOwnerSessionId(quest) : null,
        selectedText: selectedTextWithin(linkRef.current),
        onLeave: () => {
          onNavigate?.();
          onSessionNavigate?.();
        },
      }),
    });
  });

  const retryRichPreview = useCallback(() => {
    if (!phaseRef.current.startsWith("rich")) return;
    const epoch = ++epochRef.current;
    hydrationEpochRef.current = null;
    setRichError(null);
    setValidatedRichQuest(null);
    setPhase("rich-loading");
    startRichHydration(epoch);
  }, [setPhase, startRichHydration]);

  const collectGeometry = useCallback(() => {
    const source = linkRef.current;
    const preview = previewRef.current;
    if (!source || !preview || !source.isConnected || !preview.isConnected) {
      closeAllRef.current(false);
      return;
    }
    const sourceRects = collectNonEmptyClientRects(source);
    const previewRects = collectNonEmptyClientRects(preview);
    // When the icon has no box (hidden by the surrounding styles), the preview anchors to the
    // link's last line instead.
    const triggerRect = previewRects[0] ?? sourceRects[sourceRects.length - 1];
    const viewport = getVisualViewportRect();
    if (
      !triggerRect ||
      sourceRects.length === 0 ||
      !sourceRects.some((rect) => previewRectVisibleInViewport(rect, viewport))
    ) {
      closeAllRef.current(false);
      return;
    }

    if (phaseRef.current.startsWith("rich") && richOpenModeRef.current === "hover" && richRef.current) {
      const hoverWidth = Math.min(RICH_LOGICAL_WIDTH_PX, Math.max(1, (viewport.width - 16) / zoomLevel));
      const hoverMaxHeight = Math.min(RICH_MAX_LOGICAL_HEIGHT_PX, Math.max(1, (viewport.height - 16) / zoomLevel));
      richRef.current.style.width = `${hoverWidth}px`;
      richRef.current.style.maxHeight = `${hoverMaxHeight}px`;
      const richRect = richRef.current.getBoundingClientRect();
      if (richRect.width <= 0 || richRect.height <= 0) return;
      const anchorRect = sourceRects[Math.min(hoverAnchorIndexRef.current, sourceRects.length - 1)]!;
      const placement = chooseLegacyQuestHoverPlacement({
        anchorRect,
        layerSize: { width: richRect.width, height: richRect.height },
        viewport,
      });
      const linkBridgeRect =
        placementCoversRect(placement, richRect, anchorRect) || hoverActivationPointerDownRef.current
          ? anchorRect
          : undefined;
      const iconRect = previewRects[0];
      const iconBridgeRect = iconRect && placementCoversRect(placement, richRect, iconRect) ? iconRect : undefined;
      if (!linkBridgeRect) hoverTargetsRef.current.delete("link-proxy");
      updateIfChanged(
        setRichPlacement,
        {
          kind: "popover",
          ...placement,
          width: hoverWidth,
          maxHeight: hoverMaxHeight,
          linkBridgeRect,
          iconBridgeRect,
        },
        samePlacement,
      );
      return;
    }

    hoverTargetsRef.current.delete("link-proxy");
    const ignoredPortal = phaseRef.current === "micro" ? microRef.current : richRef.current;
    const nearbyInteractiveRects = interactiveRectsNearSource(
      source,
      preview,
      ignoredPortal,
      [...sourceRects, triggerRect],
      NEARBY_CONTROL_GAP_PX * zoomLevel,
    );

    if (phaseRef.current === "micro" && canonicalTitle && microRef.current) {
      const titleWidth = Math.min(TITLE_LOGICAL_WIDTH_PX, Math.max(1, (viewport.width - 16) / zoomLevel));
      microRef.current.style.width = `${titleWidth}px`;
      const layerRect = microRef.current.getBoundingClientRect();
      const placement = chooseQuestTitlePlacement({
        sourceRects,
        triggerRect,
        layerSize: { width: layerRect.width, height: layerRect.height },
        interactiveRects: nearbyInteractiveRects,
        viewport,
        pointer: openingPointerRef.current,
      });
      updateIfChanged(setMicroPlacement, placement, sameMicroPlacement);
    }

    if (phaseRef.current.startsWith("rich") && richRef.current) {
      const richRect = richRef.current.getBoundingClientRect();
      const maxLogicalHeight = Math.max(
        1,
        Math.min(RICH_MAX_LOGICAL_HEIGHT_PX, Math.max(1, viewport.height - 24) / zoomLevel),
      );
      const placeBottomSheet = () => {
        const width = Math.min(RICH_LOGICAL_WIDTH_PX, Math.max(1, viewport.width - 24) / zoomLevel);
        const actualWidth = width * zoomLevel;
        const left = viewport.left + (viewport.width - actualWidth) / 2;
        const top = Math.max(
          viewport.top + 12,
          viewport.bottom - Math.min(richRect.height, maxLogicalHeight * zoomLevel) - 12,
        );
        const placement: RichPlacement = { kind: "bottom-sheet", left, top, width, maxHeight: maxLogicalHeight };
        updateIfChanged(setRichPlacement, placement, samePlacement);
      };
      const explicitRich = richOpenModeRef.current === "explicit";
      if (explicitRich && (lastActivationPointerTypeRef.current === "touch" || shouldUseBottomSheet(zoomLevel))) {
        placeBottomSheet();
        return;
      }

      // Beside the icon, clear of nearby controls when there is room; otherwise like a hover card
      // under the icon, covering whatever it must rather than moving away from the link.
      const popover =
        chooseQuestRichPopoverPlacement({
          sourceRects,
          triggerRect,
          layerSize: { width: richRect.width, height: richRect.height },
          interactiveRects: nearbyInteractiveRects,
          viewport,
        }) ??
        chooseLegacyQuestHoverPlacement({
          anchorRect: triggerRect,
          layerSize: { width: richRect.width, height: richRect.height },
          viewport,
        });
      updateIfChanged(
        setRichPlacement,
        { kind: "popover", ...popover, width: RICH_LOGICAL_WIDTH_PX, maxHeight: maxLogicalHeight },
        samePlacement,
      );
    }
  }, [canonicalTitle, zoomLevel]);

  collectGeometryRef.current = collectGeometry;

  useLayoutEffect(() => {
    if (phase === "micro" || phase.startsWith("rich")) collectGeometry();
  }, [canonicalTitle, collectGeometry, phase, richOpenMode, zoomLevel]);

  useEffect(() => {
    if (phase === "idle") return;
    let frame: number | null = null;
    const schedule = () => {
      if (frame != null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        collectGeometry();
      });
    };
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    window.visualViewport?.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("scroll", schedule);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
    for (const element of [
      linkRef.current,
      previewRef.current,
      microRef.current,
      richRef.current,
      linkRef.current?.closest<HTMLElement>("[data-message-id],.markdown-body"),
    ]) {
      if (element) observer?.observe(element);
    }
    return () => {
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      window.visualViewport?.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("scroll", schedule);
      observer?.disconnect();
      if (frame != null) cancelAnimationFrame(frame);
    };
  }, [collectGeometry, phase]);

  useLayoutEffect(() => {
    if (
      richOpenMode !== "explicit" ||
      !phase.startsWith("rich") ||
      !richPlacement ||
      focusedRichEpochRef.current === epochRef.current
    ) {
      return;
    }
    focusedRichEpochRef.current = epochRef.current;
    richRef.current?.focus({ preventScroll: true });
  }, [phase, richOpenMode, richPlacement]);

  useOutsidePress(
    [richRef, previewRef, hitProxySelector],
    () => closeAllRef.current(false),
    phase.startsWith("rich") && !!richPlacement && richPlacement.kind !== "bottom-sheet",
  );

  useLayoutEffect(() => {
    if (!phase.startsWith("rich") || richPlacement?.kind !== "bottom-sheet") return;
    const root = document.getElementById("root");
    const previousInert = root?.inert ?? false;
    const previousOverflow = document.body.style.overflow;
    if (root) root.inert = true;
    document.body.style.overflow = "hidden";
    return () => {
      if (root) root.inert = previousInert;
      document.body.style.overflow = previousOverflow;
    };
  }, [phase, richPlacement]);

  useEffect(() => {
    if (phase !== "arming" && phase !== "micro" && !(phase.startsWith("rich") && richOpenMode === "hover")) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (dismissTransientWithEscape()) event.preventDefault();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [dismissTransientWithEscape, phase, richOpenMode]);

  useEffect(() => {
    if (initialHashRef.current === hash) return;
    initialHashRef.current = hash;
    if (phaseRef.current !== "idle") closeAllRef.current(false);
  }, [hash]);

  // Back from a hidden kept conversation, a preview open when it was hidden goes: it missed the
  // pointer leaving, the Escape key and the page change meanwhile. What it knew of the pointer and
  // focus is stale too, and a pointer it still thought on the link would keep the next card open.
  useResetOnConversationReturn(() => {
    hoverTargetsRef.current.clear();
    focusTargetsRef.current.clear();
    pointerFocusedRef.current.clear();
    if (phaseRef.current !== "idle") closeAllRef.current(false);
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimer(armTimerRef);
      clearTimer(richArmTimerRef);
      clearTimer(leaveTimerRef);
      clearTimer(focusSuppressionTimerRef);
      if (pointerGeometryFrameRef.current != null && pointerGeometryFrameRef.current >= 0) {
        cancelAnimationFrame(pointerGeometryFrameRef.current);
      }
      pointerGeometryFrameRef.current = null;
      epochRef.current += 1;
      releaseActivePreview(ownerId);
    };
  }, [ownerId]);

  const microVisible = phase === "micro" && canonicalTitle && !microHydrationFailed;
  const microStatusTheme = validatedMicroQuest ? getQuestRecordStatusTheme(validatedMicroQuest) : null;
  const richOpen = phase.startsWith("rich");
  usePreviewSheetHistoryEntry(richOpen && richPlacement?.kind === "bottom-sheet", richRef, () =>
    closeAllRef.current(false),
  );
  // What the icon does (see activateTrigger): a quest the browser does not know yet is looked up first
  // and is labelled by its likely thread.
  const inThread =
    threadLeaderSessionId !== null && isSessionThreadRoute(hash, threadLeaderSessionId, normalizedQuestId);
  const previews = threadLeaderSessionId === null && quest !== null;
  const titleSuffix = canonicalTitle ? `: ${canonicalTitle}` : "";
  const need = useThreadNeed(inThread ? null : threadLeaderSessionId, normalizedQuestId);
  const triggerAccessibleLabel = inThread
    ? `Already in the ${questId} thread${titleSuffix}`
    : previews
      ? `Preview ${targetLabel}${titleSuffix}`
      : `Open the ${questId} thread${titleSuffix}`;
  return (
    <>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
      <span className="cc-feed-quest-link-pair" data-testid="quest-feed-link-pair">
        <a
          ref={linkRef}
          href={questHash}
          onClick={handleLinkClick}
          onPointerEnter={(event) => {
            syncPreviewColor();
            handlePointerEnter("link", event);
          }}
          onPointerLeave={(event) => {
            handlePointerLeave("link", event);
            schedulePreviewColorSync();
          }}
          onPointerMove={handlePointerMove}
          onPointerDown={(event) => {
            linkPointerTypeRef.current = event.pointerType || "mouse";
            handlePointerDown("link", event);
          }}
          onFocus={() => {
            syncPreviewColor();
            handleFocus("link");
          }}
          onBlur={(event) => {
            handleBlur("link", event);
            schedulePreviewColorSync();
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && dismissTransientWithEscape()) event.preventDefault();
          }}
          onTouchStart={linkLongPress.handlers.onTouchStart}
          onTouchMove={linkLongPress.handlers.onTouchMove}
          onTouchEnd={linkLongPress.handlers.onTouchEnd}
          onTouchCancel={linkLongPress.handlers.onTouchCancel}
          onContextMenu={linkLongPress.handlers.onContextMenu}
          // iOS would show its own link menu over Takode's on a long press.
          className={`${className} [-webkit-touch-callout:none]`}
        >
          {children ?? questId}
        </a>
        <button
          ref={previewRef}
          type="button"
          className="cc-feed-quest-preview-trigger"
          aria-label={need ? `${triggerAccessibleLabel} (${THREAD_NEED_LABELS[need]})` : triggerAccessibleLabel}
          data-need={need ?? undefined}
          aria-haspopup={previews ? "dialog" : undefined}
          aria-disabled={inThread || undefined}
          aria-expanded={richOpen && richOpenMode === "explicit"}
          aria-controls={dialogId}
          data-rich-open-mode={richOpenMode ?? undefined}
          data-testid="quest-feed-preview-button"
          data-quest-id={normalizedQuestId}
          // Its title card is its tooltip.
          data-tooltip="off"
          onPointerEnter={(event) => {
            syncPreviewColor();
            handlePointerEnter("preview", event);
          }}
          onPointerLeave={(event) => handlePointerLeave("preview", event)}
          onPointerMove={handlePointerMove}
          onPointerDown={(event) => {
            syncPreviewColor();
            handlePointerDown("preview", event);
          }}
          onPointerCancel={() => {
            pendingPreviewPointerTypeRef.current = null;
          }}
          onFocus={() => {
            syncPreviewColor();
            handleFocus("preview");
          }}
          onBlur={(event) => handleBlur("preview", event)}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") pendingPreviewPointerTypeRef.current = null;
            if (event.key === "Escape" && dismissTransientWithEscape()) event.preventDefault();
          }}
          onClick={activateTrigger}
        >
          {need ? <AttentionKindIcon kind={NEED_KIND[need]} className="" /> : <QuestThreadIcon />}
        </button>
      </span>
      {richOpenMode === "hover" &&
        richPlacement?.kind === "popover" &&
        (richPlacement.linkBridgeRect || richPlacement.iconBridgeRect) &&
        createHoverPreviewPortal(
          // The real link and icon stay the only accessible controls. These pointer-only body portals
          // bridge the app root's transform stacking context where the hover card covers them, so they
          // keep their own hover and click.
          <>
            {richPlacement.linkBridgeRect && (
              // biome-ignore lint/a11y/noStaticElementInteractions: pointer-only bridge for the accessible link
              <span
                aria-hidden="true"
                data-testid="quest-feed-link-hit-proxy"
                data-quest-feed-preview-hit-proxy="true"
                data-preview-owner={dialogId}
                className="fixed z-[83] cursor-pointer"
                style={hitProxyStyle(richPlacement.linkBridgeRect)}
                onPointerEnter={(event) => handlePointerEnter("link-proxy", event)}
                onPointerLeave={(event) => handlePointerLeave("link-proxy", event)}
                onPointerDown={(event) => {
                  event.preventDefault();
                  handlePointerDown("link-proxy", event);
                }}
                onPointerCancel={() => {
                  hoverActivationPointerDownRef.current = false;
                  schedulePointerGeometry();
                }}
                onClick={(event) => {
                  if (stopPropagation) event.stopPropagation();
                  closeAllRef.current(false);
                  openQuestView();
                }}
              />
            )}
            {richPlacement.iconBridgeRect && (
              // biome-ignore lint/a11y/noStaticElementInteractions: pointer-only bridge for the accessible icon
              <span
                aria-hidden="true"
                data-testid="quest-feed-preview-hit-proxy"
                data-quest-feed-preview-hit-proxy="true"
                data-preview-owner={dialogId}
                className="fixed z-[83] cursor-pointer"
                style={hitProxyStyle(richPlacement.iconBridgeRect)}
                onPointerEnter={(event) => handlePointerEnter("preview", event)}
                onClick={activateTrigger}
              />
            )}
          </>,
          document.body,
        )}
      {microVisible &&
        createHoverPreviewPortal(
          <div
            ref={microRef}
            aria-hidden="true"
            data-testid="quest-feed-title-preview"
            data-placement={microPlacement?.direction ?? (microPlacement === null ? "no-fit" : "measuring")}
            className="pointer-events-none fixed z-[70] max-h-[72px] overflow-hidden rounded-lg border border-cc-border bg-cc-card px-2.5 py-2 text-left shadow-lg"
            style={{
              left: microPlacement?.left ?? -10000,
              top: microPlacement?.top ?? -10000,
              visibility: microPlacement ? "visible" : "hidden",
              width: Math.min(TITLE_LOGICAL_WIDTH_PX, Math.max(1, (getVisualViewportRect().width - 16) / zoomLevel)),
              transform: `scale(${zoomLevel})`,
              transformOrigin: "top left",
            }}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <div
                data-testid="quest-feed-title-preview-target"
                className="min-w-0 truncate text-[10px] font-medium uppercase tracking-wide text-cc-muted/70"
              >
                {targetLabel}
              </div>
              {need && (
                <span
                  data-testid="quest-feed-title-preview-need"
                  className={`shrink-0 text-[10px] font-medium ${attentionTone(NEED_KIND[need]).text}`}
                >
                  {THREAD_NEED_LABELS[need]}
                </span>
              )}
              {microStatusTheme && (
                <span
                  data-testid="quest-feed-title-preview-status"
                  className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[9px] font-medium leading-none ${microStatusTheme.bg} ${microStatusTheme.text} ${microStatusTheme.border}`}
                >
                  {microStatusLabel ?? microStatusTheme.label}
                </span>
              )}
            </div>
            <div className="mt-0.5 line-clamp-2 text-[13px] font-semibold leading-snug text-cc-fg">
              {canonicalTitle}
            </div>
          </div>,
          document.body,
        )}
      {richOpen &&
        createHoverPreviewPortal(
          <QuestFeedRichPreview
            ref={richRef}
            id={dialogId}
            headingId={headingId}
            phase={phase}
            quest={phase === "rich-ready" ? (validatedRichQuest ?? quest) : null}
            questId={questId}
            displayTitle={canonicalTitle}
            targetLabel={targetLabel}
            feedbackIndex={normalizedFeedbackIndex}
            round={round}
            questHash={questHash}
            parentQuestHash={parentQuestHash}
            placement={richPlacement}
            openMode={richOpenMode ?? "explicit"}
            zoomLevel={zoomLevel}
            error={richError}
            onRetry={retryRichPreview}
            onClose={(returnFocus, dismissalPointerType) => closeAllRef.current(returnFocus, dismissalPointerType)}
            onNavigate={() => {
              closeAllRef.current(false);
              onNavigate?.();
            }}
            onSessionNavigate={() => {
              closeAllRef.current(false);
              onNavigate?.();
              onSessionNavigate?.();
            }}
            nextFocusable={nextFocusableRef.current}
            onPointerEnter={(event) => handlePointerEnter("rich", event)}
            onPointerLeave={(event) => handlePointerLeave("rich", event)}
          />,
          document.body,
        )}
    </>
  );
}

/** The circled arrow after a feed quest link, which goes to the quest's thread. */
export function QuestThreadIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="7" />
      <path d="M4.5 8h6.5" />
      <path d="M8 5l3 3-3 3" />
    </svg>
  );
}

const QuestFeedRichPreview = forwardRef<
  HTMLDivElement,
  {
    id: string;
    headingId: string;
    phase: PreviewPhase;
    quest: QuestmasterTask | null;
    questId: string;
    displayTitle: string | null;
    targetLabel: string;
    feedbackIndex?: number;
    round?: number;
    questHash: string;
    parentQuestHash: string;
    placement: RichPlacement | null;
    openMode: RichOpenMode;
    zoomLevel: number;
    error: string | null;
    onRetry: () => void;
    onClose: (returnFocus: boolean, dismissalModality?: string) => void;
    onNavigate: () => void;
    onSessionNavigate: () => void;
    nextFocusable: HTMLElement | null;
    onPointerEnter: (event: PointerEvent<HTMLDivElement>) => void;
    onPointerLeave: (event: PointerEvent<HTMLDivElement>) => void;
  }
>(function QuestFeedRichPreview(
  {
    id,
    headingId,
    phase,
    quest,
    questId,
    displayTitle,
    targetLabel,
    feedbackIndex,
    round,
    questHash,
    parentQuestHash,
    placement,
    openMode,
    zoomLevel,
    error,
    onRetry,
    onClose,
    onNavigate,
    onSessionNavigate,
    nextFocusable,
    onPointerEnter,
    onPointerLeave,
  },
  ref,
) {
  const isModal = placement?.kind === "bottom-sheet";
  const feedback = feedbackIndex === undefined ? undefined : quest?.feedback?.[feedbackIndex];
  const feedbackUnavailable = feedbackIndex !== undefined && (!feedback || isDeletedQuestFeedbackEntry(feedback));
  const title = displayTitle?.trim() || quest?.title?.trim() || `${questId} preview`;
  const primaryActionLabel = round
    ? `Open round ${round}`
    : feedbackIndex === undefined
      ? "Open quest"
      : `Open feedback #${feedbackIndex}`;
  const initialWidth = placement?.width ?? RICH_LOGICAL_WIDTH_PX;
  const maxHeight = placement?.maxHeight ?? RICH_MAX_LOGICAL_HEIGHT_PX;

  const dismissalPointerTypeRef = useRef<string | null>(null);

  const rememberDismissalPointer = (event: PointerEvent<HTMLElement>) => {
    dismissalPointerTypeRef.current = event.pointerType || "mouse";
  };

  const closeFromControl = (event: MouseEvent<HTMLElement>) => {
    const dismissalModality = dismissalPointerTypeRef.current ?? (event.detail === 0 ? "keyboard" : "mouse");
    dismissalPointerTypeRef.current = null;
    onClose(true, dismissalModality);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      dismissalPointerTypeRef.current = null;
      onClose(true, "keyboard");
      return;
    }
    if (event.key !== "Tab") return;
    const container = event.currentTarget;
    const controls = previewFocusableControls(container);
    const first = controls[0];
    const last = controls.at(-1);
    if (!first || !last) return;

    if (event.shiftKey && event.target === first) {
      event.preventDefault();
      container.focus();
      return;
    }
    if (event.shiftKey && event.target === container) {
      event.preventDefault();
      if (isModal) last.focus();
      else onClose(true, "keyboard");
      return;
    }
    if (!event.shiftKey && event.target === container) {
      event.preventDefault();
      first.focus();
      return;
    }
    if (!event.shiftKey && event.target === last) {
      event.preventDefault();
      if (isModal) {
        container.focus();
      } else {
        onClose(false);
        requestAnimationFrame(() => {
          if (nextFocusable?.isConnected) nextFocusable.focus({ preventScroll: true });
        });
      }
    }
  };

  const style = {
    left: placement?.left ?? -10000,
    top: placement?.top ?? -10000,
    width: initialWidth,
    maxHeight,
    visibility: placement ? ("visible" as const) : ("hidden" as const),
    transform: `scale(${zoomLevel})`,
    transformOrigin: "top left",
  };
  const primaryAction = (
    <QuestPreviewHeaderAction
      label={primaryActionLabel}
      ariaLabel={primaryActionLabel}
      href={questHash}
      testId="quest-feed-primary-action"
      previewFocusable
      onActivate={onNavigate}
      onOpenInSide={() => openQuestInSide(questId)}
    />
  );

  const card = (
    <div
      ref={ref}
      id={id}
      role="dialog"
      aria-modal={isModal ? "true" : "false"}
      aria-labelledby={headingId}
      aria-busy={phase === "rich-loading" ? "true" : "false"}
      tabIndex={-1}
      data-testid="quest-feed-rich-preview"
      data-surface={placement?.kind ?? "measuring"}
      data-open-mode={openMode}
      className="fixed z-[82] overflow-y-auto rounded-xl border border-cc-border bg-cc-card px-3 py-2.5 text-left shadow-xl focus:outline-none"
      style={style}
      onKeyDown={handleKeyDown}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      {phase === "rich-ready" && (
        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          data-testid="quest-feed-rich-ready-announcement"
          className="sr-only"
        >
          Quest preview ready.
        </div>
      )}

      {phase === "rich-ready" && quest ? (
        <QuestPreviewCardContent
          quest={quest}
          eyebrowLabel={targetLabel}
          title={title}
          headingId={headingId}
          headerAction={isModal ? undefined : primaryAction}
          suppressNestedHoverCards
          onSessionNavigate={onSessionNavigate}
          omitSessionActions={isModal}
        />
      ) : (
        <div className="flex min-w-0 items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-xs text-cc-muted">{targetLabel}</div>
            <h2
              id={headingId}
              data-testid="quest-feed-rich-title"
              className="mt-1 text-[15px] font-semibold leading-snug text-cc-fg break-words"
            >
              {title}
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {phase === "rich-loading" && (
              <span
                role="status"
                aria-live="polite"
                aria-atomic="true"
                className="shrink-0 rounded-full border border-cc-border bg-cc-hover/40 px-2 py-1 text-[10px] text-cc-muted"
              >
                Refreshing…
              </span>
            )}
            {!isModal && primaryAction}
          </div>
        </div>
      )}

      {phase === "rich-error" && (
        <div
          role="alert"
          aria-live="assertive"
          aria-atomic="true"
          data-testid="quest-feed-rich-error"
          className="mt-3 rounded-lg border border-cc-error/30 bg-cc-error/8 px-3 py-2 text-xs text-cc-error"
        >
          <div className="font-medium">Preview unavailable</div>
          <div className="mt-0.5 break-words text-cc-muted">{error ?? "Quest preview could not be loaded."}</div>
        </div>
      )}

      {phase === "rich-ready" && feedbackIndex !== undefined && (
        <div data-testid="quest-feed-feedback-context" className="mt-3 border-t border-cc-border/50 pt-3">
          {feedbackUnavailable ? (
            <div data-testid="quest-feed-feedback-unavailable" className="text-xs text-cc-muted">
              Feedback #{feedbackIndex} is unavailable at this stable index. The exact link remains unchanged.
            </div>
          ) : (
            <>
              <div className="text-[11px] font-medium uppercase tracking-wider text-cc-muted">
                Feedback #{feedbackIndex} · {feedback?.author === "human" ? "Human" : "Agent"}
              </div>
              <div className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-[13px] leading-relaxed text-cc-fg">
                {feedback?.text}
              </div>
            </>
          )}
        </div>
      )}

      <div
        data-testid="quest-feed-rich-footer"
        className={`mt-2 flex flex-wrap items-center gap-2 border-t border-cc-border/50 pt-2 ${
          isModal ? "sticky -bottom-2.5 -mx-3 -mb-2.5 bg-cc-card px-3 pb-2.5" : ""
        }`}
      >
        {isModal && phase === "rich-ready" && quest && (
          // Within thumb reach like the quest view's phone footer; Open Thread is the most common jump.
          <QuestPreviewSessionActions
            quest={quest}
            size="touch"
            className="basis-full justify-end"
            onNavigate={onSessionNavigate}
          />
        )}
        {isModal && (
          // On the phone the link opens this sheet, so the way on to the full view is the
          // sheet's main action: large and pinned to the bottom while the content scrolls.
          <a
            href={questHash}
            data-preview-focusable="true"
            data-testid="quest-feed-sheet-primary-action"
            className="inline-flex min-h-11 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg bg-cc-primary px-3 py-2 text-sm font-semibold text-white hover:bg-cc-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cc-primary/50 focus-visible:ring-offset-2 focus-visible:ring-offset-cc-card"
            onClick={onNavigate}
          >
            {primaryActionLabel}
          </a>
        )}
        {feedbackIndex !== undefined && (
          <a
            href={parentQuestHash}
            data-preview-focusable="true"
            data-testid="quest-feed-parent-action"
            className="cc-quest-link inline-flex min-h-8 items-center rounded-md px-2.5 py-1 text-xs hover:bg-cc-hover/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cc-primary/50"
            onClick={onNavigate}
          >
            Open quest
          </a>
        )}
        {phase === "rich-error" && (
          <button
            type="button"
            data-preview-focusable="true"
            className="inline-flex min-h-8 items-center rounded-md px-2.5 py-1 text-xs text-cc-muted hover:bg-cc-hover/45 hover:text-cc-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cc-primary/50"
            onClick={onRetry}
          >
            Retry
          </button>
        )}
        <button
          type="button"
          data-preview-focusable="true"
          className={`ml-auto inline-flex items-center rounded-md py-1 text-cc-muted hover:bg-cc-hover/45 hover:text-cc-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cc-primary/50 ${
            isModal ? "min-h-11 px-3 text-sm" : "min-h-8 px-2.5 text-xs"
          }`}
          onPointerDown={rememberDismissalPointer}
          onClick={closeFromControl}
        >
          Close
        </button>
      </div>
    </div>
  );

  if (!isModal) return card;
  return (
    <>
      <div
        aria-hidden="true"
        role="presentation"
        data-testid="quest-feed-rich-backdrop"
        className="fixed inset-0 z-[81] cursor-default bg-black/35"
        onPointerDown={rememberDismissalPointer}
        onClick={closeFromControl}
      />
      {card}
    </>
  );
});
