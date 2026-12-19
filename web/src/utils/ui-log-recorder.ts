import { useEffect, useSyncExternalStore } from "react";
import {
  UI_LOG_BATCH_SIZE,
  UI_LOG_CONTROL_PATTERN,
  UI_LOG_FULL_EVERY_MS,
  UI_LOG_ID_PATTERN,
  UI_MOMENT_WINDOW_MS,
  controlKind,
  resolveUiLogEvents,
  type SequencedUiLogEvent,
  type UiContextEvent,
  type UiControl,
  type UiDestination,
  type UiKeyEvent,
  type UiOfferEvent,
  type UiLogBatch,
  type UiLogEvent,
  type UiPopupEvent,
  type UiPressEvent,
  type UiResult,
} from "../../shared/ui-log.js";
import { getBuildCompatibilitySnapshot } from "../build-compatibility.js";
import { useStore } from "../store.js";
import { getHashLocationSnapshot, subscribeHashLocation } from "./hash-location.js";
import { NumberedUpload } from "./numbered-upload.js";
import { parseHash, questIdFromHash, secondaryPageFromHash, threadRouteFromHash } from "./routing.js";
import {
  UI_KIND_ATTRIBUTE,
  UI_ITEM_ATTRIBUTE,
  UI_LIST_ATTRIBUTE,
  UI_LOG_IGNORE_ATTRIBUTE,
  PRESSABLE_SELECTOR,
  boxOf,
  controlName,
  describeControl,
  elementOf,
  listItems,
  namedElement,
  sameControl,
} from "./ui-log-describe.js";
import { setUiLogSink } from "./ui-log-sink.js";

/**
 * The UI log recorder (Settings > Diagnostics, see `shared/ui-log.ts`). While on, this page records
 * presses and their results, shortcut keys, navigation, scrolling, popups, what self-describing lists
 * offered, changes the user did not make, slowness and its own cost, keeps the last ten minutes in
 * memory (a marked moment takes the last two) and uploads every 20 seconds.
 *
 * It stays light: listeners are passive, nothing reads layout while scrolling, and the screen is
 * sampled only when an interaction settles. It times itself and stops if it ever costs more than
 * its budget.
 */

/** How long after a press or key its result is judged. */
const SETTLE_MS = 400;
/** A scroll burst ends after this much stillness. */
const SCROLL_IDLE_MS = 400;
const MEMORY_MS = 10 * 60 * 1000;
const MEMORY_EVENTS = 5000;
const UPLOAD_DELAY_MS = 20_000;
const COST_REPORT_MS = 60_000;
/** Main-thread time the recorder may take per minute before it stops itself. */
const BUDGET_MS_PER_MINUTE = 1000;
/** A navigation or popup change this soon after an input is attributed to it. */
const CAUSE_WINDOW_MS = 1500;
const POPUP_SCAN_MS = 500;
const LONG_TASK_MS = 200;
const POPUP_SELECTOR =
  '[role="menu"],[role="dialog"],[role="alertdialog"],[role="listbox"],[role="tooltip"],[data-ui-popup]';
const PANES = ["sidebar", "side-column", "secondary-view-pane", "task-panel"];
const NAMED_KEYS = new Set([
  "Escape",
  "Enter",
  "Tab",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  "Delete",
  "Backspace",
]);
/** Keys recorded while typing in a field: the ones that act rather than type. */
const FIELD_KEYS = new Set(["Escape", "Enter", "Tab"]);
/** Keys that scroll the page when no text field has focus. */
const SCROLL_KEYS = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "]);
const MODIFIER_KEYS = new Set(["Meta", "Control", "Alt", "Shift", "CapsLock", "Fn"]);

interface Recorder {
  client: string;
  events: SequencedUiLogEvent[];
  context: UiContextEvent | null;
  /** Settles a pending press or key at once, so a moment includes it. */
  settleNow: () => void;
  stop: () => void;
}

let recorder: Recorder | null = null;
let pausedReason: string | null = null;
let lastSave: { at: number; error?: string } | null = null;
const listeners = new Set<() => void>();

/** Keeps the UI log recording while the user has it on in Settings; mount once, in the app root. */
export function useUiLogRecorder(): void {
  const enabled = useStore((state) => state.diagnostics.uiLog);
  useEffect(() => (enabled ? startUiLog() : undefined), [enabled]);
}

/** Whether this page is recording, for the indicator and the Mark moment control. */
export function useUiLogRecording(): boolean {
  return useSyncExternalStore(subscribe, () => recorder !== null);
}

/** Why the recorder stopped itself, if it did, and the last upload's outcome. */
export function useUiLogStatus(): { paused: string | null; lastSave: typeof lastSave } {
  const paused = useSyncExternalStore(subscribe, () => pausedReason);
  const save = useSyncExternalStore(subscribe, () => lastSave);
  return { paused, lastSave: save };
}

