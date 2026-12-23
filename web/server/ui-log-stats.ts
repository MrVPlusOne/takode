import {
  controlKind,
  resolveUiLogEvents,
  scrollMover,
  type StoredUiLogEvent,
  type UiControl,
  type UiContextEvent,
} from "../shared/ui-log.js";

/**
 * Counts over a stretch of the UI log, always with their denominators: how often a control was on
 * screen next to how often it was pressed, how often a list was offered next to which position was
 * picked. Agents read these with `takode ui stats` before changing an area of the UI.
 */
export interface UiLogStats {
  since: number;
  until: number;
  /** Per device: events, presses and minutes with any input. */
  devices: Record<string, { events: number; presses: number; activeMinutes: number }>;
  /** How many times the set of controls on screen changed: the denominator for `onScreen`. */
  screens: number;
  controls: Array<{ control: string; onScreen: number; presses: number; noResponse: number; keys: number }>;
  /** Where the user went, and from which control (or back, or something else). */
  destinations: Array<{ to: string; total: number; via: Record<string, number> }>;
  /** Lists that describe themselves: how often shown, and which positions were picked. */
  lists: Array<{ list: string; offers: number; picks: number; positions: Record<string, number> }>;
  popups: Array<{ name: string; kind: string; opens: number; closedWithoutChoice: number; closedOnOwn: number }>;
  scrolling: Array<{ container: string; bursts: number; screens: number; backAndForth: number }>;
  /** Changes the user did not make. */
  shifts: Record<string, number>;
  /** What went away and came back without the user (`UiFlickerEvent`), by what it was. */
  flickers: Array<{ what: string; count: number; medianMs: number; maxMs: number; loading: number }>;
  /** Takode's own scroll moves, by the reason it gave (`noteUiScroll`). */
  appScrolls: Record<string, number>;
  slow: {
    threadSwitches: number;
    threadMedianMs?: number;
    threadP90Ms?: number;
    threadMaxMs?: number;
    longTasks: number;
  };
  /** The recorder's own cost. */
  cost: { ms: number; bytes: number; spanMs: number; msPerHour?: number; kbPerHour?: number };
}

/** Which device each page recorded on, from its context events. */
export function devicesByClient(events: readonly StoredUiLogEvent[]): Map<string, UiContextEvent["device"]> {
  const devices = new Map<string, UiContextEvent["device"]>();
  for (const event of events) if (event.k === "ctx") devices.set(event.c, event.device);
  return devices;
}

