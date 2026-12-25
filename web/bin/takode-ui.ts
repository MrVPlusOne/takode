import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scrollMover } from "../shared/ui-log.js";
import type { UiLogStats } from "../server/ui-log-stats.js";
import type {
  StoredUiLogEvent,
  UiControl,
  UiFlickerEvent,
  UiLogEvent,
  UiMoment,
  UiMomentSummary,
  UiScrollEvent,
  UiSnapshotNode,
} from "../shared/ui-log.js";
import { apiGet, assertKnownFlags, err, parseFlags, takodeOptionalAuthHeaders } from "./takode-core.js";

export const UI_HELP = `Usage: takode ui <log|stats|moment> [options]

How the user really uses Takode's UI, from the UI log they turn on in Settings > Diagnostics.
Steps hold no text: controls are named by data-testid plus the thread, message, quest or
list item they sit in, so a name leads straight to the component (grep the test ID). A control
without a test id of its own shows as "<named element around it>>button".
Read it before changing an area of the UI, and again after shipping to compare.

  takode ui log [--since 2h] [--until time] [--device phone|tablet|desktop] [--kinds press,nav] [--limit 200] [--geometry] [--json]
      The steps in time order: presses (pressed control → what happened), shortcut keys,
      navigation and what caused it, scrolling, menus and tooltips, what lists offered,
      changes the user did not make, flicker (something gone and back within about two seconds),
      slowness. Times are local.
  takode ui stats [--since 14d] [--until time] [--device ...] [--area text] [--json]
      Counts with their denominators: how often each control was on screen and pressed,
      presses with no response, where the user went and from which control, which list
      positions were picked, menus closed without a choice, back-and-forth scrolling, what
      flickered, thread switch times, and the recorder's own cost. --area keeps names containing text.
  takode ui moment [<id>] [--picture [file.png]] [--nodes] [--json]
      Without an ID: the moments the user marked. With one: what they pointed at (with its
      text), the screen and the two minutes of steps before. --picture draws the screen from
      the recorded boxes (a reconstruction, not a screenshot); --nodes lists every element.

The user's note on a moment is in the message that attached it. Treat the numbers as hints:
on screen is not the same as noticed, and a quick return may be reading or impatience.
`;

/** Works from a session or a plain terminal on the server's machine. */
const OPTIONAL = { auth: "optional" } as const;

export async function handleUi(base: string, args: string[]): Promise<void> {
  const [sub, ...rest] = args;
  if (sub === "log") return uiLog(base, rest);
  if (sub === "stats") return uiStats(base, rest);
  if (sub === "moment" || sub === "moments") return uiMoment(base, rest);
  err(UI_HELP);
}

async function uiLog(base: string, args: string[]): Promise<void> {
  const flags = parseFlags(args);
  assertKnownFlags(flags, new Set(["since", "until", "device", "kinds", "limit", "geometry", "json"]), UI_HELP);
  const query = rangeQuery(flags);
  if (typeof flags.kinds === "string") query.set("kinds", flags.kinds);
  if (flags.limit !== undefined) query.set("limit", String(flags.limit));
  if (flags.geometry) query.set("geometry", "1");
  const result = (await apiGet(base, `/ui-log/events?${query}`, OPTIONAL)) as {
    since: number;
    until: number;
    matching: number;
    events: StoredUiLogEvent[];
  };
  if (flags.json) return console.log(JSON.stringify(result, null, 2));
  if (!result.events.length) {
    console.log(`No UI log steps between ${clock(result.since, true)} and ${clock(result.until, true)}.`);
    console.log("Is the UI log on? Settings > Diagnostics > UI log.");
    return;
  }
  console.log(
    `Showing ${result.events.length} of ${result.matching} steps (page = first 4 characters of the recording)`,
  );
  for (const event of result.events) console.log(formatStep(event, flags.geometry === true));
}