/** The last `windowMs` of steps with their geometry, for a marked moment; null while off. */
export function freezeUiLog(windowMs = UI_MOMENT_WINDOW_MS): {
  client: string;
  context: UiContextEvent | null;
  events: UiLogEvent[];
} | null {
  if (!recorder) return null;
  recorder.settleNow();
  const cutoff = Date.now() - windowMs;
  return {
    client: recorder.client,
    context: recorder.context,
    // Deltas are resolved against the earlier steps still in memory, so the moment reads alone.
    events: resolveUiLogEvents([...recorder.events].sort((a, b) => a.seq - b.seq))
      .filter((event) => event.t >= cutoff)
      .sort((a, b) => a.t - b.t || a.seq - b.seq)
      .map(({ seq: _seq, ...event }) => event as UiLogEvent),
  };
}

/** Starts recording, replacing any earlier recording; returns the function that stops it. */
export function startUiLog(win: Window = window): () => void {
  recorder?.stop();
  pausedReason = null;
  const doc = win.document;
  const client = randomId();
  const events: SequencedUiLogEvent[] = [];
  let sequence = 0;
  const cost = { ms: 0, calls: 0, max: 0, bytes: 0, since: Date.now() };
  let budget = { start: Date.now(), ms: 0 };
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const cleanups: Array<() => void> = [];

  const upload = new NumberedUpload<UiLogBatch>(
    (after) => ({ client, events: events.filter((event) => event.seq > after).slice(0, UI_LOG_BATCH_SIZE) }),
    (result) => {
      if (recorder !== current) return;
      lastSave = result;
      notify();
    },
    { url: "/api/ui-log/batches", label: "UI log", delayMs: UPLOAD_DELAY_MS, onSent: (bytes) => (cost.bytes += bytes) },
  );

  const record = (event: UiLogEvent) => {
    events.push({ ...event, seq: ++sequence } as SequencedUiLogEvent);
    const cutoff = event.t - MEMORY_MS;
    let drop = Math.max(0, events.length - MEMORY_EVENTS);
    while (drop < events.length && events[drop].t < cutoff) drop += 1;
    if (drop > 0) events.splice(0, drop);
    upload.schedule();
  };

  /** Runs a handler, counting its time against the budget; a failure is logged, never thrown into the page. */
  const timed =
    <A extends unknown[]>(handler: (...args: A) => void) =>
    (...args: A) => {
      if (recorder !== current) return;
      const start = performance.now();
      try {
        handler(...args);
      } catch (error) {
        console.warn("[ui-log] Recording failed:", error);
      }
      const ms = performance.now() - start;
      cost.ms += ms;
      cost.calls += 1;
      cost.max = Math.max(cost.max, ms);
      const now = Date.now();
      if (now - budget.start > 60_000) budget = { start: now, ms: 0 };
      budget.ms += ms;
      if (budget.ms > BUDGET_MS_PER_MINUTE) {
        console.warn(`[ui-log] Stopped: recording took ${Math.round(budget.ms)} ms within a minute.`);
        current.stop();
        pausedReason = `Stopped itself: recording took ${Math.round(budget.ms)} ms of one minute. It starts again on the next page load.`;
        notify();
      }
    };
  const later = (ms: number, handler: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      timed(handler)();
    }, ms);
    timers.add(timer);
    return timer;
  };
  const cancel = (timer: ReturnType<typeof setTimeout> | null) => {
    if (!timer) return;
    clearTimeout(timer);
    timers.delete(timer);
  };
  const listen = <K extends string>(
    target: EventTarget,
    type: K,
    handler: (event: Event) => void,
    options: AddEventListenerOptions = { capture: true, passive: true },
  ) => {
    const wrapped = timed(handler);
    target.addEventListener(type, wrapped, options);
    cleanups.push(() => target.removeEventListener(type, wrapped, options));
  };

  // What the user did last, to attribute navigation, popups closing and focus moves to it.
  let lastInput: { kind: "press" | "key" | "scroll" | "blur"; t: number; control?: UiControl; key?: string } | null =
    null;
  let pointerType: "touch" | "mouse" | undefined;
  let mutations = 0;
  /** When a wheel, touch move or scrolling key last moved something. */
  let scrollInputAt = 0;
  let pointerHeld: Element | null = null;
  /** Where each scrolled element last stood. */
  const positions = new WeakMap<Element, number>();

  // ---- Context ----
  let contextSignature = "";
  const sampleContext = () => {
    const context = describeContext(win, pointerType);
    const { t: _t, ...rest } = context;
    const signature = JSON.stringify(rest);
    if (signature === contextSignature) return;
    contextSignature = signature;
    current.context = context;
    record(context);
  };

  // ---- Popups (menus, dialogs, tooltips) ----
  const openPopups = new Map<Element, { kind: UiPopupEvent["kind"]; name: string; since: number; chose: boolean }>();
  let popupOpens = 0;
  let popupCloses = 0;
  let popupTimer: ReturnType<typeof setTimeout> | null = null;
  const scanPopups = () => {
    cancel(popupTimer);
    popupTimer = null;
    const now = Date.now();
    const found = new Set<Element>();
    for (const element of doc.querySelectorAll(POPUP_SELECTOR)) {
      if (element.getClientRects().length === 0) continue;
      found.add(element);
      if (openPopups.has(element)) continue;
      const popup = { kind: popupKind(element), name: popupName(element), since: now, chose: false };
      openPopups.set(element, popup);
      popupOpens += 1;
      record({ k: "popup", t: now, kind: popup.kind, name: popup.name, open: true });
    }
    let listsChanged = found.size > 0;
    for (const [element, popup] of openPopups) {
      if (found.has(element)) continue;
      openPopups.delete(element);
      popupCloses += 1;
      listsChanged = true;
      const cause = lastInput && now - lastInput.t < CAUSE_WINDOW_MS + POPUP_SCAN_MS ? lastInput.kind : "self";
      record({
        k: "popup",
        t: now,
        kind: popup.kind,
        name: popup.name,
        open: false,
        reason: cause,
        chose: popup.chose,
        ms: now - popup.since,
      });
    }
    if (listsChanged) sampleOffers();
  };
  const observer = new MutationObserver(
    timed((records: MutationRecord[]) => {
      mutations += records.length;
      popupTimer ??= later(POPUP_SCAN_MS, scanPopups);
    }),
  );

  // ---- Offers: what self-describing lists showed ----
  /** Each list's items as last recorded, the time of that record, and when its whole list was last sent. */
  const offers = new Map<string, { items: OfferItem[]; threads: Array<string | null>; t: number; fullAt: number }>();
  const shownLists = new Set<string>();
  /** Things the user opened or acted in (threads, items, quests), with when: a list moving them up is their doing. */
  const touched = new Map<string, number>();
  const touch = (...ids: Array<string | null | undefined>) => {
    const now = Date.now();
    for (const id of ids) if (id) touched.set(id, now);
  };
  const sampleOffers = () => {
    const now = Date.now();
    const shown = new Set<string>();
    for (const list of doc.querySelectorAll(`[${UI_LIST_ATTRIBUTE}]`)) {
      const name = list.getAttribute(UI_LIST_ATTRIBUTE) ?? "";
      if (!UI_LOG_CONTROL_PATTERN.test(name) || list.getClientRects().length === 0) continue;
      shown.add(name);
      const elements = listItems(list);
      const items = elements.slice(0, 200).map(describeOfferItem);
      const threads = elements.slice(0, 200).map(threadOf);
      const previous = offers.get(name);
      const unchanged = previous && sameItems(previous.items, items);
      // A list that shows what it showed when last recorded is recorded again only when it reappears.
      if (unchanged && shownLists.has(name)) continue;
      const moved = previous && !unchanged ? movedUp(previous, items) : null;
      // The same items in another order, none of them moved up by something the user did since the
      // list was last recorded (opening a thread moves it up the recency order): it moved under them.
      if (
        moved &&
        moved.up.length &&
        !moved.up.some((index) => wasTouched(items[index], threads[index], previous!.t))
      ) {
        record({ k: "shift", t: now, what: "reorder", list: name, amount: moved.changed });
      }
      const visible = visibleRange(list, elements, win);
      const full = !previous || now - previous.fullAt >= UI_LOG_FULL_EVERY_MS;
      const changes = !full && !unchanged ? offerChanges(previous.items, items) : [];
      // Only what changed since this page last recorded the list, unless that is most of it.
      const whole = full || changes.length > items.length / 2;
      record({
        k: "offer",
        t: now,
        list: name,
        ...(unchanged && !full ? { same: true } : whole ? { items } : { changes }),
        ...(visible ? { visible } : {}),
        total: elements.length,
        g: { box: boxOf(list) },
      });
      offers.set(name, { items, threads, t: now, fullAt: whole ? now : previous!.fullAt });
    }
    shownLists.clear();
    for (const name of shown) shownLists.add(name);
  };
  const wasTouched = (item: OfferItem, thread: string | null, since: number) =>
    [item.item, thread].some((id) => id !== undefined && id !== null && (touched.get(id) ?? 0) >= since);

  // ---- View: which named controls are on screen ----
  let view: string[] = [];
  let fullViewAt = 0;
  const sampleView = () => {
    const names = new Set<string>();
    const width = win.innerWidth;
    const height = win.innerHeight;
    // Every pressable element on screen, named as a press on it would be, so "on screen" and
    // "pressed" always count the same names.
    for (const element of doc.querySelectorAll(PRESSABLE_SELECTOR)) {
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0 || rect.bottom <= 0 || rect.right <= 0) continue;
      if (rect.top >= height || rect.left >= width) continue;
      if (element.closest(`[${UI_LOG_IGNORE_ATTRIBUTE}]`)) continue;
      names.add(controlKind(controlName(element)));
      if (names.size >= 400) break;
    }
    const controls = [...names].sort();
    if (controls.join(",") === view.join(",")) return;
    const now = Date.now();
    // Usually only what changed; the whole set at the start and every few minutes.
    if (now - fullViewAt >= UI_LOG_FULL_EVERY_MS) {
      fullViewAt = now;
      record({ k: "view", t: now, controls });
    } else {
      const add = controls.filter((name) => !view.includes(name));
      const drop = view.filter((name) => !names.has(name));
      record({ k: "view", t: now, ...(add.length ? { add } : {}), ...(drop.length ? { drop } : {}) });
    }
    view = controls;
  };

  // ---- Navigation ----
  let lastDestination = "";
  /** The thread on screen: what a press or key there (sending a message) can move up a list. */
  const currentThread = () => (lastDestination ? (JSON.parse(lastDestination) as UiDestination).thread : undefined);
  let backAt = 0;
  let traversed = false;
  const checkNavigation = () => {
    const hash = getHashLocationSnapshot();
    const to = describeDestination(hash);
    const signature = JSON.stringify(to);
    if (signature === lastDestination) return;
    const first = lastDestination === "";
    lastDestination = signature;
    if (first) return;
    const now = Date.now();
    const recent = lastInput && now - lastInput.t < CAUSE_WINDOW_MS ? lastInput : null;
    // Setting the hash fires popstate too, so popstate means back or forward only when nothing the
    // user pressed explains it (or the Navigation API says it was a history step).
    const via =
      now - backAt < 300 && (traversed || !(recent?.kind === "press" || recent?.kind === "key"))
        ? "back"
        : recent?.kind === "press"
          ? "press"
          : recent?.kind === "key"
            ? "key"
            : "other";
    traversed = false;
    touch(to.thread, to.quest);
    record({
      k: "nav",
      t: now,
      to,
      via,
      ...(via === "press" && recent?.control ? { control: recent.control } : {}),
      ...(via === "key" && recent?.key ? { key: recent.key } : {}),
    });
    if (via === "back" || via === "other") later(SETTLE_MS, settleScreen);
  };

  /** After the screen changed: what it offers now. */
  const settleScreen = () => {
    scanPopups();
    sampleContext();
    sampleOffers();
    sampleView();
  };

  // ---- Presses and keys ----
  type Pending = {
    event: Omit<UiPressEvent, "result"> | Omit<UiKeyEvent, "result">;
    clicked: boolean;
    hash: string;
    active: Element | null;
    opens: number;
    closes: number;
    mutations: number;
    timer: ReturnType<typeof setTimeout> | null;
  };
  let pending: Pending | null = null;
  const settle = () => {
    const done = pending;
    if (!done) return;
    pending = null;
    cancel(done.timer);
    scanPopups();
    checkNavigation();
    const active = doc.activeElement;
    const result: UiResult =
      getHashLocationSnapshot() !== done.hash
        ? "nav"
        : popupOpens > done.opens
          ? "popup"
          : popupCloses > done.closes
            ? "close"
            : active !== done.active && active !== doc.body
              ? "focus"
              : mutations > done.mutations
                ? "change"
                : "none";
    const event = { ...done.event, result } as UiPressEvent | UiKeyEvent;
    if (event.k === "press" && !done.clicked) event.noClick = true;
    record(event);
    sampleContext();
    sampleOffers();
    sampleView();
  };
  /** Starts judging an input; a press settles once released, a key after `settleMs`. */
  const begin = (event: Pending["event"], settleMs: number) => {
    if (pending) settle();
    pending = {
      event,
      clicked: false,
      hash: getHashLocationSnapshot(),
      active: doc.activeElement,
      opens: popupOpens,
      closes: popupCloses,
      mutations,
      // A press that never comes up (dragged out of the window) still settles.
      timer: later(settleMs, settle),
    };
  };

  listen(win, "pointerdown", (raw) => {
    const event = raw as PointerEvent;
    // A scroll while the pointer is held inside the scrolled element (a scrollbar or selection drag) is the user's.
    pointerHeld = elementOf(event.target);
    const down = describeControl(event.target);
    if (!down) return;
    const type = event.pointerType === "touch" ? "touch" : "mouse";
    if (type !== pointerType) {
      pointerType = type;
      sampleContext();
    }
    // Before the press acts: did a list change while the user was only looking?
    sampleOffers();
    touch(down.thread, down.item, down.quest, currentThread());
    for (const [element, popup] of openPopups) if (element.contains(event.target as Node)) popup.chose = true;
    const named = namedElement(event.target);
    const box = named ? boxOf(named) : undefined;
    const at: [number, number] | undefined =
      box && box[2] > 0 && box[3] > 0
        ? [fraction((event.clientX - box[0]) / box[2]), fraction((event.clientY - box[1]) / box[3])]
        : undefined;
    const now = Date.now();
    lastInput = { kind: "press", t: now, control: down };
    begin(
      {
        k: "press",
        t: now,
        input: event.pointerType === "pen" ? "pen" : type,
        down,
        hold: 0,
        ...(box ? { g: { box, ...(at ? { at } : {}) } } : {}),
      },
      5000,
    );
  });
  listen(win, "pointerup", (raw) => {
    const event = raw as PointerEvent;
    pointerHeld = null;
    if (!pending || pending.event.k !== "press") return;
    const press = pending.event as Omit<UiPressEvent, "result">;
    press.hold = Date.now() - press.t;
    // Touch pointers stay captured by the element pressed, so ask what is under the finger now.
    const up = describeControl(doc.elementFromPoint(event.clientX, event.clientY));
    if (up && !sameControl(up, press.down)) press.up = up;
    cancel(pending.timer);
    pending.timer = later(SETTLE_MS, settle);
  });
  listen(win, "pointercancel", () => {
    pointerHeld = null;
    if (!pending) return;
    cancel(pending.timer);
    pending.timer = later(SETTLE_MS, settle);
  });
  listen(win, "click", (event) => {
    if (!pending || pending.event.k !== "press") return;
    pending.clicked = true;
    const press = pending.event as Omit<UiPressEvent, "result">;
    const action = describeControl(event.target);
    if (action && !sameControl(action, press.down)) press.action = action;
  });
  listen(win, "keydown", (raw) => {
    const event = raw as KeyboardEvent;
    if (SCROLL_KEYS.has(event.key) && !isTextField(event.target)) scrollInputAt = Date.now();
    const key = describeKey(event);
    if (!key) return;
    const target = describeControl(event.target) ?? { id: "page" };
    const now = Date.now();
    lastInput = { kind: "key", t: now, control: target, key };
    touch(target.thread, target.item, currentThread());
    begin({ k: "key", t: now, key, target }, SETTLE_MS);
  });
  listen(
    win,
    "blur",
    (event) => {
      if (event.target === win) lastInput = { kind: "blur", t: Date.now() };
    },
    { capture: true, passive: true },
  );
  listen(win, "popstate", () => {
    backAt = Date.now();
  });
  const navigation = (win as Window & { navigation?: EventTarget }).navigation;
  if (navigation)
    listen(navigation, "navigate", (event) => {
      if ((event as Event & { navigationType?: string }).navigationType === "traverse") {
        traversed = true;
        backAt = Date.now();
      }
    });

  // Focus moved without the user doing anything (something took it).
  listen(doc, "focusin", (event) => {
    if (lastInput && Date.now() - lastInput.t < CAUSE_WINDOW_MS) return;
    const control = describeControl(event.target);
    if (control) record({ k: "shift", t: Date.now(), what: "focus-moved", control });
  });

  // ---- Scrolling ----
  const bursts = new Map<
    Element,
    {
      start: number;
      top: number;
      distance: number;
      dir: number;
      reversals: number;
      ups: boolean;
      downs: boolean;
      /** A wheel, touch, scrolling key or held pointer drove it; otherwise the page scrolled itself. */
      user: boolean;
      /** The press or key the page's own scroll answered. */
      cause?: UiControl;
      timer: ReturnType<typeof setTimeout> | null;
    }
  >();
  const onScrollInput = () => {
    scrollInputAt = Date.now();
  };
  listen(win, "wheel", onScrollInput);
  listen(win, "touchmove", onScrollInput);
  const endBurst = (element: Element) => {
    const burst = bursts.get(element);
    bursts.delete(element);
    if (!burst || burst.distance < 24) return;
    const page = element === doc.scrollingElement || element === doc.documentElement;
    const height = page ? win.innerHeight : element.clientHeight || 1;
    const rect = page
      ? { left: 0, top: 0, width: win.innerWidth, bottom: win.innerHeight }
      : element.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const first = describeAnchor(contentAt(doc, element, page, x, Math.max(0, rect.top) + 12));
    const last = describeAnchor(contentAt(doc, element, page, x, Math.min(win.innerHeight, rect.bottom) - 12));
    const container = page ? { id: "page" } : (describeControl(element) ?? { id: "element" });
    const now = Date.now();
    record({
      k: "scroll",
      t: burst.start,
      container,
      screens: Math.round((burst.distance / height) * 10) / 10,
      reversals: burst.reversals,
      dir: burst.ups && burst.downs ? "both" : burst.ups ? "up" : "down",
      ms: now - burst.start,
      ...(first ? { first } : {}),
      ...(last ? { last } : {}),
      ...(burst.user ? {} : { auto: true }),
      // The page scrolled itself in answer to a press or key (a jump to a message, a thread opening).
      ...(!burst.user && burst.cause ? { cause: burst.cause } : {}),
    });
    if (burst.user) lastInput = { kind: "scroll", t: now };
    sampleOffers();
    sampleView();
  };
  listen(doc, "scroll", (event) => {
    const element = event.target === doc ? (doc.scrollingElement ?? doc.documentElement) : elementOf(event.target);
    if (!element) return;
    const top = element.scrollTop;
    let burst = bursts.get(element);
    if (!burst) {
      burst = {
        start: Date.now(),
        // A scroll event comes after the move, so a burst starts where the element last stood.
        top: positions.get(element) ?? top,
        distance: 0,
        dir: 0,
        reversals: 0,
        ups: false,
        downs: false,
        user: false,
        timer: null,
      };
      bursts.set(element, burst);
    }
    const now = Date.now();
    // Only a wheel, a touch, a scrolling key or a held pointer in the element scrolls by hand; a
    // scroll right after a click is the page answering it (a thread opening, a jump to a message).
    if (now - scrollInputAt < 500 || (pointerHeld && (element.contains(pointerHeld) || element === pointerHeld)))
      burst.user = true;
    else if (!burst.cause && lastInput?.control && (lastInput.kind === "press" || lastInput.kind === "key"))
      if (now - lastInput.t < CAUSE_WINDOW_MS) burst.cause = lastInput.control;
    const delta = top - burst.top;
    if (delta !== 0) {
      const dir = Math.sign(delta);
      if (burst.dir && dir !== burst.dir) burst.reversals += 1;
      burst.dir = dir;
      if (dir < 0) burst.ups = true;
      else burst.downs = true;
      burst.distance += Math.abs(delta);
      burst.top = top;
    }
    positions.set(element, top);
    cancel(burst.timer);
    burst.timer = later(SCROLL_IDLE_MS, () => endBurst(element));
  });

  // ---- Layout and window ----
  let resizeTimer: ReturnType<typeof setTimeout> | null = null;
  const onResize = () => {
    cancel(resizeTimer);
    resizeTimer = later(500, sampleContext);
  };
  listen(win, "resize", onResize);
  if (win.visualViewport) listen(win.visualViewport, "resize", onResize);
  cleanups.push(useStore.subscribe((state, previous) => state.darkMode !== previous.darkMode && onResize()));
  const onHidden = () => {
    if (doc.visibilityState !== "hidden") return;
    settle();
    upload.flush(true);
  };
  listen(doc, "visibilitychange", onHidden);
  listen(win, "pagehide", () => {
    settle();
    upload.flush(true);
  });
  cleanups.push(subscribeHashLocation(timed(checkNavigation)));
  for (const [type, handle] of [
    [
      "longtask",
      (entry: PerformanceEntry) =>
        entry.duration >= LONG_TASK_MS &&
        record({ k: "slow", t: Date.now(), what: "longtask", ms: Math.round(entry.duration) }),
    ],
    [
      "layout-shift",
      (entry: PerformanceEntry) => {
        const shift = entry as PerformanceEntry & {
          value?: number;
          hadRecentInput?: boolean;
          sources?: Array<{ node?: Node }>;
        };
        if (shift.hadRecentInput || (shift.value ?? 0) < 0.05) return;
        const control = describeControl(shift.sources?.[0]?.node ?? null);
        record({
          k: "shift",
          t: Date.now(),
          what: "layout",
          amount: Math.round((shift.value ?? 0) * 1000),
          ...(control ? { control } : {}),
        });
      },
    ],
  ] as const) {
    if (typeof PerformanceObserver === "undefined" || !PerformanceObserver.supportedEntryTypes?.includes(type))
      continue;
    const performanceObserver = new PerformanceObserver(
      timed((list: PerformanceObserverEntryList) => list.getEntries().forEach(handle)),
    );
    performanceObserver.observe({ type, buffered: false });
    cleanups.push(() => performanceObserver.disconnect());
  }
  const costTimer = setInterval(() => {
    if (!cost.calls && !cost.bytes) return;
    const now = Date.now();
    record({
      k: "cost",
      t: now,
      ms: Math.round(cost.ms * 10) / 10,
      calls: cost.calls,
      max: Math.round(cost.max * 10) / 10,
      bytes: cost.bytes,
      span: now - cost.since,
    });
    Object.assign(cost, { ms: 0, calls: 0, max: 0, bytes: 0, since: now });
  }, COST_REPORT_MS);
  cleanups.push(() => clearInterval(costTimer));

  const current: Recorder = {
    client,
    events,
    context: null,
    settleNow: () => settle(),
    stop: () => {
      for (const cleanup of cleanups.splice(0)) cleanup();
      observer.disconnect();
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      upload.stop();
      setUiLogSink(null);
      if (recorder === current) {
        recorder = null;
        notify();
      }
    },
  };
  recorder = current;
  lastSave = null;
  setUiLogSink((event) => recorder === current && record(event));
  observer.observe(doc.body, { childList: true, subtree: true });
  lastDestination = JSON.stringify(describeDestination(getHashLocationSnapshot()));
  timed(() => {
    sampleContext();
    record({ k: "nav", t: Date.now(), to: JSON.parse(lastDestination) as UiDestination, via: "other" });
  })();
  later(1000, settleScreen);
  notify();
  return current.stop;
}

