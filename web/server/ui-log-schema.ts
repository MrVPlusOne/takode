import * as z from "zod";
import {
  UI_LOG_BATCH_SIZE,
  UI_LOG_CONTROL_PATTERN,
  UI_LOG_ID_PATTERN,
  UI_MOMENT_MAX_NODES,
  UI_MOMENT_MAX_TEXT,
} from "../shared/ui-log.js";

// The page builds the UI log only from allowlisted fields; this checks it again on arrival, so a
// browser bug cannot store anything else. Every object is strict: unknown fields are refused, and
// no free-text field exists outside a marked moment's snapshot.

const count = z.number().int().nonnegative();
const pixels = z.number().int().min(-100_000).max(100_000);
const id = z.string().regex(UI_LOG_ID_PATTERN);
const name = z.string().regex(UI_LOG_CONTROL_PATTERN);
const box = z.tuple([pixels, pixels, pixels, pixels]);
const fraction = z.number().min(0).max(1);

const control = z
  .object({
    id: name,
    session: id.optional(),
    thread: id.optional(),
    message: id.optional(),
    quest: id.optional(),
    notification: id.optional(),
    todo: id.optional(),
    list: name.optional(),
    item: id.optional(),
    index: count.optional(),
    feed: z.enum(["main", "side"]).optional(),
  })
  .strict();

const geometry = z
  .object({ box: box.optional(), at: z.tuple([fraction, fraction]).optional() })
  .strict()
  .optional();

const base = { t: count, seq: count, g: geometry };
const result = z.enum(["nav", "popup", "close", "focus", "change", "none"]);

const contextEvent = z
  .object({
    ...base,
    k: z.literal("ctx"),
    device: z.enum(["phone", "tablet", "desktop"]),
    input: z.enum(["touch", "mouse"]).optional(),
    vw: count,
    vh: pixels,
    dpr: z.number().positive().max(10),
    theme: z.enum(["dark", "light"]),
    app: z.enum(["standalone", "tab"]),
    build: name.optional(),
    browser: name.optional(),
    panes: z.record(name, count).optional(),
    keyboard: count.optional(),
    visible: z.tuple([pixels, pixels]).optional(),
    room: count.optional(),
  })
  .strict();