async function uiStats(base: string, args: string[]): Promise<void> {
  const flags = parseFlags(args);
  assertKnownFlags(flags, new Set(["since", "until", "device", "area", "json"]), UI_HELP);
  const query = rangeQuery(flags);
  if (typeof flags.area === "string") query.set("area", flags.area);
  const stats = (await apiGet(base, `/ui-log/stats?${query}`, OPTIONAL)) as UiLogStats;
  if (flags.json) return console.log(JSON.stringify(stats, null, 2));
  console.log(`UI log ${clock(stats.since, true)} to ${clock(stats.until, true)}`);
  for (const [device, entry] of Object.entries(stats.devices)) {
    console.log(`  ${device}: ${entry.presses} presses, ${entry.events} steps, ${entry.activeMinutes} active minutes`);
  }
  section(
    `Controls (on screen = in N of ${stats.screens} screen changes)`,
    stats.controls.slice(0, 40),
    (entry) =>
      `${entry.control}${entry.control.includes(">") ? " (no test id of its own)" : ""}: pressed ${entry.presses}${entry.keys ? `, keys ${entry.keys}` : ""}, on screen ${entry.onScreen}${entry.noResponse ? `, no response ${entry.noResponse}` : ""}`,
  );
  const unnamed = stats.controls.filter((entry) => entry.control.includes(">"));
  if (unnamed.length) {
    const presses = unnamed.reduce((sum, entry) => sum + entry.presses, 0);
    console.log(
      `  ${presses} presses were on controls without a test id of their own (named "around>tag"); give them one to tell them apart.`,
    );
  }
  section(
    "Destinations (how the user got there)",
    stats.destinations,
    (entry) =>
      `${entry.to}: ${entry.total} (${Object.entries(entry.via)
        .sort((a, b) => b[1] - a[1])
        .map(([via, count]) => `${via} ${count}`)
        .join(", ")})`,
  );
  section(
    "Lists (picks by position, 1 = top)",
    stats.lists,
    (entry) =>
      `${entry.list}: offered ${entry.offers}, picked ${entry.picks}${
        entry.picks
          ? ` (${Object.entries(entry.positions)
              .sort((a, b) => Number(a[0]) - Number(b[0]))
              .map(([position, count]) => `#${position} ${count}`)
              .join(", ")})`
          : ""
      }`,
  );
  section(
    "Menus, dialogs, tooltips",
    stats.popups,
    (entry) =>
      `${entry.name} (${entry.kind}): opened ${entry.opens}, closed without a choice ${entry.closedWithoutChoice}${entry.closedOnOwn ? `, closed on its own ${entry.closedOnOwn}` : ""}`,
  );
  section(
    "Scrolling",
    stats.scrolling,
    (entry) =>
      `${entry.container}: ${entry.bursts} bursts, ${entry.screens} screens, back and forth ${entry.backAndForth}`,
  );
  const shifts = Object.entries(stats.shifts);
  if (shifts.length)
    console.log(`\nChanges the user did not make: ${shifts.map(([what, count]) => `${what} ${count}`).join(", ")}`);
  section(
    "Flicker (went away and came back without the user; `takode ui log --kinds flicker` lists each)",
    stats.flickers ?? [],
    (entry) =>
      `${entry.what}: ${entry.count} (gone median ${entry.medianMs} ms, max ${entry.maxMs} ms${entry.loading ? `, ${entry.loading} behind a loading state` : ""})`,
  );
  const appScrolls = Object.entries(stats.appScrolls ?? {}).sort((a, b) => b[1] - a[1]);
  if (appScrolls.length)
    console.log(`Takode's own scroll moves: ${appScrolls.map(([reason, count]) => `${reason} ${count}`).join(", ")}`);
  const slow = stats.slow;
  console.log(
    `\nThread switches: ${slow.threadSwitches}${slow.threadSwitches ? ` (median ${slow.threadMedianMs} ms, 90% ${slow.threadP90Ms} ms, max ${slow.threadMaxMs} ms)` : ""}; long tasks: ${slow.longTasks}`,
  );
  const cost = stats.cost;
  console.log(
    `Recorder cost: ${cost.ms} ms main thread, ${Math.round(cost.bytes / 1024)} KB uploaded over ${Math.round(cost.spanMs / 60_000)} min${cost.msPerHour !== undefined ? ` (${cost.msPerHour} ms and ${cost.kbPerHour} KB per recorded hour)` : ""}`,
  );
}

