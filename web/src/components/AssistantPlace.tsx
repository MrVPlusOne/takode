import { useEffect, useRef, useState, type ComponentProps } from "react";
import type { AssistantStatus } from "../../shared/assistant-status.js";
import type { SessionAttentionReason } from "../../shared/session-attention-projection.js";
import { assistantApi } from "../api/assistant.js";
import { useLongPress } from "../hooks/useLongPress.js";
import { useStore } from "../store.js";
import { hasUnreadSessionAttention } from "../utils/session-attention-status.js";
import { AssistantIcon } from "./AssistantIcon.js";
import { ASSISTANT_MEANING, AssistantMenu, assistantTrouble } from "./AssistantMenu.js";
import { StatusCountDots } from "./SessionItem.js";

/** The server broadcasts changes only to browsers with a conversation open, so it is also asked this often. */
const STATUS_POLL_MS = 30_000;
/** How much of the row has to show for its state to be readable. */
const ROW_IN_VIEW = 0.6;

/** Whether the assistant has a place to show, once there is a leader for it to work for, and its session. */
function useAssistantSession() {
  const session = useStore((s) => s.sdkSessions.find((candidate) => candidate.assistant && !candidate.archived));
  const hasLeader = useStore((s) => s.sdkSessions.some((candidate) => candidate.isOrchestrator && !candidate.archived));
  return { session, shown: !!session || hasLeader };
}

/** Keeps `assistantStatus` current, also while its row is folded away; called once, by the sessions panel. */
export function useAssistantStatusUpdates(): void {
  const { shown } = useAssistantSession();
  useEffect(() => {
    if (!shown) return;
    let active = true;
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      assistantApi
        .status()
        .then((next) => active && useStore.setState({ assistantStatus: next }))
        .catch((error: unknown) => console.warn("[assistant] Could not read its status:", error));
    };
    refresh();
    const timer = setInterval(refresh, STATUS_POLL_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [shown]);
}

/**
 * The assistant's one place in the sessions panel: the last row of the Threads view's Leaders group,
 * and a row at the foot of the panel in the Sessions view, whose leaders are mixed with the other
 * sessions. It never moves with activity and is never among the sessions, which it isn't one of to
 * the user (Jiayi, Dec 22: it sat wherever its activity put it, with a session's menu that could
 * archive it). It says when the Threads list isn't being kept up; working as it should, it says
 * nothing.
 */
export function AssistantPlace({
  current,
  onOpen,
  amongLeaders = false,
  onInView,
}: {
  /** The conversation on screen. */
  current: string | null;
  onOpen: (sessionId: string) => void;
  /** Laid out as a leader's row. */
  amongLeaders?: boolean;
  /** Told when the row scrolls out of its list's view and back, for the list to say what it can't. */
  onInView?: (inView: boolean) => void;
}) {
  const { session, shown } = useAssistantSession();
  const attention = useStore((s) => (session ? s.sessionAttention.get(session.sessionId) : undefined));
  const status = useStore((s) => s.assistantStatus);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const longPress = useLongPress((x, y) => setMenu({ x, y }));
  const rowRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!onInView || !rowRef.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => onInView((entries.at(-1)?.intersectionRatio ?? 1) >= ROW_IN_VIEW),
      { threshold: ROW_IN_VIEW },
    );
    observer.observe(rowRef.current);
    return () => observer.disconnect();
  }, [onInView, shown]);

  if (!shown) return null;
  const sessionId = session?.sessionId;
  return (
    <>
      <AssistantPlaceRow
        ref={rowRef}
        {...longPress.handlers}
        // Before its first change it has no conversation to open; the menu says what it is for.
        onClick={(event) => (sessionId ? onOpen(sessionId) : setMenu({ x: event.clientX, y: event.clientY }))}
        style={longPress.pressStyle}
        status={status}
        attention={attention}
        current={!!sessionId && current === sessionId}
        amongLeaders={amongLeaders}
      />
      {menu && (
        <AssistantMenu
          sessionId={sessionId}
          {...menu}
          onClose={() => setMenu(null)}
          {...(sessionId && current !== sessionId ? { onOpen: () => onOpen(sessionId) } : {})}
        />
      )}
    </>
  );
}

/** The row as it looks for a status; apart from the live one for the Playground. */
export function AssistantPlaceRow({
  status,
  attention,
  current,
  amongLeaders = false,
  ...button
}: {
  status: AssistantStatus | undefined;
  attention?: SessionAttentionReason;
  /** Whether its conversation is on screen. */
  current: boolean;
  amongLeaders?: boolean;
} & Omit<ComponentProps<"button">, "children" | "className" | "title">) {
  const trouble = assistantTrouble(status);
  const counts = {
    running: 0,
    permission: attention === "action" ? 1 : 0,
    unread: hasUnreadSessionAttention(attention) ? 1 : 0,
  };
  return (
    <button
      type="button"
      {...button}
      className={`flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-cc-muted transition-colors cursor-pointer pointer-coarse:py-2.5 pointer-coarse:text-[13px] ${
        amongLeaders ? "text-[13px]" : "text-[12px]"
      } ${current ? "bg-cc-active" : "hover:bg-cc-hover"}`}
      aria-current={current ? "page" : undefined}
      title={trouble?.meaning ?? `${ASSISTANT_MEANING}. Right-click to pause it or start it fresh.`}
      data-testid="assistant-place"
    >
      {/* Among leaders its name lines up with theirs: the icon takes a portrait's width. */}
      <span className={`flex shrink-0 justify-center ${amongLeaders ? "w-[1.8rem]" : ""}`}>
        <AssistantIcon className="h-3.5 w-3.5" />
      </span>
      <span className="min-w-0 flex-1 truncate">Assistant</span>
      {trouble && (
        <span className="shrink-0 text-[11px] text-cc-warning" data-testid="assistant-place-trouble">
          {trouble.label}
        </span>
      )}
      <StatusCountDots
        counts={counts}
        meanings={{
          permission: "The assistant is asking you something",
          unread: "A reply you haven't read",
        }}
      />
    </button>
  );
}

/** Said on the Leaders group's header while the assistant's row, which says it otherwise, can't be seen. */
export function AssistantTroubleMeta() {
  const { shown } = useAssistantSession();
  const trouble = assistantTrouble(useStore((s) => s.assistantStatus));
  if (!shown || !trouble) return null;
  return (
    <span
      className="ml-1 truncate font-normal normal-case tracking-normal text-cc-warning"
      title={trouble.meaning}
      data-testid="leaders-assistant-trouble"
    >
      Assistant {trouble.label.toLowerCase()}
    </span>
  );
}