/** The device, window and layout now. */
export function describeContext(win: Window, input?: "touch" | "mouse"): UiContextEvent {
  // A phone or tablet: a finger is the main pointer, or the browser says it is a mobile device.
  const coarse =
    (win.matchMedia?.("(pointer: coarse)").matches ?? false) ||
    win.navigator.maxTouchPoints > 0 ||
    /iPhone|iPad|Android/.test(win.navigator.userAgent);
  const shortSide = Math.min(win.screen?.width ?? win.innerWidth, win.screen?.height ?? win.innerHeight);
  const panes: Record<string, number> = {};
  for (const pane of PANES) {
    const element = win.document.querySelector(`[data-testid="${pane}"]`);
    const width = element?.getBoundingClientRect().width ?? 0;
    if (width > 0) panes[pane] = Math.round(width);
  }
  const viewport = win.visualViewport;
  const keyboard = viewport ? Math.round(win.innerHeight - viewport.height - viewport.offsetTop) : 0;
  const build = getBuildCompatibilitySnapshot().frontendBuildId?.toLowerCase();
  const standalone =
    (win.matchMedia?.("(display-mode: standalone)").matches ?? false) ||
    (win.navigator as Navigator & { standalone?: boolean }).standalone === true;
  return {
    k: "ctx",
    t: Date.now(),
    device: coarse ? (shortSide < 600 ? "phone" : "tablet") : "desktop",
    ...(input ? { input } : {}),
    vw: Math.round(win.innerWidth),
    vh: Math.round(win.innerHeight),
    dpr: Math.round((win.devicePixelRatio || 1) * 100) / 100,
    theme: useStore.getState().darkMode ? "dark" : "light",
    app: standalone ? "standalone" : "tab",
    ...(build && UI_LOG_CONTROL_PATTERN.test(build) ? { build } : {}),
    ...(Object.keys(panes).length ? { panes } : {}),
    ...(keyboard > 80 ? { keyboard } : {}),
  };
}

