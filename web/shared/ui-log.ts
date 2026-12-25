/**
 * The UI log (Settings > Diagnostics): while the user has it on, every browser of theirs records how
 * they use Takode's UI, so agents can find UI problems and design from real use instead of only the
 * code and the user's descriptions. It runs all the time once on.
 *
 * The step log holds no text at all: controls are named by their `data-testid` and the IDs of the
 * thread, message, quest or notification they sit in, never by visible text, `aria-label` or
 * `title`. Both the page and the server accept only the fields below (an allowlist), so a field the
 * recorder never meant to send cannot be stored.
 *
 * A marked moment is the exception: the user asks for it, and it keeps a snapshot of the screen
 * including its text (the user's decision, Dec 18 2026: capture as much as possible for debugging).
 *
 * Agents read it with `takode ui log`, `takode ui stats` and `takode ui moment`.
 */

/** Steps without geometry are kept this long. */
export const UI_LOG_STEP_RETENTION_DAYS = 30;
/** Geometry (boxes and press positions) is kept this long: bugs need it, habits don't. */
export const UI_LOG_GEOMETRY_RETENTION_DAYS = 3;
/** Marked moments are kept this long. */
export const UI_LOG_MOMENT_RETENTION_DAYS = 30;
/** Everything together stays under this size; the oldest geometry, then steps, then moments go first. */
export const UI_LOG_MAX_BYTES = 200 * 1024 * 1024;
/** How far back a marked moment reaches. */
export const UI_MOMENT_WINDOW_MS = 2 * 60 * 1000;
/** Most events in one upload. */
export const UI_LOG_BATCH_SIZE = 200;
/** Most screen elements one moment keeps. */
export const UI_MOMENT_MAX_NODES = 4000;
/** Longest text kept per element of a moment. */
export const UI_MOMENT_MAX_TEXT = 500;

/** Thread, message and similar IDs: no spaces, bounded. */
export const UI_LOG_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,99}$/;
/**
 * Control names are `data-testid` values (lowercase, dashed) or a bare tag name; `*` replaces an
 * instance's ID in names counted by kind (`controlKind`), and `>` joins the named element around a
 * control that has no test id of its own to that control's tag (`composer-footer-toolbar>button`).
 */
export const UI_LOG_CONTROL_PATTERN = /^[a-z0-9*][a-z0-9_.:*>-]{0,79}$/;

/** Where a control sits: the IDs of the things around it that the page names in `data-*` attributes. */
export interface UiControl {
  /** The nearest `data-testid`, or the element's tag when nothing up the tree has one. */
  id: string;
  session?: string;
  thread?: string;
  message?: string;
  quest?: string;
  notification?: string;
  todo?: string;
  /** A list that describes itself (`data-ui-list`) and the item in it (`data-ui-item`), with its position. */
  list?: string;
  item?: string;
  index?: number;
  /** Inside a conversation: the main one on screen or one in the side column, so two show apart. */
  feed?: "main" | "side";
}

/** Boxes in CSS pixels, rounded: [x, y, width, height]. */
export type UiBox = [number, number, number, number];

/** Detailed geometry, kept only a few days. */
export interface UiGeometry {
  /** The control's box. */
  box?: UiBox;
  /** Where in the control the press landed, as fractions of its width and height. */
  at?: [number, number];
}

/** Where the user went. */
export interface UiDestination {
  page: string;
  session?: string;
  thread?: string;
  /** A secondary view or quest shown over it. */
  view?: string;
  quest?: string;
}

interface UiLogEventBase {
  /** When, in epoch milliseconds. */
  t: number;
  g?: UiGeometry;
}

/** The device and layout, recorded at start and when they change. */
export interface UiContextEvent extends UiLogEventBase {
  k: "ctx";
  device: "phone" | "tablet" | "desktop";
  /** Whether the last input was a finger or a mouse. */
  input?: "touch" | "mouse";
  vw: number;
  /** Negative at times: iOS 27 sizes the page wrongly once the phone was turned (`app-viewport.ts`). */
  vh: number;
  dpr: number;
  theme: "dark" | "light";
  /** The Home Screen app or a browser tab. */
  app: "standalone" | "tab";
  /** The frontend build. */
  build?: string;
  /** The browser and its version, such as `safari-27.3` (on an iPhone, the iOS version): some drawing bugs are the browser's. */
  browser?: string;
  /** Open panes by name, with their widths. */
  panes?: Record<string, number>;
  /** Height the on-screen keyboard takes, when open. */
  keyboard?: number;
  /** The visual viewport's height and offset from the top, when it is not the whole page. */
  visible?: [height: number, top: number];
  /** The app's height while Takode, not the browser, makes room for the keyboard. */
  room?: number;
}