export function computeUiLogStats(
  events: readonly StoredUiLogEvent[],
  range: { since: number; until: number; area?: string },
): UiLogStats {
  const area = range.area?.toLowerCase();
  const matches = (name: string | undefined) => !area || (name ?? "").toLowerCase().includes(area);
  const devices = devicesByClient(events);
  // Views and offers are recorded as changes; count each against its whole set.
  events = resolveByClient(events);
  const perDevice = new Map<string, { events: number; presses: number; minutes: Set<number> }>();
  const controls = new Map<string, { onScreen: number; presses: number; noResponse: number; keys: number }>();
  const destinations = new Map<string, { total: number; via: Record<string, number> }>();
  const lists = new Map<string, { offers: number; picks: number; positions: Record<string, number> }>();
  const popups = new Map<string, { kind: string; opens: number; closedWithoutChoice: number; closedOnOwn: number }>();
  const scrolling = new Map<string, { bursts: number; screens: number; backAndForth: number }>();
  const shifts: Record<string, number> = {};
  const appScrolls: Record<string, number> = {};
  const flickers = new Map<string, { times: number[]; loading: number }>();
  const threadTimes: number[] = [];
  let screens = 0;
  let longTasks = 0;
  const cost = { ms: 0, bytes: 0, spanMs: 0 };
  const control = (name: string) => {
    let entry = controls.get(name);
    if (!entry) controls.set(name, (entry = { onScreen: 0, presses: 0, noResponse: 0, keys: 0 }));
    return entry;
  };

  for (const event of events) {
    const device = devices.get(event.c) ?? "unknown";
    let stats = perDevice.get(device);
    if (!stats) perDevice.set(device, (stats = { events: 0, presses: 0, minutes: new Set() }));
    stats.events += 1;
    switch (event.k) {
      case "view":
        screens += 1;
        for (const name of new Set((event.controls ?? []).map(controlKind)))
          if (matches(name)) control(name).onScreen += 1;
        break;
      case "press": {
        stats.presses += 1;
        stats.minutes.add(Math.floor(event.t / 60_000));
        const name = controlKind(event.down.id);
        if (matches(name)) {
          control(name).presses += 1;
          if (event.result === "none") control(name).noResponse += 1;
        }
        countPick(lists, event.down, matches);
        break;
      }
      case "key":
        stats.minutes.add(Math.floor(event.t / 60_000));
        if (matches(controlKind(event.target.id))) control(controlKind(event.target.id)).keys += 1;
        break;
      case "nav": {
        const to = destinationName(event.to);
        const via =
          event.via === "press" && event.control
            ? controlKind(event.control.id)
            : event.via === "key"
              ? `key ${event.key ?? ""}`.trim()
              : event.via;
        if (!matches(to) && !matches(via)) break;
        let entry = destinations.get(to);
        if (!entry) destinations.set(to, (entry = { total: 0, via: {} }));
        entry.total += 1;
        entry.via[via] = (entry.via[via] ?? 0) + 1;
        break;
      }
      case "offer": {
        if (!matches(event.list)) break;
        let entry = lists.get(event.list);
        if (!entry) lists.set(event.list, (entry = { offers: 0, picks: 0, positions: {} }));
        entry.offers += 1;
        break;
      }
      case "popup": {
        if (!matches(event.name)) break;
        let entry = popups.get(event.name);
        if (!entry)
          popups.set(event.name, (entry = { kind: event.kind, opens: 0, closedWithoutChoice: 0, closedOnOwn: 0 }));
        if (event.open) entry.opens += 1;
        else {
          // A tooltip offers nothing to choose.
          if (event.chose === false && event.kind !== "tooltip") entry.closedWithoutChoice += 1;
          if (event.reason === "self") entry.closedOnOwn += 1;
        }
        break;
      }
      case "scroll": {
        // Only the user's own scrolling counts as scrolling. Takode's moves are counted by reason;
        // the page moving by itself is a change the user didn't make, unless it answered their press.
        const mover = scrollMover(event);
        if (mover === "app") {
          const reason = event.reason ?? "unknown";
          appScrolls[reason] = (appScrolls[reason] ?? 0) + 1;
          break;
        }
        if (mover === "page") {
          if (!event.cause) shifts["self-scroll"] = (shifts["self-scroll"] ?? 0) + 1;
          break;
        }
        stats.minutes.add(Math.floor(event.t / 60_000));
        const name = controlKind(event.container.id);
        if (!matches(name)) break;
        let entry = scrolling.get(name);
        if (!entry) scrolling.set(name, (entry = { bursts: 0, screens: 0, backAndForth: 0 }));
        entry.bursts += 1;
        entry.screens += event.screens;
        if (event.reversals >= 2) entry.backAndForth += 1;
        break;
      }
      case "shift":
        if (matches(event.list ?? event.control?.id ?? event.what)) shifts[event.what] = (shifts[event.what] ?? 0) + 1;
        break;
      case "flicker": {
        const name = controlKind(event.what.id);
        if (![name, event.what.list, ...(event.with ?? [])].some((entry) => entry && matches(entry))) break;
        let entry = flickers.get(name);
        if (!entry) flickers.set(name, (entry = { times: [], loading: 0 }));
        entry.times.push(event.ms);
        if (event.loading) entry.loading += 1;
        break;
      }
      case "slow":
        if (event.what === "thread") threadTimes.push(event.ms);
        else longTasks += 1;
        break;
      case "cost":
        cost.ms += event.ms;
        cost.bytes += event.bytes;
        cost.spanMs += event.span;
        break;
    }
  }

  threadTimes.sort((a, b) => a - b);
  const hours = cost.spanMs / 3_600_000;
  return {
    since: range.since,
    until: range.until,
    devices: Object.fromEntries(
      [...perDevice].map(([device, stats]) => [
        device,
        { events: stats.events, presses: stats.presses, activeMinutes: stats.minutes.size },
      ]),
    ),
    screens,
    controls: [...controls]
      .map(([name, stats]) => ({ control: name, ...stats }))
      .sort((a, b) => b.presses + b.keys - (a.presses + a.keys) || b.onScreen - a.onScreen),
    destinations: [...destinations].map(([to, stats]) => ({ to, ...stats })).sort((a, b) => b.total - a.total),
    lists: [...lists].map(([list, stats]) => ({ list, ...stats })).sort((a, b) => b.offers - a.offers),
    popups: [...popups].map(([name, stats]) => ({ name, ...stats })).sort((a, b) => b.opens - a.opens),
    scrolling: [...scrolling]
      .map(([container, stats]) => ({ container, ...stats, screens: Math.round(stats.screens * 10) / 10 }))
      .sort((a, b) => b.bursts - a.bursts),
    shifts,
    flickers: [...flickers]
      .map(([what, { times, loading }]) => {
        times.sort((a, b) => a - b);
        const medianMs = times[Math.floor(times.length / 2)]!;
        return { what, count: times.length, medianMs, maxMs: times[times.length - 1]!, loading };
      })
      .sort((a, b) => b.count - a.count),
    appScrolls,
    slow: {
      threadSwitches: threadTimes.length,
      ...(threadTimes.length
        ? {
            threadMedianMs: threadTimes[Math.floor(threadTimes.length / 2)],
            threadP90Ms: threadTimes[Math.floor(threadTimes.length * 0.9)],
            threadMaxMs: threadTimes[threadTimes.length - 1],
          }
        : {}),
      longTasks,
    },
    cost: {
      ...cost,
      ms: Math.round(cost.ms),
      ...(hours > 0
        ? { msPerHour: Math.round(cost.ms / hours), kbPerHour: Math.round(cost.bytes / 1024 / hours) }
        : {}),
    },
  };
}

