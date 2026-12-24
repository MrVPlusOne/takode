import {
  UI_LOG_CONTROL_PATTERN,
  UI_LOG_ID_PATTERN,
  controlKind,
  type UiControl,
  type UiFlickerEvent,
} from "../../shared/ui-log.js";
import { UI_ITEM_ATTRIBUTE, UI_LIST_ATTRIBUTE, UI_LOG_IGNORE_ATTRIBUTE, boxOf } from "./ui-log-describe.js";

/**
 * Flicker for the UI log (`ui-log-recorder.ts`): something on screen goes away and is back within
 * about two seconds without the user doing anything, such as a message that vanishes behind a loading
 * state and returns.
 *
 * It follows the things the page names: messages, list items, questions, and elements with a
 * `data-testid` that sit in none of those. The browser's IntersectionObserver says when each enters
 * or leaves the screen, whatever the way (removed, hidden, pushed out), once per painted frame and
 * without a layout read here. A thing is known by its ID, not its element, so React putting a new
 * element in the old one's place within a frame, which nobody sees, is no flicker.
 *
 * A conversation or a list as a whole is followed too ("does it show anything?"), because its content
 * can come back under other IDs: a message the user just sent changes its ID once the server has it.
 */

/** Back within this long counts. */
const RETURN_MS = 2000;
/** A whole conversation or list that emptied and filled again is worth knowing for longer: it was loading. */
const RETURN_WHOLE_MS = 10_000;
/** Shown for less than this, nobody was looking at it yet. */
const MIN_SHOWN_MS = 100;
/** A scroll or drag by the user this soon before something left moved it away. */
const USER_MOVE_MS = 300;
/** The step before a flicker is named when it was at most this long ago. */
const AFTER_MS = 10_000;
/** The screen's size changed this soon before something was pushed out of view: that pushed it. */
const RESIZE_MS = 1000;
/** A loading state that came this soon before something left took its place. */
const LOADING_MS = 250;
/** A page with more things than this is not followed further. */
const MAX_THINGS = 3000;
const MAX_WITH = 8;

const THING_SELECTOR = `[data-message-id],[${UI_ITEM_ATTRIBUTE}],[data-notification-id],[data-testid]`;
/** A named element in one of these belongs to it, or comes and goes by design (popups, hover cards, dictation's text swap). */
const HOLDER_SELECTOR = `[data-testid="voice-text-swap"],[data-message-id],[${UI_ITEM_ATTRIBUTE}],[data-notification-id],[role="menu"],[role="dialog"],[role="alertdialog"],[role="listbox"],[role="tooltip"],[data-ui-popup],[data-hover-preview],[${UI_LOG_IGNORE_ATTRIBUTE}]`;
/** A conversation, loading or not (`MessageFeed`). */
const CONVERSATION = "[data-ui-conversation]";
/** Marks what stands in for content while it loads: the placeholder, not every small spinner. */
export const UI_LOADING_ATTRIBUTE = "data-ui-loading";

type FlickerStep = NonNullable<UiFlickerEvent["after"]>;

export interface FlickerTrackerHost {
  win: Window;
  record: (event: UiFlickerEvent) => void;
  /** Runs a handler counted against the recorder's budget; returns the wrapped handler. */
  timed: <A extends unknown[]>(handler: (...args: A) => void) => (...args: A) => void;
  /** When the user last scrolled or dragged something themselves, momentum included. */
  userMovedAt: () => number;
}

export interface FlickerTracker {
  /** Elements joined or left the page. */
  onMutations: (records: readonly MutationRecord[]) => void;
  /** Something happened, by the user or not, so a flicker can say what it followed. */
  noteStep: (step: Omit<FlickerStep, "ms">) => void;
  /** The user went to another view: what the view before showed is not missed. */
  noteNavigation: () => void;
  stop: () => void;
}

interface Thing {
  control: UiControl;
  /** Itself, then the conversation or list it is part of. */
  keys: string[];
}

interface Presence {
  key: string;
  control: UiControl;
  whole: boolean;
  /** Elements on screen that show it. */
  elements: Set<Element>;
  shownAt: number;
  /** The user's navigations when something last entered it: content of the view before is not missed. */
  navigations: number;
  element: Element;
  gone: Departure | null;
}

/** What left the screen, as it was then. */
interface Leaver {
  presence: Presence;
  control: UiControl;
  how: UiFlickerEvent["how"];
}

