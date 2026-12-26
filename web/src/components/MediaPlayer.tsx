import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { buildFileLinkMediaUrl, savesThroughShareSheet, type FileLinkActionTarget } from "../api/file-link-actions.js";
import { playbackKey, playbackPosition, savePlaybackPosition } from "../utils/playback-position.js";
import { recordUiLogEvent } from "../utils/ui-log-sink.js";

const SAVE_POSITION_EVERY_MS = 1_000;

/**
 * A video or audio file, played in place with the browser's own controls as it streams: opening it
 * is asking to play it, from where it was last left, and a phone keeps it inline rather than going
 * full screen. A file that doesn't play says why. How playing went is in the UI log, since each
 * browser refuses in its own way.
 */
export function MediaPlayer({
  kind,
  target,
  name,
  fill = false,
  onFloat,
}: {
  kind: "video" | "audio";
  /** The file, with its version. */
  target: FileLinkActionTarget;
  name: string;
  /** Fill the space, in a window of its own; else a small video keeps its size. */
  fill?: boolean;
  /** Told when the video starts floating over the screen (picture in picture), and when it ends. */
  onFloat?: (floating: boolean, element: HTMLVideoElement) => void;
}) {
  const src = buildFileLinkMediaUrl(target);
  const positionKey = playbackKey(target.path, target.version ?? "");
  const [failure, setFailure] = useState<string | null>(null);
  /** Where to start: where the file was left, or after a failure, where it stopped. */
  const [startAt, setStartAt] = useState(() => playbackPosition(positionKey));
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

  // Closing the player, its window or the page keeps the exact place; while it plays, each second does.
  const savedAt = useRef(0);
  const savePosition = () => {
    const element = elementRef.current;
    if (!element || !(element.duration > 0)) return;
    savedAt.current = Date.now();
    savePlaybackPosition(positionKey, element.currentTime, element.duration);
  };
  const savePositionRef = useRef(savePosition);
  savePositionRef.current = savePosition;
  useLayoutEffect(() => {
    const save = () => savePositionRef.current();
    window.addEventListener("pagehide", save);
    return () => {
      window.removeEventListener("pagehide", save);
      save();
    };
  }, []);

  const onFloatRef = useRef(onFloat);
  onFloatRef.current = onFloat;
  useEffect(() => {
    const video = elementRef.current;
    if (!(video instanceof HTMLVideoElement)) return;
    const changed = () => onFloatRef.current?.(isFloating(video), video);
    for (const event of FLOAT_EVENTS) video.addEventListener(event, changed);
    return () => {
      for (const event of FLOAT_EVENTS) video.removeEventListener(event, changed);
    };
  }, [failure]);

  if (failure !== null) {
    return (
      <div className={`space-y-3 text-sm ${fill ? "p-4 text-white" : "text-cc-muted"}`} role="alert">
        <p>{failure}</p>
        <button
          type="button"
          onClick={() => {
            openedAt.current = Date.now();
            played.current = false;
            setFailure(null);
          }}
          className={`h-8 cursor-pointer rounded-lg border border-cc-border px-2.5 text-xs ${fill ? "" : "text-cc-fg hover:bg-cc-hover"}`}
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
    onTimeUpdate: () => {
      if (Date.now() - savedAt.current >= SAVE_POSITION_EVERY_MS) savePosition();
    },
    onPause: savePosition,
    onSeeked: savePosition,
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
        <video
          {...props}
          playsInline
          preload="metadata"
          className={`bg-black ${fill ? "h-full w-full" : "max-h-full max-w-full"}`}
        />
      )}
    </div>
  );
}

/** Safari has its own names for picture in picture, and its iPhone version only those. */
type SafariVideo = HTMLVideoElement & {
  webkitPresentationMode?: string;
  webkitSupportsPresentationMode?: (mode: string) => boolean;
  webkitSetPresentationMode?: (mode: string) => void;
};
const FLOATING_MODE = "picture-in-picture";
const FLOAT_EVENTS = ["webkitpresentationmodechanged", "enterpictureinpicture", "leavepictureinpicture"];

function isFloating(video: SafariVideo): boolean {
  return video.webkitPresentationMode === FLOATING_MODE || document.pictureInPictureElement === video;
}

/** Whether this browser can float a video over the screen. */
export function canFloatVideo(): boolean {
  const video: SafariVideo = document.createElement("video");
  return video.webkitSupportsPresentationMode?.(FLOATING_MODE) ?? document.pictureInPictureEnabled === true;
}

const FLOATS_WITHIN_MS = 2_000;

/** Floats a video over the screen and plays it; only a tap may ask for it. Rejects when it doesn't come to float. */
export async function floatVideo(video: SafariVideo): Promise<void> {
  if (video.paused) void video.play().catch((error: unknown) => console.warn("[media-player] Not playing:", error));
  if (!video.webkitSetPresentationMode) return void (await video.requestPictureInPicture());
  video.webkitSetPresentationMode(FLOATING_MODE);
  // Safari doesn't say when it refuses.
  const deadline = Date.now() + FLOATS_WITHIN_MS;
  while (!isFloating(video)) {
    if (Date.now() > deadline) throw new Error("The browser did not float the video");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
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