/** Where a hash goes, by page, conversation, thread, view and quest; anything that is not an ID is left out. */
export function describeDestination(hash: string): UiDestination {
  const route = parseHash(hash);
  const to: UiDestination = { page: route.page };
  if (route.page === "session" && UI_LOG_ID_PATTERN.test(route.sessionId)) to.session = route.sessionId;
  const thread = threadRouteFromHash(hash).threadKey;
  if (thread && UI_LOG_ID_PATTERN.test(thread)) to.thread = thread;
  const view = secondaryPageFromHash(hash);
  if (view && view !== route.page && UI_LOG_CONTROL_PATTERN.test(view)) to.view = view;
  const quest = questIdFromHash(hash);
  if (quest && UI_LOG_ID_PATTERN.test(quest)) to.quest = quest;
  return to;
}

/**
 * A key by name, only when it acts rather than types: combinations with Cmd/Ctrl (or Alt outside
 * text fields) and named keys such as Escape or the arrows. Characters are never recorded; in a
 * text field only Escape, Enter and Tab are.
 */
export function describeKey(event: KeyboardEvent): string | null {
  if (event.repeat || MODIFIER_KEYS.has(event.key)) return null;
  const field = isTextField(event.target);
  const command = event.metaKey || event.ctrlKey;
  if (!command) {
    if (field && (event.altKey || !FIELD_KEYS.has(event.key))) return null;
    if (!event.altKey && !NAMED_KEYS.has(event.key)) return null;
  }
  const code = event.code ?? "";
  const base = code.startsWith("Key")
    ? code.slice(3).toLowerCase()
    : code.startsWith("Digit")
      ? code.slice(5)
      : NAMED_KEYS.has(event.key)
        ? event.key
        : /^[A-Za-z0-9]{1,20}$/.test(code)
          ? code
          : null;
  if (!base) return null;
  const modifiers = [
    event.metaKey && "Meta",
    event.ctrlKey && "Ctrl",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
  ];
  return [...modifiers.filter(Boolean), base].join("+");
}

