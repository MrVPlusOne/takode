import { useCallback, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { useStore } from "../store.js";
import { flushSync } from "react-dom";
import { selectThreadStatus } from "../utils/thread-status-store.js";
import { isAllThreadsKey, normalizeThreadKey } from "../utils/thread-projection.js";
import { useThreadYourTurn } from "../utils/your-turn.js";
import { visibleCurrentThreadStatuses, type FeedYourTurn } from "./MessageFeedThreadStatus.js";
import type { MessageFeedEndSlackProps } from "./MessageFeedEndSlack.js";
import { useComposerScrollSpace } from "./ComposerFeedLayout.js";
import { useWaitingWorkerPreviewTarget } from "./WaitingWorkerPreview.js";

const FEED_EXTRA_SCROLL_SLACK_PX = 12;
// The gap kept between the feed's content at its bottom and the floating status stacks.
const FLOATING_STATUS_SPACER_MARGIN_PX = 8;
const FLOATING_STATUS_MOBILE_BOTTOM_PX = 8;
const MOBILE_NAV_BASE_BOTTOM_PX = 12;
const MOBILE_NAV_STATUS_CLEARANCE_GAP_PX = 8;
const CENTERED_FEED_STATUS_CLEARANCE_GAP_PX = 64;

interface ThreadStatusMeasurement {
  statusSignature: string;
  currentHeight: number;
  highWaterHeight: number;
}

interface ThreadStatusVisibility {
  visible: boolean;
  appearanceEpoch: number;
}

const MAX_THREAD_STATUS_SCOPES = 32;

export function useMessageFeedStatusLayout(sessionId: string, currentThreadKey: string) {
  const normalizedThreadKey = normalizeThreadKey(currentThreadKey);
  const statusScope = `${sessionId}:${normalizedThreadKey}`;
  const composerScrollSpace = useComposerScrollSpace(statusScope);
  const currentThreadStatus = useStore((state) => selectThreadStatus(state, sessionId, normalizedThreadKey));
  const visibleThreadStatuses = useMemo(
    () => visibleCurrentThreadStatuses(currentThreadStatus, normalizedThreadKey),
    [currentThreadStatus, normalizedThreadKey],
  );
  // The thread's Your turn mark sits with its status, unless the thread is waiting on work: the
  // user's step comes after the leader's result, so it shows on a Ready thread or one without status.
  const yourTurnMark = useThreadYourTurn(sessionId, normalizedThreadKey);
  const yourTurn = useMemo<FeedYourTurn | null>(
    () =>
      yourTurnMark && !isAllThreadsKey(normalizedThreadKey) && currentThreadStatus?.kind !== "waiting"
        ? { sessionId, threadKey: normalizedThreadKey, mark: yourTurnMark }
        : null,
    [yourTurnMark, normalizedThreadKey, currentThreadStatus?.kind, sessionId],
  );
  // The waiting worker's preview lives in the same feed footer as the thread status.
  const workerPreviewTarget = useWaitingWorkerPreviewTarget(sessionId, normalizedThreadKey, visibleThreadStatuses);
  const visibleThreadStatusContentSignature = useMemo(
    () =>
      [
        ...visibleThreadStatuses.map((status) =>
          [status.threadKey, status.kind, status.label, status.summary, status.messageId, status.updatedAt].join(
            "\u0001",
          ),
        ),
        yourTurn
          ? `your-turn\u0001${yourTurn.mark.messageId ?? yourTurn.mark.messageIdHash}\u0001${yourTurn.mark.note}\u0001${yourTurn.mark.snoozedUntil ?? ""}\u0001${yourTurn.mark.looksDone ?? ""}`
          : "",
        workerPreviewTarget
          ? `worker-preview\u0001${workerPreviewTarget.sessions.map((session) => session.sessionId).join(",")}\u0001${workerPreviewTarget.waitingOnQuests.join(",")}\u0001${workerPreviewTarget.showActivity}`
          : "",
      ].join("\u0002"),
    [visibleThreadStatuses, yourTurn, workerPreviewTarget],
  );
  const [floatingStatusHeight, setFloatingStatusHeight] = useState(0);
  const [floatingStatusRunwayHeight, setFloatingStatusRunwayHeight] = useState(0);
  const [targetSpace, setTargetSpace] = useState({ scope: statusScope, height: 0 });
  const targetScrollSpace = targetSpace.scope === statusScope ? targetSpace.height : 0;
  const reserveTargetScrollSpace = useCallback(
    (additional: number, viewportHeight: number) => {
      if (additional <= 0) return;
      // The scroll range must exist before the browser clamps the passage jump.
      // Keep it through editor close so closing the editor does not move the feed.
      flushSync(() =>
        setTargetSpace((previous) => ({
          scope: statusScope,
          height: Math.min(viewportHeight, (previous.scope === statusScope ? previous.height : 0) + additional),
        })),
      );
    },
    [statusScope],
  );
  const threadStatusMeasurementsRef = useRef<ReadonlyMap<string, ThreadStatusMeasurement>>(new Map());
  const threadStatusVisibilityRef = useRef<ReadonlyMap<string, ThreadStatusVisibility>>(new Map());
  const activeThreadStatusScopeRef = useRef<string | null>(null);
  const [, setThreadStatusMeasurementRevision] = useState(0);
  const threadStatusVisible = visibleThreadStatuses.length > 0 || yourTurn !== null || workerPreviewTarget !== null;
  const previousVisibility = threadStatusVisibilityRef.current.get(statusScope);
  const appearanceEpoch =
    threadStatusVisible && (previousVisibility?.visible !== true || activeThreadStatusScopeRef.current !== statusScope)
      ? (previousVisibility?.appearanceEpoch ?? 0) + 1
      : (previousVisibility?.appearanceEpoch ?? 0);
  const visibleThreadStatusSignature = threadStatusVisible
    ? `${appearanceEpoch}\u0000${visibleThreadStatusContentSignature}`
    : "";

  useLayoutEffect(() => {
    const next = new Map(threadStatusVisibilityRef.current);
    next.delete(statusScope);
    next.set(statusScope, { visible: threadStatusVisible, appearanceEpoch });
    while (next.size > MAX_THREAD_STATUS_SCOPES) {
      const oldestScope = next.keys().next().value as string | undefined;
      if (!oldestScope) break;
      next.delete(oldestScope);
    }
    threadStatusVisibilityRef.current = next;
    activeThreadStatusScopeRef.current = statusScope;
  }, [appearanceEpoch, statusScope, threadStatusVisible]);

  const handleThreadStatusLayoutContributionChange = useCallback(
    (height: number) => {
      if (!Number.isFinite(height) || height <= 0) return;
      const measuredHeight = Math.ceil(height);
      const previousByScope = threadStatusMeasurementsRef.current;
      const previous = previousByScope.get(statusScope);
      const highWaterHeight = previous ? Math.max(previous.highWaterHeight, measuredHeight) : measuredHeight;
      if (
        previous?.statusSignature === visibleThreadStatusSignature &&
        previous.currentHeight === measuredHeight &&
        previous.highWaterHeight === highWaterHeight
      ) {
        return;
      }
      const next = new Map(previousByScope);
      next.delete(statusScope);
      next.set(statusScope, {
        statusSignature: visibleThreadStatusSignature,
        currentHeight: measuredHeight,
        highWaterHeight,
      });
      while (next.size > MAX_THREAD_STATUS_SCOPES) {
        const oldestScope = next.keys().next().value as string | undefined;
        if (!oldestScope) break;
        next.delete(oldestScope);
      }
      threadStatusMeasurementsRef.current = next;
      setThreadStatusMeasurementRevision((revision) => revision + 1);
    },
    [statusScope, visibleThreadStatusSignature],
  );

  const scopedThreadStatusMeasurement = threadStatusMeasurementsRef.current.get(statusScope) ?? null;
  const currentThreadStatusHeight =
    threadStatusVisible && scopedThreadStatusMeasurement?.statusSignature === visibleThreadStatusSignature
      ? scopedThreadStatusMeasurement.currentHeight
      : 0;
  // Retain one bounded high-water per mounted session/thread. Clearing it while the
  // footer is absent would recreate the same physical-bottom clamp; unmounting the
  // feed releases the reservation, and the map cannot grow beyond the fixed scope cap.
  const threadStatusCompensation = Math.max(
    0,
    (scopedThreadStatusMeasurement?.highWaterHeight ?? 0) - currentThreadStatusHeight,
  );
  const mobileNavBottomOffsetPx = Math.max(
    MOBILE_NAV_BASE_BOTTOM_PX,
    floatingStatusHeight > 0
      ? FLOATING_STATUS_MOBILE_BOTTOM_PX + floatingStatusHeight + MOBILE_NAV_STATUS_CLEARANCE_GAP_PX
      : 0,
  );
  // The room the floating status stacks take at the feed's bottom edge. The feed's bottom keeps it
  // clear, so a feed at the bottom ends above the stacks instead of under them.
  const floatingStatusBottomRoom =
    floatingStatusRunwayHeight > 0 ? floatingStatusRunwayHeight + FLOATING_STATUS_SPACER_MARGIN_PX : 0;
  // The floating status stacks ride above an expanded desktop composer, so their runway adds to its space.
  const overlayRunwayHeight = Math.max(FEED_EXTRA_SCROLL_SLACK_PX, composerScrollSpace + floatingStatusBottomRoom);
  const centeredFeedStatusClearancePx =
    floatingStatusHeight > 0 ? floatingStatusHeight + CENTERED_FEED_STATUS_CLEARANCE_GAP_PX : 0;
  const feedEndScrollSlack = overlayRunwayHeight + threadStatusCompensation + targetScrollSpace;
  const feedEndSlackProps: MessageFeedEndSlackProps = {
    height: feedEndScrollSlack,
    overlayRunwayHeight,
    currentThreadStatusHeight,
    threadStatusCompensation,
    targetScrollSpace,
  };
  const threadStatusLayoutKey = `${visibleThreadStatusSignature}\u0000${currentThreadStatusHeight}\u0000${threadStatusCompensation}`;

  return {
    feedEndScrollSlack,
    feedEndSlackProps,
    reserveTargetScrollSpace,
    centeredFeedStatusClearancePx,
    floatingStatusHeight,
    floatingStatusBottomRoom,
    mobileNavBottomOffsetPx,
    overlayRunwayHeight,
    currentThreadStatusHeight,
    threadStatusCompensation,
    setFloatingStatusHeight,
    setFloatingStatusRunwayHeight,
    handleThreadStatusLayoutContributionChange,
    visibleThreadStatuses,
    workerPreviewTarget,
    visibleThreadStatusSignature,
    threadStatusLayoutKey,
    yourTurn,
  };
}

export function useMessageFeedStatusContentBottomSync(
  layoutKey: string,
  getRealContentBottom: () => number | null,
  lastObservedContentBottomRef: MutableRefObject<number | null>,
  lastSeenContentBottomRef: MutableRefObject<number | null>,
  setShowLatestPill: (visible: boolean) => void,
) {
  useLayoutEffect(() => {
    const realContentBottom = getRealContentBottom();
    lastObservedContentBottomRef.current = realContentBottom;
    lastSeenContentBottomRef.current = realContentBottom;
    setShowLatestPill(false);
  }, [getRealContentBottom, lastObservedContentBottomRef, lastSeenContentBottomRef, layoutKey, setShowLatestPill]);
}