/** Things that left the screen in the same frame. */
interface Departure {
  at: number;
  navigations: number;
  loading: boolean;
  after: FlickerStep | undefined;
  out: Map<Presence, Leaver>;
  back: Array<Leaver & { ms: number }>;
  timer: ReturnType<typeof setTimeout> | null;
}

/** Starts following the page; null where the browser has no IntersectionObserver. */
export function trackFlicker(host: FlickerTrackerHost): FlickerTracker | null {
  const { win } = host;
  const doc = win.document;
  const Observer = (win as Window & typeof globalThis).IntersectionObserver;
  if (!Observer) return null;
  const things = new WeakMap<Element, Thing>();
  const presences = new Map<string, Presence>();
  const departures = new Set<Departure>();
  let followed = 0;
  let actedAt = 0;
  let resizedAt = 0;
  let navigations = 0;
  let step: (Omit<FlickerStep, "ms"> & { t: number }) | null = null;

  const follow = (element: Element) => {
    if (things.has(element) || followed >= MAX_THINGS) return;
    const thing = identify(element);
    if (!thing) return;
    things.set(element, thing);
    followed += 1;
    observer.observe(element);
  };
  const unfollow = (element: Element) => {
    if (!things.delete(element)) return;
    followed -= 1;
    observer.unobserve(element);
  };

  const onEntries = (entries: IntersectionObserverEntry[]) => {
    const touched = new Map<Presence, IntersectionObserverEntry>();
    // Arrivals first, so an element that took another's place within the frame leaves no gap.
    for (const entry of entries) {
      const thing = things.get(entry.target);
      if (!thing || !isShown(entry)) continue;
      thing.keys.forEach((key, index) => {
        let presence = presences.get(key);
        if (!presence) {
          presence = {
            key,
            control: index ? wholeControl(thing.control) : thing.control,
            whole: index > 0,
            elements: new Set(),
            shownAt: entry.time,
            navigations,
            element: entry.target,
            gone: null,
          };
          presences.set(key, presence);
        }
        if (presence.elements.size === 0 && !presence.gone) presence.shownAt = entry.time;
        presence.elements.add(entry.target);
        presence.element = entry.target;
        presence.control = index ? wholeControl(thing.control) : thing.control;
        presence.navigations = navigations;
        touched.set(presence, entry);
      });
    }
    for (const entry of entries) {
      if (entry.isIntersecting) continue;
      const thing = things.get(entry.target);
      if (!thing) continue;
      for (const key of thing.keys) {
        const presence = presences.get(key);
        if (presence?.elements.delete(entry.target)) touched.set(presence, entry);
      }
      if (!entry.target.isConnected) unfollow(entry.target);
    }
    let departure: Departure | null = null;
    for (const [presence, entry] of touched) {
      if (presence.elements.size === 0 && !presence.gone) {
        // Too brief to have been looked at, or the user went to another conversation: it is not missed.
        const seen = entry.time - presence.shownAt >= MIN_SHOWN_MS;
        if (!seen || (presence.navigations !== navigations && holdsConversation(presence))) {
          presences.delete(presence.key);
          continue;
        }
        departure ??= newDeparture(entry.time);
        departure.out.set(presence, { presence, control: presence.control, how: howGone(entry) });
        presence.gone = departure;
      } else if (presence.elements.size > 0 && presence.gone) {
        arrive(presence, presence.gone, entry.time);
      }
    }
    if (departure) departure.loading = loadingShown();
  };
  const observer = new Observer(host.timed(onEntries), { threshold: [0, 0.02, 0.1, 0.5] });

  const newDeparture = (at: number): Departure => {
    const { t = 0, ...recent } = step ?? {};
    const since = Math.max(0, Math.round(epoch(at) - t));
    const departure: Departure = {
      at,
      navigations,
      loading: false,
      after: step && since < AFTER_MS ? ({ ...recent, ms: since } as FlickerStep) : undefined,
      out: new Map(),
      back: [],
      timer: null,
    };
    departures.add(departure);
    wait(departure, RETURN_MS, () => {
      // Single things are past their time; a whole conversation or list may still be loading.
      for (const presence of departure.out.keys()) if (!presence.whole) giveUp(presence, departure);
      if (departure.out.size === 0) finish(departure);
      else wait(departure, RETURN_WHOLE_MS - RETURN_MS, () => finish(departure));
    });
    return departure;
  };
  const wait = (departure: Departure, ms: number, then: () => void) => {
    departure.timer = setTimeout(host.timed(then), ms);
  };
  const giveUp = (presence: Presence, departure: Departure) => {
    departure.out.delete(presence);
    presence.gone = null;
    if (presence.elements.size === 0) presences.delete(presence.key);
  };
  const finish = (departure: Departure) => {
    if (departure.timer) clearTimeout(departure.timer);
    departures.delete(departure);
    for (const presence of departure.out.keys()) giveUp(presence, departure);
    report(departure);
  };

  /** Something that had left is on screen again. */
  const arrive = (presence: Presence, departure: Departure, at: number) => {
    const leaver = departure.out.get(presence)!;
    departure.out.delete(presence);
    presence.gone = null;
    presence.shownAt = at;
    const ms = Math.round(at - departure.at);
    const left = epoch(departure.at);
    // The user did something meanwhile: what came back came back because of them.
    const byUser = actedAt > left || host.userMovedAt() > left - USER_MOVE_MS;
    const elsewhere = departure.navigations !== navigations && holdsConversation(presence);
    // The keyboard opening or closing, or the phone turning, pushes things out and back as it goes.
    const byResize = leaver.how === "moved" && resizedAt > left - RESIZE_MS;
    if (ms > 0 && !byUser && !elsewhere && !byResize) departure.back.push({ ...leaver, ms });
    if (departure.out.size === 0) finish(departure);
  };

  /** Records what left and came back together as one flicker, named by its largest part. */
  const report = (departure: Departure) => {
    const { back } = departure;
    const single = back.filter((entry) => !entry.presence.whole);
    const outer = single.filter(
      (entry) => !single.some((other) => other !== entry && other.presence.element.contains(entry.presence.element)),
    );
    const area = (entry: (typeof back)[number]) => {
      const [, , width, height] = boxOf(entry.presence.element);
      return width * height;
    };
    outer.sort((a, b) => area(b) - area(a));
    const main = back.find((entry) => entry.presence.whole) ?? outer[0];
    if (!main) return;
    const names = new Set(outer.filter((entry) => entry !== main).map((entry) => controlKind(entry.control.id)));
    names.delete(controlKind(main.control.id));
    host.record({
      k: "flicker",
      t: Math.round(epoch(departure.at)),
      // A loading state took the conversation's place, whatever part of it was named.
      what:
        departure.loading && main.presence.element.closest(CONVERSATION) ? wholeControl(main.control) : main.control,
      how: main.how,
      ms: main.ms,
      count: Math.max(1, single.length),
      ...(names.size ? { with: [...names].slice(0, MAX_WITH) } : {}),
      ...(departure.loading ? { loading: true } : {}),
      ...(departure.after ? { after: departure.after } : {}),
      g: { box: boxOf(main.presence.element) },
    });
  };

  /** Whether a loading state joined the page as something left: it stands in for it. */
  const loadingShown = () => loadingAt !== null && win.performance.now() - loadingAt < LOADING_MS;
  let loadingAt: number | null = null;

  const epoch = (time: number) => Date.now() - (win.performance.now() - time);
  const onAct = () => {
    actedAt = Date.now();
  };
  const options = { capture: true, passive: true };
  for (const type of ["pointerdown", "keydown"]) win.addEventListener(type, onAct, options);
  const onResize = () => {
    resizedAt = Date.now();
  };
  const resized = [win, win.visualViewport];
  for (const target of resized) target?.addEventListener("resize", onResize);
  const scan = (root: Element) => {
    if (root.matches(THING_SELECTOR)) follow(root);
    for (const element of root.querySelectorAll(THING_SELECTOR)) follow(element);
  };
  if (doc.body) scan(doc.body);

  return {
    onMutations: (records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (!(node instanceof Element) || !node.isConnected) continue;
          scan(node);
          const loading = `[${UI_LOADING_ATTRIBUTE}]`;
          if (node.matches(loading) || node.querySelector(loading)) loadingAt = win.performance.now();
        }
        for (const node of record.removedNodes) {
          if (!(node instanceof Element) || node.isConnected) continue;
          // What is on screen reports its leaving itself, then goes; the rest goes now.
          for (const element of [node, ...node.querySelectorAll(THING_SELECTOR)]) {
            const thing = things.get(element);
            if (thing && !thing.keys.some((key) => presences.get(key)?.elements.has(element))) unfollow(element);
          }
        }
      }
    },
    noteStep: (next) => {
      step = { ...next, t: Date.now() };
    },
    noteNavigation: () => {
      navigations += 1;
    },
    stop: () => {
      observer.disconnect();
      for (const type of ["pointerdown", "keydown"]) win.removeEventListener(type, onAct, options);
      for (const target of resized) target?.removeEventListener("resize", onResize);
      for (const departure of departures) if (departure.timer) clearTimeout(departure.timer);
      departures.clear();
      presences.clear();
    },
  };
}