const events = [
  contextEvent,
  z
    .object({
      ...base,
      k: z.literal("press"),
      input: z.enum(["mouse", "touch", "pen"]),
      down: control,
      up: control.optional(),
      action: control.optional(),
      noClick: z.boolean().optional(),
      hold: count,
      result,
    })
    .strict(),
  z
    .object({
      ...base,
      k: z.literal("key"),
      key: z.string().regex(/^[A-Za-z0-9+\-[\]`/.,;'=\\]{1,40}$/),
      target: control,
      result,
    })
    .strict(),
  z
    .object({
      ...base,
      k: z.literal("nav"),
      to: z
        .object({
          page: name,
          session: id.optional(),
          thread: id.optional(),
          view: name.optional(),
          quest: id.optional(),
        })
        .strict(),
      via: z.enum(["press", "key", "back", "other"]),
      control: control.optional(),
      key: z.string().max(40).optional(),
    })
    .strict(),
  z
    .object({
      ...base,
      k: z.literal("offer"),
      list: name,
      items: z
        .array(z.object({ item: id.optional(), kind: name.optional() }).strict())
        .max(200)
        .optional(),
      same: z.boolean().optional(),
      changes: z
        .array(z.object({ at: count.max(199), item: id.optional(), kind: name.optional() }).strict())
        .max(200)
        .optional(),
      visible: z.tuple([count, count]).optional(),
      total: count,
    })
    .strict(),
  z
    .object({
      ...base,
      k: z.literal("voice"),
      phase: z.enum(["opening", "recording", "transcribing", "raw-text", "idle"]),
    })
    .strict(),
  z
    .object({
      ...base,
      k: z.literal("media"),
      what: z.enum(["playing", "blocked", "failed"]),
      ms: count,
      ready: count.max(4),
      code: count.max(9).optional(),
    })
    .strict(),
  z
    .object({
      ...base,
      k: z.literal("save"),
      what: z.enum(["shared", "closed", "needs-tap", "safari", "failed"]),
      ms: count,
      size: count,
      reason: z.string().max(160).optional(),
    })
    .strict(),
  z
    .object({
      ...base,
      k: z.literal("order"),
      list: name,
      shown: z.array(z.object({ item: id, lane: name }).strict()).max(200),
      byType: z.array(id).max(200),
    })
    .strict(),
  z
    .object({
      ...base,
      k: z.literal("shift"),
      what: z.enum(["reorder", "focus-moved", "layout"]),
      list: name.optional(),
      amount: count.optional(),
      control: control.optional(),
      dy: pixels.optional(),
      sources: count.max(100).optional(),
    })
    .strict(),
  z
    .object({
      ...base,
      k: z.literal("scroll"),
      container: control,
      screens: z.number().nonnegative().max(100_000),
      reversals: count,
      dir: z.enum(["up", "down", "both"]),
      ms: count,
      first: control.optional(),
      last: control.optional(),
      auto: z.boolean().optional(),
      by: z.enum(["user", "app", "page"]).optional(),
      reason: name.optional(),
      cause: control.optional(),
      from: z.number().int().min(0).max(10_000_000).optional(),
      to: z.number().int().min(0).max(10_000_000).optional(),
      height: z.number().int().min(0).max(10_000_000).optional(),
      wheel: z.number().int().min(-10_000_000).max(10_000_000).optional(),
    })
    .strict(),
  z
    .object({
      ...base,
      k: z.literal("flicker"),
      what: control,
      how: z.enum(["removed", "hidden", "moved"]),
      ms: count,
      count,
      with: z.array(name).max(8).optional(),
      loading: z.boolean().optional(),
      after: z
        .object({
          what: z.enum(["press", "key", "nav", "connected", "returned"]),
          control: control.optional(),
          key: z.string().max(40).optional(),
          ms: count,
        })
        .strict()
        .optional(),
    })
    .strict(),
  z
    .object({
      ...base,
      k: z.literal("popup"),
      kind: z.enum(["menu", "dialog", "listbox", "tooltip", "popup"]),
      name,
      open: z.boolean(),
      reason: z.enum(["press", "key", "scroll", "blur", "self"]).optional(),
      chose: z.boolean().optional(),
      ms: count.optional(),
    })
    .strict(),
  z
    .object({
      ...base,
      k: z.literal("view"),
      controls: z.array(name).max(400).optional(),
      add: z.array(name).max(400).optional(),
      drop: z.array(name).max(400).optional(),
    })
    .strict(),
  z
    .object({
      ...base,
      k: z.literal("slow"),
      what: z.enum(["thread", "longtask", "list"]),
      ms: count,
      thread: id.optional(),
    })
    .strict(),
  z
    .object({
      ...base,
      k: z.literal("cost"),
      ms: z.number().nonnegative(),
      calls: count,
      max: z.number().nonnegative(),
      bytes: count,
      span: count,
    })
    .strict(),
  z.object({ ...base, k: z.literal("mark"), moment: id }).strict(),
] as const;

export const uiLogEventSchema = z.discriminatedUnion("k", events);

/** A batch's envelope; each event is checked on its own (`uiLogEventSchema`), so one bad event can't block the rest. */
export const uiLogBatchSchema = z
  .object({ client: z.uuid(), events: z.array(z.unknown()).min(1).max(UI_LOG_BATCH_SIZE) })
  .strict();

// A moment's events carry no sequence numbers; otherwise they are the step log's events.
const momentEvent = z.discriminatedUnion(
  "k",
  events.map((event) => event.extend({ seq: count.optional() })) as unknown as typeof events,
);

const text = z.string().max(UI_MOMENT_MAX_TEXT);
// The user asked for a marked moment, so its snapshot keeps the screen's text, labels and colours.
const snapshotNode = z
  .object({
    box,
    tag: z.string().regex(/^[a-z][a-z0-9-]{0,40}$/),
    id: name.optional(),
    role: z.string().max(40).optional(),
    text: text.optional(),
    label: text.optional(),
    bg: z.string().max(60).optional(),
    fg: z.string().max(60).optional(),
    fs: z.number().positive().max(500).optional(),
    refs: control.omit({ id: true }).optional(),
  })
  .strict();

export const uiMomentUploadSchema = z
  .object({
    client: z.uuid(),
    context: contextEvent.omit({ seq: true }).optional(),
    events: z.array(momentEvent).max(5000),
    snapshot: z
      .object({
        vw: count,
        vh: count,
        nodes: z.array(snapshotNode).max(UI_MOMENT_MAX_NODES),
        truncated: z.boolean().optional(),
      })
      .strict(),
    pointed: z.array(count).max(100),
  })
  .strict();