function isTextField(target: EventTarget | null): boolean {
  const element = elementOf(target);
  if (!element) return false;
  if (element instanceof HTMLTextAreaElement) return true;
  if (element instanceof HTMLInputElement)
    return !["button", "checkbox", "radio", "submit", "reset"].includes(element.type);
  return element instanceof HTMLElement && element.isContentEditable;
}

type OfferItem = NonNullable<UiOfferEvent["items"]>[number];

function describeOfferItem(element: Element): OfferItem {
  const id = element.getAttribute(UI_ITEM_ATTRIBUTE) ?? "";
  const kind = element.getAttribute(UI_KIND_ATTRIBUTE) ?? "";
  return {
    ...(UI_LOG_ID_PATTERN.test(id) ? { item: id } : {}),
    ...(UI_LOG_CONTROL_PATTERN.test(kind) ? { kind } : {}),
  };
}

/** The thread a list item stands for, when it names one (on itself or inside). */
function threadOf(element: Element): string | null {
  return (
    element.getAttribute("data-thread-key") ??
    element.querySelector("[data-thread-key]")?.getAttribute("data-thread-key") ??
    null
  );
}

function sameItems(a: readonly OfferItem[], b: readonly OfferItem[]): boolean {
  return (
    a.length === b.length && a.every((entry, index) => entry.item === b[index].item && entry.kind === b[index].kind)
  );
}

