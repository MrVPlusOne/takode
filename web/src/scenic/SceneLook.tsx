/**
 * The ways in and out of looking at the scenery, and Takode stepping aside for it. In: the picture of
 * Tako at the top of the sessions panel, which looks out on the same scenery, or holding a bare spot
 * of the painting. Out: any click, tap or key. Takode itself only moves out of sight
 * (`scene-look.css`), so it comes back exactly as it was, and what arrives meanwhile waits unread.
 */
import { type ReactNode, type RefObject, useEffect, useState } from "react";
import { createPortal } from "../components/conversation-portal.js";
import { setLocalStorageItem } from "../utils/scoped-storage.js";
import { lookingAtScene, setLookingAtScene, useLookingAtScene, useSceneOnScreen } from "./scene-look.js";
import { useScenicStyle } from "./scenic-styles.js";
import "./scene-look.css";

/** Takode takes this long to come back; `scene-look.css` and `ScenicBackdrop.tsx` have its steps. */
const RETURN_MS = 1000;
/** The way back is written at the bottom once Takode is out of sight, for this long. */
const HINT_AFTER_MS = 1200;
const HINT_MS = 3_500;

/** How often the way in introduces itself on a device that has never used it, and for how long. */
const INTRODUCTIONS = 3;
const INTRODUCTION_MS = 7_000;
const INTRODUCED_KEY = "cc-scene-look-introduced";

/**
 * Makes the app's picture (`children`) the way to the scenery while a scenic background is on screen;
 * otherwise it is only a picture. A small mountain in its corner says so, and until it has been used
 * on this device it says it in words too, the first few times the panel shows (`shown`).
 */
export function SceneLookPicture({
  shown,
  onOpen,
  children,
}: {
  shown: boolean;
  onOpen?: () => void;
  children: ReactNode;
}) {
  const onScreen = useSceneOnScreen();
  const available = useScenicStyle() !== null && onScreen;
  const introducing = useIntroduction(available && shown);
  if (!available) return children;
  const touch = window.matchMedia?.("(pointer: coarse)").matches === true;
  return (
    <span className="group relative flex shrink-0">
      <button
        type="button"
        data-testid="scene-look-button"
        title="Look at the scenery (or hold a bare spot of it)"
        aria-label="Look at the scenery"
        // Keeps the focus where you were typing, for when Takode comes back.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          setLocalStorageItem(INTRODUCED_KEY, String(INTRODUCTIONS));
          onOpen?.();
          setLookingAtScene(true);
        }}
        // The touch target reaches a little past the picture.
        className="relative flex cursor-pointer transition-transform before:absolute before:-inset-1.5 hover:scale-105 active:scale-95"
      >
        {children}
        <span className="absolute -bottom-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full border border-cc-border bg-cc-card text-cc-fg">
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-2.5 w-2.5"
            aria-hidden="true"
          >
            <path d="M2 19.5 9 7.5l4.4 7.6 2.3-3.8 6.3 8.2z" />
          </svg>
        </span>
      </button>
      {introducing && (
        <span
          role="status"
          data-testid="scene-look-introduction"
          // Pointed at, the button's own tooltip says it.
          className="group-hover:hidden pointer-events-none absolute left-0 top-full z-30 mt-2.5 whitespace-nowrap rounded-lg bg-cc-fg px-2.5 py-1.5 text-xs text-cc-bg shadow-lg"
        >
          <span className="absolute -top-1 left-4 h-2 w-2 rotate-45 bg-cc-fg" aria-hidden="true" />
          {touch ? "Tap" : "Click"} Tako to look at the scenery
        </span>
      )}
    </span>
  );
}

/** Whether the way in introduces itself right now. */
function useIntroduction(shown: boolean): boolean {
  const [introducing, setIntroducing] = useState(false);
  useEffect(() => {
    const times = Number(localStorage.getItem(INTRODUCED_KEY) ?? 0);
    if (!shown || times >= INTRODUCTIONS) return;
    setLocalStorageItem(INTRODUCED_KEY, String(times + 1));
    setIntroducing(true);
    const done = window.setTimeout(() => setIntroducing(false), INTRODUCTION_MS);
    return () => {
      window.clearTimeout(done);
      setIntroducing(false);
    };
  }, [shown]);
  return introducing;
}

/** Moves the app (`root`) out of the way while you look, and brings it back. */
export function SceneLook({ root }: { root: RefObject<HTMLElement | null> }) {
  const looking = useLookingAtScene();
  useEffect(() => {
    const app = root.current;
    if (!app || !looking) return;
    const typingIn = document.activeElement?.closest<HTMLElement>("input, textarea, [contenteditable]");
    app.dataset.sceneLook = "away";
    app.inert = true;
    return () => {
      app.inert = false;
      app.dataset.sceneLook = "back";
      window.setTimeout(() => {
        if (app.dataset.sceneLook === "back") delete app.dataset.sceneLook;
      }, RETURN_MS);
      // On a phone this would open the keyboard, which the look had closed.
      if (!window.matchMedia?.("(pointer: coarse)").matches) typingIn?.focus({ preventScroll: true });
    };
  }, [looking, root]);
  useHoldSceneToLook(root);
  return looking ? createPortal(<WayBack />, document.body) : null;
}