/** A press: the control under the finger or mouse when it went down and when it came up, and what followed. */
export interface UiPressEvent extends UiLogEventBase {
  k: "press";
  input: "mouse" | "touch" | "pen";
  down: UiControl;
  /** Set when the release landed on another control: something moved under the finger. */
  up?: UiControl;
  /** The control Takode acted on (the click's target), when it differs from `down`. */
  action?: UiControl;
  /** No click followed (a drag, a scroll, or the control vanished). */
  noClick?: boolean;
  /** Milliseconds between press and release. */
  hold: number;
  /** What happened within about 400 ms: see `UiResult`. */
  result: UiResult;
}

/**
 * What a press or key led to: the page moved somewhere (nav), a popup opened or closed, focus
 * moved, the page changed otherwise (change), or nothing at all (none: the control did not answer).
 */
export type UiResult = "nav" | "popup" | "close" | "focus" | "change" | "none";

/** A key by name, only shortcuts and named keys (Escape, Enter, arrows), never characters. */
export interface UiKeyEvent extends UiLogEventBase {
  k: "key";
  key: string;
  target: UiControl;
  result: UiResult;
}

/** The page went somewhere, and how. */
export interface UiNavEvent extends UiLogEventBase {
  k: "nav";
  to: UiDestination;
  /** A press or key just before, browser back or forward, or something else (a link from outside, a notification, code). */
  via: "press" | "key" | "back" | "other";
  control?: UiControl;
  key?: string;
}

/** What a list or menu that describes itself offered: its items in order, and which were in view. */
export interface UiOfferEvent extends UiLogEventBase {
  k: "offer";
  list: string;
  /** The items in order; left out when `same` or `changes`. */
  items?: Array<{ item?: string; kind?: string }>;
  /** The same items in the same order as this page last recorded for the list. */
  same?: boolean;
  /**
   * The entries that differ from what this page last recorded for the list, by position; the list
   * then has `total` entries. A whole list is sent at least every few minutes.
   */
  changes?: Array<{ at: number; item?: string; kind?: string }>;
  /** First and last item index in view; absent when none were. */
  visible?: [number, number];
  /** More items than recorded. */
  total: number;
}

/**
 * A list shown in an order other than today's (the Needs attention lists with the assistant order
 * on): the lane of each item as shown, and the same items in today's order (by type), so the two
 * orders can be compared against what the user then chose. Recorded with the list's offers.
 */
export interface UiOrderEvent extends UiLogEventBase {
  k: "order";
  list: string;
  /** The items in the order shown, each with its lane. */
  shown: Array<{ item: string; lane: string }>;
  /** The same items in today's order. */
  byType: string[];
}

/** A change the user did not make: a list reordered, focus taken away, content shifted. */
export interface UiShiftEvent extends UiLogEventBase {
  k: "shift";
  what: "reorder" | "focus-moved" | "layout";
  list?: string;
  /** Reorder: how many items changed place. Layout: the browser's shift score times 1000. */
  amount?: number;
  /** Layout: what moved (the message it belongs to, when it is one), and by how many pixels down (negative: up). */
  control?: UiControl;
  dy?: number;
  /** Layout: how many elements moved in this shift. */
  sources?: number;
}

/**
 * Who moved a scroll container: the user (a wheel or trackpad, a touch, a scrolling key or a
 * pointer held in it), Takode's own code (`reason` says what for), or the page by itself (the
 * browser keeping content in place as heights change, focus, content arriving).
 */
export type UiScrollBy = "user" | "app" | "page";

/**
 * One stretch of scrolling in one container by one mover. A burst whose mover changes (the page
 * moves the feed while the user's trackpad is still coasting) is recorded as consecutive stretches.
 */