/** Each page's view changes and repeated offers as whole sets (see `resolveUiLogEvents`). */
export function resolveByClient(events: readonly StoredUiLogEvent[]): StoredUiLogEvent[] {
  const byClient = new Map<string, StoredUiLogEvent[]>();
  for (const event of events) {
    const list = byClient.get(event.c);
    if (list) list.push(event);
    else byClient.set(event.c, [event]);
  }
  return [...byClient.values()]
    .flatMap((list) => resolveUiLogEvents(list.sort((a, b) => a.seq - b.seq)))
    .sort((a, b) => a.t - b.t || a.seq - b.seq);
}

/** A press on an item of a list that describes itself counts as a pick at that position. */
function countPick(
  lists: Map<string, { offers: number; picks: number; positions: Record<string, number> }>,
  pressed: UiControl,
  matches: (name: string | undefined) => boolean,
): void {
  if (!pressed.list || !matches(pressed.list)) return;
  let entry = lists.get(pressed.list);
  if (!entry) lists.set(pressed.list, (entry = { offers: 0, picks: 0, positions: {} }));
  entry.picks += 1;
  const position = pressed.index === undefined ? "?" : String(pressed.index + 1);
  entry.positions[position] = (entry.positions[position] ?? 0) + 1;
}

/** A destination by kind: the page, and for a conversation whether it is the main thread, a quest's or another thread. */
export function destinationName(to: { page: string; thread?: string; view?: string }): string {
  if (to.view) return `${to.page} + ${to.view}`;
  if (to.page !== "session") return to.page;
  if (!to.thread || to.thread === "main") return "session main";
  if (/^q-\d+$/.test(to.thread)) return "session quest thread";
  return "session thread";
}