/** Covers the window while you look: anything you press brings Takode back. */
function WayBack() {
  const touch = window.matchMedia?.("(pointer: coarse)").matches === true;
  const [stirred, setStirred] = useState(0);
  const [hint, setHint] = useState<"soon" | "shown" | "gone">("soon");
  useEffect(() => {
    const show = window.setTimeout(() => setHint("shown"), stirred ? 0 : HINT_AFTER_MS);
    const hide = window.setTimeout(() => setHint("gone"), (stirred ? 0 : HINT_AFTER_MS) + HINT_MS);
    return () => {
      window.clearTimeout(show);
      window.clearTimeout(hide);
    };
  }, [stirred]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Shortcuts such as a screenshot's leave the scenery alone.
      if (event.metaKey || event.ctrlKey || event.altKey || ["Shift", "CapsLock", "Fn"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      setLookingAtScene(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  return (
    <button
      type="button"
      data-testid="scene-look-back"
      aria-label="Back to Takode"
      onClick={() => setLookingAtScene(false)}
      onMouseMove={(event) => {
        if (!touch && hint !== "soon" && Math.hypot(event.movementX, event.movementY) > 3) setStirred(Date.now());
      }}
      className={`fixed inset-0 z-[120] flex items-end justify-center bg-transparent pb-[calc(env(safe-area-inset-bottom)+2rem)] outline-none ${hint === "gone" ? "cursor-none" : "cursor-pointer"}`}
    >
      <span
        className={`rounded-full bg-black/60 px-4 py-1.5 text-sm text-white transition-opacity duration-500 ${hint === "shown" ? "opacity-100" : "opacity-0"}`}
      >
        {touch ? "Tap anywhere to go back" : "Click or press any key to go back"}
      </span>
    </button>
  );
}

/** Pressing a bare spot of the painting this long opens the look; Takode starts to give way sooner. */
const HOLD_MS = 650;
const LEAN_MS = 220;
const MOVED_PX = 8;

/**
 * Hold a bare spot of the painting to look at it. Takode leans away while you hold and settles again
 * when you let go early or move, so a stray press or a scroll does nothing.
 */
function useHoldSceneToLook(root: RefObject<HTMLElement | null>) {
  const style = useScenicStyle();
  useEffect(() => {
    if (!style) return;
    let from: { x: number; y: number } | null = null;
    let timers: number[] = [];
    const selecting = document.documentElement.style;
    const letGo = () => {
      if (!from) return;
      from = null;
      for (const timer of timers) window.clearTimeout(timer);
      timers = [];
      selecting.removeProperty("-webkit-user-select");
      const app = root.current;
      if (app?.dataset.sceneLook !== "leaning") return;
      app.dataset.sceneLook = "back";
      window.setTimeout(() => {
        if (app.dataset.sceneLook === "back") delete app.dataset.sceneLook;
      }, RETURN_MS);
    };
    const press = (event: PointerEvent) => {
      letGo();
      if (event.button !== 0 || !event.isPrimary || lookingAtScene() || !onBareScene(event.target)) return;
      from = { x: event.clientX, y: event.clientY };
      // A long press would otherwise select the nearest text on an iPhone.
      selecting.setProperty("-webkit-user-select", "none");
      timers = [
        window.setTimeout(() => {
          if (root.current) root.current.dataset.sceneLook = "leaning";
        }, LEAN_MS),
        window.setTimeout(() => {
          setLookingAtScene(true);
          letGo();
          swallowNextClick();
        }, HOLD_MS),
      ];
    };
    const move = (event: PointerEvent) => {
      if (from && Math.hypot(event.clientX - from.x, event.clientY - from.y) > MOVED_PX) letGo();
    };
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("pointermove", move, {
      capture: true,
      passive: true,
    });
    const ends = ["pointerup", "pointercancel", "scroll"] as const;
    for (const end of ends) window.addEventListener(end, letGo, { capture: true, passive: true });
    // Not in the capture phase: the message box losing focus to this very press is no reason to let go.
    window.addEventListener("blur", letGo);
    return () => {
      letGo();
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("pointermove", move, true);
      for (const end of ends) window.removeEventListener(end, letGo, true);
      window.removeEventListener("blur", letGo);
    };
  }, [root, style]);
}

/** Lifting the finger that opened the look must not close it again. */
function swallowNextClick() {
  const swallow = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  const released = () => window.setTimeout(() => window.removeEventListener("click", swallow, true), 350);
  window.addEventListener("click", swallow, true);
  for (const end of ["pointerup", "pointercancel"])
    window.addEventListener(end, released, { once: true, capture: true });
}

/** Whether a press landed on the painting itself: nothing between it and the pane has a surface or text. */
function onBareScene(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const pane = target.closest("[data-scene-pane]");
  if (!pane) return false;
  if ([...target.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())) return false;
  for (let at: Element | null = target; at && at !== pane; at = at.parentElement) {
    if (at.matches("button, a, input, textarea, select, [role=button], [contenteditable], canvas, img, svg"))
      return false;
    const { backgroundColor, backgroundImage } = getComputedStyle(at);
    if (![backgroundColor, backgroundImage].every((paint) => /^(|none|transparent|rgba\(.*, 0\))$/.test(paint)))
      return false;
  }
  return true;
}
