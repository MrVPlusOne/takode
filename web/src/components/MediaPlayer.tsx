import { useEffect, useRef, useState } from "react";
import { savesThroughShareSheet } from "../api/file-link-actions.js";
import { recordUiLogEvent } from "../utils/ui-log-sink.js";

/**
 * A video or audio file, played in place with the browser's own controls as it streams: opening it
 * is asking to play it, and a phone keeps it inline rather than going full screen. A file that
 * doesn't play says why. How playing went is in the UI log, since each browser refuses in its own way.
 */
export function MediaPlayer({ kind, src, name }: { kind: "video" | "audio"; src: string; name: string }) {
  const [failure, setFailure] = useState<string | null>(null);
  /** Where to start: after a failure, where it stopped. */
  const [startAt, setStartAt] = useState(0);
  const openedAt = useRef(Date.now());
  const played = useRef(false);
  const elementRef = useRef<HTMLMediaElement | null>(null);
  const log = (what: "playing" | "blocked" | "failed", element: HTMLMediaElement) =>
    recordUiLogEvent({
      k: "media",
      t: Date.now(),
      what,
      ms: Date.now() - openedAt.current,
      ready: element.readyState,
      ...(element.error ? { code: element.error.code } : {}),
    });

  useEffect(() => {
    const element = elementRef.current;
    if (failure !== null || !element) return;
    // A phone may refuse to start sound by itself; the controls' play button is there then.
    element.play()?.catch((error: unknown) => {
      if (error instanceof DOMException && error.name === "NotAllowedError") log("blocked", element);
    });
  }, [failure]);

  if (failure !== null) {
    return (
      <div className="space-y-3 text-sm text-cc-muted" role="alert">
        <p>{failure}</p>
        <button
          type="button"
          onClick={() => {
            openedAt.current = Date.now();
            played.current = false;
            setFailure(null);
          }}
          className="h-8 cursor-pointer rounded-lg border border-cc-border px-2.5 text-xs text-cc-fg hover:bg-cc-hover"
          data-testid="media-player-retry"
        >
          Try again
        </button>
      </div>
    );
  }
  const props = {
    ref: (element: HTMLMediaElement | null) => {
      elementRef.current = element;
    },
    controls: true,
    // A start past zero is what makes Safari draw the first picture before playing.
    src: `${src}#t=${Math.max(startAt, 0.001)}`,
    "aria-label": name,
    onPlaying: () => {
      if (!played.current && elementRef.current) log("playing", elementRef.current);
      played.current = true;
    },
    onError: () => {
      const element = elementRef.current;
      if (!element) return;
      log("failed", element);
      setStartAt(element.currentTime);
      void describeFailure(src, name).then(setFailure);
    },
  };
  return (
    <div className="flex h-full items-center justify-center">
      {kind === "audio" ? (
        <audio {...props} className="w-full max-w-xl" />
      ) : (
        <video {...props} playsInline preload="metadata" className="max-h-full max-w-full bg-black" />
      )}
    </div>
  );
}

/** Why a file didn't play: what the server says of it (gone, its machine offline), else the browser's doing. */
async function describeFailure(src: string, name: string): Promise<string> {
  const response = await fetch(src, { headers: { Range: "bytes=0-0" } }).catch(() => null);
  if (!response) return "The connection was lost while this was playing.";
  if (!response.ok) return (await response.text()) || `The file can't be read (status ${response.status}).`;
  const extension = /\.[a-z0-9]+$/i.exec(name)?.[0].toLowerCase();
  const verb = savesThroughShareSheet() ? "Save" : "Download";
  return `This browser can't play this ${extension ?? ""} file. ${verb} it to watch it in another app.`;
}
