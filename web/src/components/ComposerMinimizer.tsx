import { createContext, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { useComposerOverlayMeasurement } from "./ComposerFeedLayout.js";
import { traceInputEvent } from "../utils/input-trace.js";

export const ComposerVisibilityContext = createContext(true);

/** Own deliberate focus changes while keeping the draft and attachments mounted. */
export function ComposerMinimizer({
  children,
  destination,
  expanded,
  onExpandedChange,
  collapseOnEscape = false,
  overlay = false,
  floating,
}: {
  children: ReactNode;
  /**
   * Shown floating over the bottom of the feed just above the composer, collapsed or expanded. The feed
   * gets as much extra scroll room as it is tall, so it never permanently covers the feed's last lines.
   */
  floating?: ReactNode;
  destination: string;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  /** Escape inside the composer collapses it, handing the keys back to the page. */
  collapseOnEscape?: boolean;
  overlay?: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const above = useRef<HTMLDivElement>(null);
  const insidePointerEvent = useRef<Event | null>(null);
  const insideFocusEvent = useRef<Event | null>(null);
  useComposerOverlayMeasurement(root, overlay, above);

  useEffect(() => {
    const pointerDown = (event: PointerEvent) => {
      const inside = event === insidePointerEvent.current || (root.current?.contains(event.target as Node) ?? false);
      insidePointerEvent.current = null;
      if (!inside) onExpandedChange(false);
    };
    const focusIn = (event: FocusEvent) => {
      const inside = event === insideFocusEvent.current || (root.current?.contains(event.target as Node) ?? false);
      insideFocusEvent.current = null;
      if (!inside) onExpandedChange(false);
    };
    document.addEventListener("pointerdown", pointerDown);
    // Blur alone is not an outside action: internal taps and disabled voice controls
    // can temporarily leave no focused element. Observe the actual new focus target.
    document.addEventListener("focusin", focusIn);
    return () => {
      document.removeEventListener("pointerdown", pointerDown);
      document.removeEventListener("focusin", focusIn);
    };
  }, [onExpandedChange]);

  useLayoutEffect(() => {
    // Desktop focus may intentionally survive navigation; an unfocused destination starts compact.
    onExpandedChange(root.current?.contains(document.activeElement) ?? false);
  }, [destination, onExpandedChange]);

  const tracedExpanded = useRef(expanded);
  useEffect(() => {
    if (tracedExpanded.current === expanded) return;
    tracedExpanded.current = expanded;
    traceInputEvent({ type: expanded ? "composer-expanded" : "composer-collapsed", detail: destination });
  }, [destination, expanded]);

  useLayoutEffect(() => {
    if (expanded || !root.current?.contains(document.activeElement)) return;
    // Hidden toolbar controls must not retain focus after send or manual minimization.
    (document.activeElement as HTMLElement | null)?.blur();
  }, [expanded]);

  return (
    <div className={`relative shrink-0 ${overlay ? "composer-dock" : ""}`}>
      <div
        ref={root}
        className="composer-boundary relative shrink-0"
        data-testid="composer-minimizer"
        data-collapsed={!expanded}
        onPointerDownCapture={(event) => {
          // React-owned portals, such as an attachment lightbox, belong to this same interaction.
          insidePointerEvent.current = event.nativeEvent;
        }}
        onFocusCapture={(event) => {
          insideFocusEvent.current = event.nativeEvent;
          // Answering a question in the box's top line writes no message, so the box keeps its size.
          if ((event.target as HTMLElement).closest("[data-composer-top-line]")) return;
          onExpandedChange(true);
        }}
        onKeyDown={(event) => {
          if (!collapseOnEscape || event.key !== "Escape" || event.defaultPrevented) return;
          // A portal, such as an attachment lightbox, closes itself on Escape.
          if (!root.current?.contains(event.target as Node)) return;
          event.preventDefault();
          onExpandedChange(false);
        }}
      >
        <ComposerVisibilityContext.Provider value={expanded}>
          {/* Taking no room of its own: in flow it would cut the feed short and leave a band beside it. */}
          <div ref={above} className="pointer-events-none absolute inset-x-0 bottom-full z-20">
            {floating}
          </div>
          {children}
        </ComposerVisibilityContext.Provider>
      </div>
    </div>
  );
}