export interface UiScrollEvent extends UiLogEventBase {
  k: "scroll";
  container: UiControl;
  /** Who moved it. Older recordings have only `auto` (true: not the user). */
  by?: UiScrollBy;
  /** `by: "app"`: what Takode moved it for, such as `restore-position` or `jump-to-message`. */
  reason?: string;
  /** Not the user's: the press or key it followed, when one came just before (opening a thread, a jump button). */
  cause?: UiControl;
  /** Where it started and ended (`scrollTop`), and the content height (`scrollHeight`) at the end, in CSS px. */
  from?: number;
  to?: number;
  height?: number;
  /** `by: "user"`: the wheel or trackpad input in this stretch, in px down (negative: up), momentum included. */
  wheel?: number;
  /** Distance travelled in screens (container heights), to one decimal. */
  screens: number;
  /** How often the direction changed: going back and forth is searching. */
  reversals: number;
  dir: "up" | "down" | "both";
  ms: number;
  /** What was at the top and bottom of the container when it stopped. */
  first?: UiControl;
  last?: UiControl;
  /** Older recordings: not the user's. */
  auto?: boolean;
}

/** Who moved a scroll, for recordings old and new. */
export function scrollMover(event: UiScrollEvent): UiScrollBy {
  return event.by ?? (event.auto ? "page" : "user");
}

/**
 * Flicker: something on screen went away and was back shortly after, with nothing the user did in
 * between to explain it (`ui-log-flicker.ts`). `t` is when it went. Things that went and came back
 * together are one event, named by the whole conversation or list if that emptied, else by the
 * largest of them.
 */
export interface UiFlickerEvent extends UiLogEventBase {
  k: "flicker";
  /** A message, a list item, a named element, or `conversation` or a list's name for all of its content. */
  what: UiControl;
  /** Taken off the page, hidden in place, or pushed out of view. */
  how: "removed" | "hidden" | "moved";
  /** How long it was gone. */
  ms: number;
  /** How many things went and came back with it, itself included. */
  count: number;
  /** The kinds of the others that are not part of it. */
  with?: string[];
  /** A loading state took its place. */
  loading?: boolean;
  /** The last thing before it, and how long before: the user's press or key, Takode going elsewhere, a session reconnecting, the page coming back from the background. */
  after?: {
    what: "press" | "key" | "nav" | "connected" | "returned";
    control?: UiControl;
    key?: string;
    ms: number;
  };
}

/** A menu, dialog, listbox or tooltip opened or closed. */
export interface UiPopupEvent extends UiLogEventBase {
  k: "popup";
  kind: "menu" | "dialog" | "listbox" | "tooltip" | "popup";
  name: string;
  open: boolean;
  /** Closing: what closed it. `self` means no input just before: it closed on its own. */
  reason?: "press" | "key" | "scroll" | "blur" | "self";
  /** Closing: whether a press landed inside it while it was open. */
  chose?: boolean;
  /** Closing: how long it was open. */
  ms?: number;
}

/** Which named controls are on screen, recorded when the set changes (the denominator for "seen"). */
export interface UiViewEvent extends UiLogEventBase {
  k: "view";
  /** The whole set (at least every few minutes), or else what changed since this page's previous view. */
  controls?: string[];
  add?: string[];
  drop?: string[];
}

/** Something was slow. */
export interface UiSlowEvent extends UiLogEventBase {
  k: "slow";
  what: "thread" | "longtask" | "list";
  ms: number;
  thread?: string;
}

/** The recorder's own cost since its last report. */
export interface UiCostEvent extends UiLogEventBase {
  k: "cost";
  /** Main-thread time spent recording. */
  ms: number;
  /** Handler runs, and the longest one. */
  calls: number;
  max: number;
  /** Bytes uploaded. */
  bytes: number;
  /** Over how long. */
  span: number;
}

/** What voice input in the message box is doing, recorded when it changes. */
export interface UiVoiceEvent extends UiLogEventBase {
  k: "voice";
  /**
   * The microphone opening, recording, waiting for the transcript (uploading included), the raw
   * transcript shown while it is cleaned up, or idle again.
   */
  phase: "opening" | "recording" | "transcribing" | "raw-text" | "idle";
}

/** How opening a video or audio file went in the file viewer. */
export interface UiMediaEvent extends UiLogEventBase {
  k: "media";
  /** It plays, the browser wants a press on play first, or it failed. */
  what: "playing" | "blocked" | "failed";
  /** Since it was opened (or tried again), and the player's `readyState`. */
  ms: number;
  ready: number;
  /** The browser's `MediaError` code: 2 network, 3 decoding, 4 not supported. */
  code?: number;
}