async function uiMoment(base: string, args: string[]): Promise<void> {
  const id = args[0] && !args[0].startsWith("--") ? args[0] : undefined;
  const flags = parseFlags(id ? args.slice(1) : args);
  assertKnownFlags(flags, new Set(["picture", "nodes", "json"]), UI_HELP);
  if (!id) {
    const { moments } = (await apiGet(base, "/ui-log/moments", OPTIONAL)) as { moments: UiMomentSummary[] };
    if (flags.json) return console.log(JSON.stringify(moments, null, 2));
    if (!moments.length) return console.log("No marked UI moments.");
    for (const moment of moments) {
      console.log(
        `${moment.id}  ${clock(moment.createdAt, true)}  ${moment.device ?? "?"}  ${moment.pointed} pointed, ${moment.events} steps, ${moment.nodes} elements`,
      );
    }
    return console.log("Read one: takode ui moment <id> [--picture]");
  }
  const moment = (await apiGet(base, `/ui-log/moments/${encodeURIComponent(id)}`, OPTIONAL)) as UiMoment;
  if (flags.json) return console.log(JSON.stringify(moment, null, 2));
  const context = moment.context;
  console.log(`UI moment ${moment.id}, marked ${clock(moment.createdAt, true)}`);
  if (context) {
    const panes = Object.entries(context.panes ?? {})
      .map(([pane, width]) => `${pane} ${width}px`)
      .join(", ");
    console.log(
      `  ${context.device} (${context.app}), ${context.vw}×${context.vh} at ${context.dpr}x, ${context.theme} theme${panes ? `, panes: ${panes}` : ""}${context.keyboard ? `, keyboard ${context.keyboard}px` : ""}`,
    );
  }
  const nodes = moment.snapshot.nodes;
  console.log(`\nPointed at (${moment.pointed.length}):`);
  if (!moment.pointed.length) console.log("  nothing; the note in the user's message says what it is about");
  moment.pointed.forEach((index, order) => console.log(`  ${order + 1}. ${formatNode(nodes[index])}`));
  console.log(`\nSteps in the two minutes before (${moment.events.length}):`);
  for (const event of moment.events) console.log(formatStep(event as StoredUiLogEvent, false));
  console.log(
    `\nScreen: ${nodes.length} elements${moment.snapshot.truncated ? " (more were cut off)" : ""}. --nodes lists them; --picture draws them.`,
  );
  if (flags.nodes) for (const [index, node] of nodes.entries()) console.log(`  [${index}] ${formatNode(node)}`);
  if (flags.picture) {
    const path =
      typeof flags.picture === "string" ? flags.picture : join(tmpdir(), `takode-ui-moment-${moment.id}.png`);
    const response = await fetch(`${base}/ui-log/moments/${encodeURIComponent(id)}/picture`, {
      headers: takodeOptionalAuthHeaders(),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      err(body.error ?? `Could not draw the moment (HTTP ${response.status})`);
    }
    await writeFile(path, new Uint8Array(await response.arrayBuffer()));
    console.log(`\nPicture (a reconstruction from recorded boxes, not a screenshot): ${path}`);
  }
}

function rangeQuery(flags: Record<string, string | boolean>): URLSearchParams {
  const query = new URLSearchParams();
  for (const key of ["since", "until", "device"] as const) {
    if (flags[key] === undefined) continue;
    if (typeof flags[key] !== "string") err(`--${key} requires a value`);
    query.set(key, flags[key] as string);
  }
  return query;
}

function section<T>(title: string, entries: T[], line: (entry: T) => string): void {
  if (!entries.length) return;
  console.log(`\n${title}:`);
  for (const entry of entries) console.log(`  ${line(entry)}`);
}

/** One step on one line: time, page, what happened. */
export function formatStep(event: StoredUiLogEvent | UiLogEvent, geometry: boolean): string {
  const page = "c" in event ? ` ${event.c.slice(0, 4)}` : "";
  const box =
    geometry && event.g?.box ? `  box ${event.g.box.join(",")}${event.g.at ? ` at ${event.g.at.join(",")}` : ""}` : "";
  return `${clock(event.t)}${page}  ${describeStep(event)}${box}`;
}

function describeStep(event: UiLogEvent): string {
  switch (event.k) {
    case "ctx":
      return `context ${event.device} ${event.app} ${event.vw}×${event.vh} ${event.theme}${event.input ? ` ${event.input}` : ""}${
        event.panes
          ? ` panes ${Object.entries(event.panes)
              .map(([pane, width]) => `${pane}:${width}`)
              .join(" ")}`
          : ""
      }${event.keyboard ? ` keyboard ${event.keyboard}` : ""}${event.visible ? ` visible ${event.visible[0]} from ${event.visible[1]}` : ""}${event.room ? ` room made ${event.room}` : ""}${event.browser ? ` ${event.browser}` : ""}${event.build ? ` build ${event.build}` : ""}`;
    case "press": {
      const moved = event.up ? `, released on ${control(event.up)}` : "";
      const acted = event.action ? `, acted on ${control(event.action)}` : "";
      return `press ${event.input} ${control(event.down)}${moved}${acted}${event.noClick ? " (no click)" : ""} → ${event.result}${event.hold > 500 ? ` (held ${event.hold} ms)` : ""}`;
    }
    case "key":
      return `key ${event.key} in ${control(event.target)} → ${event.result}`;
    case "nav":
      return `go to ${destination(event.to)} via ${event.via}${event.control ? ` ${control(event.control)}` : ""}${event.key ? ` ${event.key}` : ""}`;
    case "offer": {
      const where = event.visible ? ` (in view #${event.visible[0] + 1}-${event.visible[1] + 1})` : " (none in view)";
      const items = event.items
        ? event.items
            .slice(0, 12)
            .map((item) => [item.kind, item.item].filter(Boolean).join(" ") || "?")
            .join(", ") + (event.items.length > 12 ? ", …" : "")
        : event.changes
          ? `${event.changes.length} entries changed (the earlier list is outside this time range)`
          : "the same items as before";
      return `list ${event.list} offers ${event.total}${where}: ${items}`;
    }
    case "order": {
      const lanes = new Map<string, number>();
      for (const entry of event.shown) lanes.set(entry.lane, (lanes.get(entry.lane) ?? 0) + 1);
      const counts = [...lanes].map(([lane, n]) => `${lane} ${n}`).join(", ");
      const first = (items: string[]) => items.slice(0, 3).join(", ") + (items.length > 3 ? ", …" : "");
      return `list ${event.list} in the assistant order (${counts}): ${first(event.shown.map((entry) => entry.item))}; today's order: ${first(event.byType)}`;
    }
    case "voice":
      return `voice input ${event.phase}`;
    case "save":
      return `saving a ${(event.size / (1024 * 1024)).toFixed(1)} MB file on a phone: ${event.what} after ${event.ms} ms${event.reason ? ` (${event.reason})` : ""}`;
    case "media": {
      const errors: Record<number, string> = { 2: "network", 3: "decoding", 4: "not supported" };
      const what = event.what === "blocked" ? "waits for a press on play" : event.what;
      const error = event.code ? `, error ${event.code}${errors[event.code] ? ` (${errors[event.code]})` : ""}` : "";
      return `video or audio ${what} ${event.ms} ms after opening (ready ${event.ready}${error})`;
    }
    case "shift":
      return `changed without the user: ${event.what}${event.list ? ` list ${event.list}` : ""}${event.control ? ` ${control(event.control)}` : ""}${event.amount !== undefined ? ` (${event.amount})` : ""}${event.dy ? ` moved ${event.dy > 0 ? "down" : "up"} ${Math.abs(event.dy)} px` : ""}${event.sources && event.sources > 1 ? ` (${event.sources} elements)` : ""}`;
    case "scroll":
      return describeScroll(event);
    case "flicker":
      return describeFlicker(event);
    case "popup":
      return event.open
        ? `${event.kind} ${event.name} opened`
        : `${event.kind} ${event.name} closed by ${event.reason ?? "?"}${event.chose === false ? " without a choice" : event.chose ? " after a choice" : ""}${event.ms !== undefined ? ` after ${event.ms} ms` : ""}`;
    case "view":
      return event.controls
        ? `on screen: ${event.controls.length} named controls`
        : `on screen changed: ${[...(event.add ?? []).map((name) => `+${name}`), ...(event.drop ?? []).map((name) => `-${name}`)].join(" ")}`;
    case "slow":
      if (event.what === "list") return `Threads list was behind the server for ${event.ms} ms`;
      return `${event.what === "thread" ? `thread switch${event.thread ? ` to ${event.thread}` : ""}` : "long task"} ${event.ms} ms`;
    case "cost":
      return `recorder cost ${event.ms} ms in ${event.calls} handlers (max ${event.max} ms), ${event.bytes} bytes uploaded`;
    case "mark":
      return `marked moment ${event.moment}`;
  }
}

/** What went away and came back, for how long, and what it followed. */
function describeFlicker(event: UiFlickerEvent): string {
  const how = { removed: "taken off the page", hidden: "hidden", moved: "pushed out of view" }[event.how];
  const others = event.count > 1 ? `, ${event.count} things together` : "";
  const alongside = event.with ? `, along with ${event.with.join(", ")}` : "";
  const after = event.after;
  const cause = {
    press: "the press on",
    key: `key ${after?.key ?? "?"} in`,
    nav: "Takode went to another view",
    connected: "a session reconnected",
    returned: "the page came back from the background",
  }[after?.what ?? "nav"];
  const step = after
    ? `; ${after.ms} ms after ${cause}${after.control ? ` ${control(after.control)}` : ""}`
    : "; nothing happened just before";
  return `flicker ${control(event.what)} gone for ${event.ms} ms (${how}${event.loading ? ", a loading state in its place" : ""}${others})${alongside}${step}`;
}

/**
 * A scroll stretch: who moved it (the user, Takode and why, or the page by itself), from where to
 * where, and for the user's, how far their wheel or trackpad input went.
 */
function describeScroll(event: UiScrollEvent): string {
  const mover = scrollMover(event);
  const who =
    mover === "user"
      ? "scroll"
      : mover === "app"
        ? `Takode scrolled (${event.reason ?? "no reason"})${event.cause ? ` after ${control(event.cause)}` : ""}:`
        : event.cause
          ? `page scrolled after ${control(event.cause)}:`
          : "page scrolled itself:";
  const net = event.from !== undefined && event.to !== undefined ? event.to - event.from : undefined;
  const where =
    net !== undefined
      ? ` ${event.from}→${event.to}${event.height ? ` of ${event.height}` : ""} px (net ${net > 0 ? "+" : ""}${net})`
      : "";
  const wheel =
    mover === "user" && event.wheel !== undefined ? `, wheel ${event.wheel > 0 ? "+" : ""}${event.wheel} px` : "";
  // A user stretch that moved much further than its wheel input had help from the page or Takode.
  const unexplained =
    mover === "user" &&
    net !== undefined &&
    event.wheel !== undefined &&
    Math.abs(net - event.wheel) > Math.max(200, Math.abs(event.wheel))
      ? " (moved far more than the wheel input: something else moved it too)"
      : "";
  return `${who} ${control(event.container)} ${event.dir} ${event.screens} screens in ${event.ms} ms${where}${wheel}${unexplained}${event.reversals ? `, ${event.reversals} reversals` : ""}${event.first ? `; top ${control(event.first)}` : ""}${event.last ? `; bottom ${control(event.last)}` : ""}`;
}

function control(entry: UiControl): string {
  const refs = [
    entry.list && `${entry.list}${entry.index !== undefined ? ` #${entry.index + 1}` : ""}`,
    entry.item && `item ${entry.item}`,
    entry.thread && `thread ${entry.thread}`,
    entry.quest && `quest ${entry.quest}`,
    entry.message && `msg ${entry.message}`,
    entry.notification && `notification ${entry.notification}`,
    entry.todo && `todo ${entry.todo}`,
    entry.session && `session ${entry.session.slice(0, 8)}`,
    entry.feed === "side" && "side column",
  ].filter(Boolean);
  return refs.length ? `${entry.id}{${refs.join(", ")}}` : entry.id;
}

function destination(to: { page: string; session?: string; thread?: string; view?: string; quest?: string }): string {
  return [
    to.page,
    to.session && `session ${to.session.slice(0, 8)}`,
    to.thread && `thread ${to.thread}`,
    to.view && `view ${to.view}`,
    to.quest && `quest ${to.quest}`,
  ]
    .filter(Boolean)
    .join(" ");
}

function formatNode(node: UiSnapshotNode | undefined): string {
  if (!node) return "(missing)";
  const name = node.id ? control({ id: node.id, ...node.refs }) : node.tag;
  const text = node.text ? ` "${node.text.slice(0, 160)}"` : "";
  const label = node.label ? ` label "${node.label.slice(0, 80)}"` : "";
  return `${name}${node.role ? ` [${node.role}]` : ""}${text}${label} at ${node.box.join(",")}`;
}

function clock(t: number, withDate = false): string {
  const date = new Date(t);
  const time = date.toLocaleTimeString("en-GB", { hour12: false }) + `.${Math.floor(date.getMilliseconds() / 100)}`;
  return withDate ? `${date.toLocaleDateString("en-CA")} ${time.slice(0, 8)}` : time;
}