/**
 * Whether it is a conversation (`data-ui-conversation`, loading or not), part of one or around one: that changes with the view, and the wait
 * for the new one is timed as a thread switch. The message box and the bars around it should stay.
 */
function holdsConversation({ whole, element }: Presence): boolean {
  return whole || element.closest(CONVERSATION) !== null || element.querySelector(CONVERSATION) !== null;
}

/** Enough of it is in view to be read: a sliver at an edge is not. */
function isShown(entry: IntersectionObserverEntry): boolean {
  const { width, height } = entry.intersectionRect;
  return entry.isIntersecting && width > 0 && height > 0 && height >= Math.min(24, entry.boundingClientRect.height / 2);
}

function howGone(entry: IntersectionObserverEntry): UiFlickerEvent["how"] {
  if (!entry.target.isConnected) return "removed";
  const { width, height } = entry.boundingClientRect;
  return width === 0 && height === 0 ? "hidden" : "moved";
}

/** What an element is, by its IDs alone, or null when it is part of something else that is followed. */
function identify(element: Element): Thing | null {
  const attribute = (name: string, pattern = UI_LOG_ID_PATTERN) => {
    const value = element.getAttribute(name);
    return value && pattern.test(value) ? value : undefined;
  };
  const message = attribute("data-message-id");
  const item = attribute(UI_ITEM_ATTRIBUTE);
  const notification = attribute("data-notification-id");
  const testId = attribute("data-testid", UI_LOG_CONTROL_PATTERN);
  if (!message && !item && !notification && !testId) return null;
  // A loading state is what stands in for the content; it is not missed itself.
  if (element.closest(`[${UI_LOG_IGNORE_ATTRIBUTE}],[${UI_LOADING_ATTRIBUTE}]`)) return null;
  if (!message && !item && !notification && element.closest(HOLDER_SELECTOR)) return null;

  const feedElement =
    element.closest("[data-feed-session-id]") ??
    element.closest(CONVERSATION)?.querySelector("[data-feed-session-id]") ??
    null;
  const feed = feedElement ? (feedElement.hasAttribute("data-feed-key") ? "side" : "main") : undefined;
  const session = valid(feedElement?.getAttribute("data-feed-session-id"));
  const thread = valid(feedElement?.getAttribute("data-feed-thread-key"));
  const place = {
    ...(session ? { session } : {}),
    ...(thread ? { thread } : {}),
    ...(feed ? { feed: feed as "main" | "side" } : {}),
  };
  if (message) {
    return {
      control: { id: "message", message, ...place },
      keys: [`message ${feed} ${message}`, ...(feed ? [`conversation ${feed}`] : [])],
    };
  }
  if (item) {
    const list = element.closest(`[${UI_LIST_ATTRIBUTE}]`)?.getAttribute(UI_LIST_ATTRIBUTE) ?? "";
    const named = UI_LOG_CONTROL_PATTERN.test(list) ? list : undefined;
    return {
      control: { id: testId ?? "item", item, ...(named ? { list: named } : {}) },
      keys: [`item ${named} ${item}`, ...(named ? [`list ${named}`] : [])],
    };
  }
  if (notification) {
    return {
      control: { id: testId ?? "question", notification, ...place },
      keys: [`question ${feed} ${notification}`],
    };
  }
  return { control: { id: testId!, ...place }, keys: [`${testId} ${feed}`] };
}

function valid(id: string | null | undefined): string | undefined {
  return id && UI_LOG_ID_PATTERN.test(id) ? id : undefined;
}

/** The conversation or list a message or item is part of. */
function wholeControl({ list, session, thread, feed }: UiControl): UiControl {
  if (list) return { id: list, list };
  return {
    id: "conversation",
    ...(session ? { session } : {}),
    ...(thread ? { thread } : {}),
    ...(feed ? { feed } : {}),
  };
}
