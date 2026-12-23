import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { isLookedAt, isPutOff } from "../../shared/attention-order.js";
import type { AttentionTriage } from "../../shared/attention-triage.js";
import {
  bringAttentionItemToTop,
  markAttentionItemsSeen,
  putOffAttentionItem,
  undoPutOffAttentionItem,
} from "../api/attention.js";
import { THREAD_READ_DWELL_MS } from "../hooks/use-thread-read-on-screen.js";
import { useStore } from "../store.js";
import { resolveLeaderThreadTabsProjection } from "../utils/leader-thread-tabs-resolver.js";
import { putOffChoices } from "./AttentionAssistantParts.js";
import { ContextMenu, useMenuButton } from "./ContextMenu.js";
import { ClockIcon, formatSnoozeUntil, RemindLaterChoices, SECONDARY_BUTTON_CLASS } from "./RemindLaterChoices.js";

/** Where the user stands with an ask: put off to Later, or looked at and left. */
export interface AskStanding {
  triage?: AttentionTriage | undefined;
  inLater: boolean;
  lookedAt: boolean;
}

/**
 * Where the user stands with one of a leader's asks (a question, a Your turn mark) in the assistant
 * order: null while the order is off or the session isn't a leader. `arrivedAt` is when the ask
 * came (a mark: when it was set, which counts as looked at, as in the order).
 */
export function useAskStanding(
  leaderId: string | undefined,
  ref: string | undefined,
  arrivedAt: number,
  { mark = false }: { mark?: boolean } = {},
): AskStanding | null {
  const enabled = useStore(
    (s) =>
      s.assistantOrderEnabled &&
      !!leaderId &&
      s.sdkSessions.some((session) => session.sessionId === leaderId && session.isOrchestrator),
  );
  const triage = useStore((s) =>
    enabled && leaderId && ref ? resolveLeaderThreadTabsProjection(s, leaderId).value?.triage?.[ref] : undefined,
  );
  if (!enabled || !leaderId || !ref) return null;
  const seenAt = mark ? Math.max(triage?.seenAt ?? 0, arrivedAt) : triage?.seenAt;
  return {
    triage,
    inLater: isPutOff(
      { notNowAt: triage?.notNowAt, bringAt: triage?.bringAt, laterUntil: triage?.laterUntil, arrivedAt },
      Date.now(),
    ),
    lookedAt: isLookedAt({ seenAt, bringAt: triage?.bringAt, arrivedAt }),
  };
}

/**
 * Later and Bring back where the user decides about an ask. One Later button opens the ways to put it
 * off, until something new arrives or until a time: in a question's card, or as a menu on a Your turn
 * chip, where it sits beside Dismiss. Either then offers Undo; an ask already in Later offers Bring back.
 */