/** For the same items in a new order: the indexes (in `items`) of those that moved up, and how many changed place. */
function movedUp(
  previous: { items: readonly OfferItem[] },
  items: readonly OfferItem[],
): { up: number[]; changed: number } | null {
  const before = previous.items.map((entry) => entry.item ?? "?");
  const after = items.map((entry) => entry.item ?? "?");
  if (before.length !== after.length || [...before].sort().join(",") !== [...after].sort().join(",")) return null;
  const oldIndex = new Map(before.map((id, index) => [id, index]));
  const up: number[] = [];
  let changed = 0;
  after.forEach((id, index) => {
    const was = oldIndex.get(id) ?? index;
    if (was !== index) changed += 1;
    if (was > index) up.push(index);
  });
  return changed ? { up, changed } : null;
}

/** The entries that differ from the list as last recorded (`UiOfferEvent.changes`). */
function offerChanges(
  previous: readonly OfferItem[],
  items: readonly OfferItem[],
): NonNullable<UiOfferEvent["changes"]> {
  const changes: NonNullable<UiOfferEvent["changes"]> = [];
  items.forEach((entry, at) => {
    const was = previous[at];
    if (!was || was.item !== entry.item || was.kind !== entry.kind) changes.push({ at, ...entry });
  });
  return changes;
}