/** How saving a file on a phone went: through its share sheet, or in Safari. */
export interface UiSaveEvent extends UiLogEventBase {
  k: "save";
  /** Shared or saved, closed by the user, refused until another tap, handed to Safari, or never opened. */
  what: "shared" | "closed" | "needs-tap" | "safari" | "failed";
  /** Since it was asked for, and the file's size in bytes. */
  ms: number;
  size: number;
  /** The browser's own error, which names no file. */
  reason?: string;
}

/** The user marked a moment here. */
export interface UiMarkEvent extends UiLogEventBase {
  k: "mark";
  moment: string;
}

export type UiLogEvent =
  | UiContextEvent
  | UiPressEvent
  | UiKeyEvent
  | UiNavEvent
  | UiOfferEvent
  | UiOrderEvent
  | UiShiftEvent
  | UiScrollEvent
  | UiFlickerEvent
  | UiPopupEvent
  | UiVoiceEvent
  | UiMediaEvent
  | UiSaveEvent
  | UiViewEvent
  | UiSlowEvent
  | UiCostEvent
  | UiMarkEvent;

export type UiLogKind = UiLogEvent["k"];

/** An event as uploaded: numbered per page so retries never duplicate it. */
export type SequencedUiLogEvent = UiLogEvent & { seq: number };

/** One upload from one page. */
export interface UiLogBatch {
  /** The page's recording identity (a UUID per page load). */
  client: string;
  events: SequencedUiLogEvent[];
}

/** An event as stored and read back: `c` is the first 8 characters of its page's identity. */
export type StoredUiLogEvent = SequencedUiLogEvent & { c: string };

/** One element on screen when a moment was marked, including its text. */
export interface UiSnapshotNode {
  box: UiBox;
  tag: string;
  /** Its `data-testid`. */
  id?: string;
  role?: string;
  /** Its own text (text directly inside it, not its children's). */
  text?: string;
  /** Its `aria-label` or `title`. */
  label?: string;
  /** Computed colours and font size, for drawing it. */
  bg?: string;
  fg?: string;
  fs?: number;
  /** IDs around it, as in `UiControl`. */
  refs?: Omit<UiControl, "id">;
}

/** A moment the user marked: the screen as it was, what they pointed at, and the two minutes before. */
export interface UiMoment {
  id: string;
  createdAt: number;
  client: string;
  /** The layout when it was marked. */
  context?: UiContextEvent;
  /** The steps of the two minutes before, with geometry. */
  events: UiLogEvent[];
  snapshot: { vw: number; vh: number; nodes: UiSnapshotNode[]; truncated?: boolean };
  /** Indexes into `snapshot.nodes` the user pointed at, in the order they did. */
  pointed: number[];
}

/** A moment in a list, without its bulk. */
export interface UiMomentSummary {
  id: string;
  createdAt: number;
  device?: UiContextEvent["device"];
  pointed: number;
  events: number;
  nodes: number;
}

/** How often a page records a whole view or offer again instead of only what changed, so any two minutes can be read alone. */
export const UI_LOG_FULL_EVERY_MS = 5 * 60 * 1000;

/**
 * Whole view sets and offer items for each event, from a page's events in order: deltas become
 * full sets, and `same` and `changes` offers get their items back. Events before the first whole set stay as they are.
 */
export function resolveUiLogEvents<T extends UiLogEvent>(events: readonly T[]): T[] {
  let view: Set<string> | null = null;
  const offers = new Map<string, NonNullable<UiOfferEvent["items"]>>();
  return events.map((event) => {
    if (event.k === "view") {
      if (event.controls) view = new Set(event.controls);
      else if (view) {
        for (const name of event.drop ?? []) view.delete(name);
        for (const name of event.add ?? []) view.add(name);
      }
      return view ? ({ ...event, controls: [...view].sort(), add: undefined, drop: undefined } as T) : event;
    }
    if (event.k === "offer") {
      const known = offers.get(event.list);
      let items = event.items;
      if (!items && event.same) items = known;
      if (!items && event.changes && known) {
        items = known.slice(0, Math.min(event.total, 200));
        for (const { at, ...entry } of event.changes) items[at] = entry;
      }
      if (!items) return event;
      offers.set(event.list, items);
      return { ...event, items, same: undefined, changes: undefined } as T;
    }
    return event;
  });
}

/** Strips the segments of a control ID that name one instance (`session-row-<uuid>` → `session-row-*`), to count controls by kind. */
export function controlKind(id: string): string {
  return id
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "*")
    .replace(/(^|-)(q-\d+|t-\d+|topic:[0-9a-f]+|\d+)(?=$|-)/g, "$1*");
}