export function AttentionLaterControl({
  leaderId,
  askRef,
  arrivedAt,
  mark = false,
  variant,
  standingOverride,
}: {
  leaderId: string | undefined;
  askRef: string | undefined;
  arrivedAt: number;
  mark?: boolean;
  variant: "card" | "chip";
  /** For the Playground, which has no leader in the assistant order. */
  standingOverride?: AskStanding;
}) {
  const live = useAskStanding(leaderId, askRef, arrivedAt, { mark });
  const standing = standingOverride ?? live;
  const [justPutOff, setJustPutOff] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const { menu, toggle, close } = useMenuButton();
  const [error, setError] = useState<string | null>(null);
  if (!standing || !leaderId || !askRef) return null;
  const run = (request: Promise<void>, after?: () => void) => {
    setError(null);
    request.then(after, (err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  };
  const buttonClass =
    variant === "card"
      ? SECONDARY_BUTTON_CLASS
      : "flex shrink-0 cursor-pointer items-center px-2.5 py-1 font-medium text-cc-fg/75 hover:bg-cc-hover/70 hover:text-cc-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cc-primary/50 max-sm:min-h-8";
  const textClass =
    variant === "card"
      ? "inline-flex items-center text-[11px] font-normal text-cc-muted"
      : "flex shrink-0 items-center px-2.5 py-1 text-cc-muted";
  const button = (label: string, testId: string, title: string, onClick: () => void) => (
    <button
      key={testId}
      type="button"
      className={buttonClass}
      title={title}
      data-testid={testId}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
    >
      {label}
    </button>
  );
  const bringBack = button(
    "Bring back",
    "attention-bring-to-top-here",
    "Out of Later, back to its place in Needs attention",
    () => run(bringAttentionItemToTop(leaderId, askRef)),
  );
  const putOff = (until?: number) =>
    run(putOffAttentionItem(leaderId, askRef, until), () => {
      setChoosing(false);
      setJustPutOff(true);
    });
  const laterTitle = "Put it off: it goes to Later and stays quiet until it comes back";
  // The chip's own name says Later, so there only the way back shows.
  let content: ReactNode;
  if (justPutOff) {
    content = (
      <>
        {variant === "card" && (
          <span className={textClass} data-testid="attention-moved-to-later">
            Moved to Later
          </span>
        )}
        {button("Undo", "attention-not-now-undo", "Back where it was", () =>
          run(undoPutOffAttentionItem(leaderId, askRef), () => setJustPutOff(false)),
        )}
      </>
    );
  } else if (standing.inLater) {
    content = (
      <>
        {variant === "card" && (
          <span className={textClass}>
            In Later
            {standing.triage?.laterUntil !== undefined && ` until ${formatSnoozeUntil(standing.triage.laterUntil)}`}
          </span>
        )}
        {bringBack}
      </>
    );
  } else if (variant === "card") {
    content = (
      <>
        <button
          type="button"
          aria-expanded={choosing}
          className={`${buttonClass} inline-flex items-center gap-1`}
          title={laterTitle}
          data-testid="needs-input-later"
          onClick={(event) => {
            event.stopPropagation();
            setChoosing((open) => !open);
          }}
        >
          <ClockIcon />
          Later
        </button>
        {choosing && (
          <div
            className="order-last flex basis-full flex-col items-end gap-1 font-normal"
            onClick={(event) => event.stopPropagation()}
          >
            {button(
              "Until something new arrives",
              "needs-input-later-until-news",
              "Quiet until something new comes in this thread",
              () => putOff(),
            )}
            <RemindLaterChoices busy={false} onChoose={(durationMs) => putOff(Date.now() + durationMs)} />
          </div>
        )}
      </>
    );
  } else {
    content = (
      <>
        <button
          type="button"
          aria-expanded={!!menu}
          className={buttonClass}
          title={laterTitle}
          data-testid="attention-later-here"
          onClick={toggle}
        >
          Later
        </button>
        {menu && (
          <ContextMenu
            x={menu.x}
            y={menu.y}
            anchor={menu.anchor}
            onClose={close}
            items={putOffChoices(putOff, standing.triage?.label?.by)}
          />
        )}
      </>
    );
  }
  return (
    <>
      {content}
      {error && <span className="order-last basis-full text-[10px] leading-snug text-cc-error">{error}</span>}
    </>
  );
}

/**
 * Records that the user looked at an ask: `element` (its question card or Your turn chip) stayed on
 * screen, with the page visible, for THREAD_READ_DWELL_MS. The look is sent when the element leaves
 * (the user leaves the thread), so the order never moves the ask while they are still reading it;
 * not while `skip` (a card holding an unsent answer: they started answering) or once it is answered.
 */
export function useAskLook(
  element: RefObject<HTMLElement | null>,
  { leaderId, askRef, active, skip = false }: { leaderId?: string; askRef?: string; active: boolean; skip?: boolean },
): void {
  const enabled = useStore((s) => s.assistantOrderEnabled);
  const skipRef = useRef(skip);
  skipRef.current = skip;
  useEffect(() => {
    const node = element.current;
    if (!enabled || !active || !leaderId || !askRef || !node || typeof IntersectionObserver === "undefined") return;
    let visibleSince: number | null = null;
    let lookedSince: number | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const update = (onScreen: boolean) => {
      const showing = onScreen && document.visibilityState === "visible";
      if (!showing) {
        visibleSince = null;
        if (timer) clearTimeout(timer);
        timer = null;
        return;
      }
      if (visibleSince !== null) return;
      visibleSince = Date.now();
      const began = visibleSince;
      timer = setTimeout(() => {
        lookedSince ??= began;
      }, THREAD_READ_DWELL_MS);
    };
    let onScreen = false;
    const observer = new IntersectionObserver(([entry]) => {
      onScreen = !!entry?.isIntersecting;
      update(onScreen);
    });
    observer.observe(node);
    const onVisibility = () => update(onScreen);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      if (timer) clearTimeout(timer);
      if (lookedSince === null || skipRef.current) return;
      markAttentionItemsSeen(leaderId, [askRef], lookedSince).catch((error: unknown) =>
        console.warn("[attention] Could not record the look:", error),
      );
    };
  }, [active, askRef, element, enabled, leaderId]);
}