/**
 * What is shown at a point of a scrolled element: the topmost thing there that belongs to it, so a
 * menu or popover open above the feed is not taken for the feed's content.
 */
function contentAt(doc: Document, scrolled: Element, page: boolean, x: number, y: number): Element | null {
  const stack = doc.elementsFromPoint?.(x, y) ?? [doc.elementFromPoint(x, y)].filter((entry) => entry !== null);
  return stack.find((entry) => page || scrolled.contains(entry)) ?? null;
}

/** What sits at a scroll container's edge: kept only when it is a message or list item, not a bare element. */
function describeAnchor(element: Element | null): UiControl | null {
  const control = describeControl(element);
  if (!control) return null;
  return control.message || control.item || control.quest || control.notification ? control : null;
}

function popupKind(element: Element): UiPopupEvent["kind"] {
  const role = element.getAttribute("role");
  if (role === "menu" || role === "listbox" || role === "tooltip") return role;
  if (role === "dialog" || role === "alertdialog") return "dialog";
  return "popup";
}

function popupName(element: Element): string {
  const own = element.getAttribute("data-testid");
  if (own && UI_LOG_CONTROL_PATTERN.test(own)) return own;
  const inner = element.querySelector("[data-testid]")?.getAttribute("data-testid");
  if (inner && UI_LOG_CONTROL_PATTERN.test(inner)) return inner;
  return describeControl(element)?.id ?? "popup";
}

/** First and last item in view, by index; null when none is. */
function visibleRange(list: Element, items: Element[], win: Window): [number, number] | undefined {
  const clip = list.getBoundingClientRect();
  const top = Math.max(0, clip.top);
  const bottom = Math.min(win.innerHeight, clip.bottom);
  let first = -1;
  let last = -1;
  items.forEach((item, index) => {
    const rect = item.getBoundingClientRect();
    if (rect.height <= 0 || rect.bottom <= top || rect.top >= bottom) return;
    if (first < 0) first = index;
    last = index;
  });
  return first < 0 ? undefined : [first, last];
}

function fraction(value: number): number {
  return Math.round(Math.min(1, Math.max(0, value)) * 100) / 100;
}

function randomId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) =>
      (Number(c) ^ ((Math.random() * 16) >> (Number(c) / 4))).toString(16),
    )
  );
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify(): void {
  for (const listener of listeners) listener();
}
