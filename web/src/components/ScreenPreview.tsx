import { useEffect, useRef, useState } from "react";
import type { ScreenFrame } from "../../server/bridge/screen-preview.js";
import { useNow } from "../hooks/useNow.js";
import { useDesktopShellLayout } from "../hooks/useDesktopShellLayout.js";
import { useRememberedFold } from "../utils/remembered-folds.js";
import { useSecondaryViewOccupied } from "../utils/secondary-view.js";
import { useConversationShown } from "./KeptConversationViews.js";
import { Lightbox } from "./Lightbox.js";

/** Passive only. No browser attachment, page overlay or capture request from the viewer. */
export function ScreenPreview({ sessionId, threadKey }: { sessionId: string; threadKey?: string }) {
  const shown = useConversationShown();
  const [frame, setFrame] = useState<ScreenFrame | null>(null);
  const url = `/api/sessions/${encodeURIComponent(sessionId)}/screen-preview`;
  useEffect(() => {
    if (!shown || typeof EventSource === "undefined") return;
    let source: EventSource | null = null;
    const stop = () => {
      source?.close();
      source = null;
      setFrame(null);
    };
    const sync = () => {
      if (document.hidden) return stop();
      if (source) return;
      const stream = new EventSource(url);
      source = stream;
      stream.onmessage = (event) => {
        if (source === stream) setFrame(JSON.parse(event.data));
      };
      stream.onerror = () => {
        if (source === stream) setFrame(null);
      };
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      stop();
    };
  }, [shown, url]);
  if (!shown || !frame || (threadKey && frame.threadKey !== threadKey)) return null;
  return (
    <ScreenPicture src={`${url}/${encodeURIComponent(frame.id)}`} label={frame.label} timestamp={frame.timestamp} />
  );
}

export function ScreenPicture({ src, label, timestamp }: { src: string; label: string; timestamp: number }) {
  const desktop = useDesktopShellLayout();
  const [folded, toggle] = useRememberedFold("feed:screen-preview", !desktop);
  const [expanded, setExpanded] = useState(false);
  const covered = useSecondaryViewOccupied();
  const [missing, setMissing] = useState("");
  const seconds = Math.max(0, Math.floor((useNow(1000) - timestamp) / 1000));
  const age = seconds < 60 ? `${seconds}s ago` : `${Math.floor(seconds / 60)}m ago`;
  if (missing === src) return null;
  return (
    <aside
      data-testid="screen-preview"
      aria-label="Latest agent screenshot"
      className={`pointer-events-auto absolute top-0 right-0 z-20 overflow-hidden rounded-xl border border-cc-border bg-cc-card text-cc-fg shadow-lg ${folded ? "max-w-[42%]" : "w-[min(48%,17rem)]"}`}
    >
      <button
        type="button"
        data-testid="screen-preview-fold"
        aria-expanded={!folded}
        title={folded ? "Show the agent’s latest screenshot" : "Collapse the preview until you open it again"}
        onClick={toggle}
        className="flex w-full items-center gap-1.5 px-2.5 min-h-9 sm:min-h-8 text-xs cursor-pointer hover:bg-cc-hover"
      >
        <svg
          width="15"
          height="15"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.35"
          aria-hidden="true"
        >
          <rect x="1" y="2" width="14" height="10" rx="2" />
          <path d="M5 15h6M8 12v3" />
        </svg>
        <span className="truncate">{label}</span>
        <span className={`ml-auto text-cc-muted whitespace-nowrap tabular-nums ${folded ? "hidden sm:inline" : ""}`}>
          {age}
        </span>
        <svg
          width="12"
          height="12"
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          aria-hidden="true"
        >
          <path d={folded ? "M2 4l4 4 4-4" : "M2 8l4-4 4 4"} />
        </svg>
      </button>
      {!folded && !expanded && !covered && (
        <ScreenThumbnail src={src} label={label} onOpen={() => setExpanded(true)} onError={() => setMissing(src)} />
      )}
      {expanded && <Lightbox src={`${src}?full=1`} alt={label} onClose={() => setExpanded(false)} />}
    </aside>
  );
}

function ScreenThumbnail({
  src,
  label,
  onOpen,
  onError,
}: {
  src: string;
  label: string;
  onOpen: () => void;
  onError: () => void;
}) {
  const box = useRef<HTMLButtonElement>(null);
  const [size, setSize] = useState("");
  useEffect(() => {
    const node = box.current!;
    let visible = false;
    const measure = () => {
      const rect = node.getBoundingClientRect();
      const scale = window.devicePixelRatio || 1;
      const width = Math.ceil(rect.width * scale);
      const height = Math.ceil(rect.height * scale);
      setSize(visible && width && height ? `width=${width}&height=${height}` : "");
    };
    const intersection = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      measure();
    });
    intersection.observe(node);
    const resize = new ResizeObserver(measure);
    resize.observe(node);
    return () => {
      resize.disconnect();
      intersection.disconnect();
    };
  }, []);
  return (
    <button
      ref={box}
      type="button"
      data-testid="screen-preview-zoom"
      aria-label={`Enlarge ${label} screenshot`}
      onClick={onOpen}
      className="block w-full aspect-[4/3] max-h-[min(var(--app-height)*0.26,13rem)] cursor-zoom-in border-t border-cc-border"
    >
      {size && (
        <img
          className="w-full h-full object-contain"
          src={`${src}?${size}`}
          alt={`Latest view of ${label}`}
          onError={onError}
        />
      )}
    </button>
  );
}
