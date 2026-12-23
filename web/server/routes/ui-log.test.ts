import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, readdir, rm, utimes, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const settings = vi.hoisted(() => ({ diagnostics: { inputTrace: false, uiLog: false } }));
vi.mock("../settings-manager.js", () => ({ getSettings: () => settings }));

import { createUiLogRoutes } from "./ui-log.js";
import { UiLogStore } from "../ui-log-store.js";
import type { UiLogBatch } from "../../shared/ui-log.js";

/**
 * The UI log's server side: uploads are accepted only while the user has it on, only allowlisted
 * fields get through (no free text anywhere in the step log), steps and their geometry are kept in
 * separate append-only day files with different retention, and moments keep their screen text.
 */

const CLIENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const DAY = 24 * 60 * 60 * 1000;
const roots: string[] = [];

afterEach(async () => {
  settings.diagnostics.uiLog = false;
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture(maxBytes?: number) {
  const directory = await mkdtemp(join(tmpdir(), "ui-log-"));
  roots.push(directory);
  const store = new UiLogStore(directory, maxBytes);
  const renderDocument = vi.fn(async () => Buffer.from("png"));
  const app = createUiLogRoutes({ renderer: { renderDocument }, store });
  const post = (path: string, body: unknown) =>
    app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { directory, store, app, post, renderDocument };
}

function press(seq: number, t: number, extra: Record<string, unknown> = {}) {
  return {
    seq,
    t,
    k: "press",
    input: "touch",
    down: { id: "attention-row", list: "attention", item: "q-12", index: 1, thread: "q-12" },
    hold: 80,
    result: "nav",
    g: { box: [10, 20, 300, 40], at: [0.5, 0.25] },
    ...extra,
  };
}

describe("UI log routes", () => {
  it("accepts uploads only while on, and refuses any field outside the allowlist", async () => {
    const { post, store } = await fixture();
    const now = Date.now();
    expect((await post("/ui-log/batches", { client: CLIENT, events: [press(1, now)] })).status).toBe(409);
    settings.diagnostics.uiLog = true;
    expect((await post("/ui-log/batches", { client: CLIENT, events: [press(1, now)] })).status).toBe(200);
    // Text sneaking in as an extra field, as a control name with spaces, or as a key that is a
    // sentence: each such event is dropped (and the rest of its batch kept), nothing of it stored.
    const response = await post("/ui-log/batches", {
      client: CLIENT,
      events: [
        press(2, now, { text: "secret" }),
        press(3, now, { down: { id: "Send the secret plan" } }),
        press(4, now, { down: { id: "button", label: "secret" } }),
        { seq: 5, t: now, k: "key", key: "hello world", target: { id: "composer" }, result: "none" },
        { seq: 6, t: now, k: "view", controls: ["ok", "Not OK"] },
        { seq: 7, t: now, k: "view", controls: ["session-row-*"] },
      ],
    });
    expect(await response.json()).toMatchObject({ stored: 1, rejected: 5 });
    const stored = JSON.stringify(await store.read({ since: 0, until: now + 1 }));
    expect(stored).not.toContain("secret");
    expect(stored).not.toContain("hello");
    expect(stored).not.toContain("Not OK");
    expect(stored).toContain("session-row-*");
  });

  // The Needs attention lists with the assistant order on record that order beside today's, so the
  // two can be compared with what the user picks; like every event, it names places by ID only.
  it("accepts the assistant order of a list, and refuses one carrying text", async () => {
    const { post, store } = await fixture();
    settings.diagnostics.uiLog = true;
    const now = Date.now();
    const order = {
      k: "order",
      list: "attention",
      shown: [
        { item: "thread:leader:q-2", lane: "quick" },
        { item: "needs-input:leader:n-1", lane: "think" },
      ],
      byType: ["needs-input:leader:n-1", "thread:leader:q-2"],
    };
    const response = await post("/ui-log/batches", {
      client: CLIENT,
      events: [
        { seq: 1, t: now, ...order },
        { seq: 2, t: now, ...order, shown: [{ item: "thread:leader:q-2", lane: "Say go on the sweep" }] },
      ],
    });
    expect(await response.json()).toMatchObject({ stored: 1, rejected: 1 });
    expect(await store.read({ since: 0, until: now + 1 })).toEqual([expect.objectContaining(order)]);
  });

  // What voice input was doing and which browser drew the page: an iPhone losing part of the composer
  // while dictating could not be told apart from this log before.
  it("accepts voice input's phases and the browser's version", async () => {
    const { post, store } = await fixture();
    settings.diagnostics.uiLog = true;
    const now = Date.now();
    const voice = { k: "voice", phase: "transcribing" };
    const context = {
      k: "ctx",
      device: "phone",
      vw: 440,
      vh: 894,
      dpr: 3,
      theme: "dark",
      app: "standalone",
      browser: "safari-27.3",
    };
    const response = await post("/ui-log/batches", {
      client: CLIENT,
      events: [
        { seq: 1, t: now, ...context },
        { seq: 2, t: now, ...voice },
        { seq: 3, t: now, ...voice, phase: "what I said" },
      ],
    });
    expect(await response.json()).toMatchObject({ stored: 2, rejected: 1 });
    expect(await store.read({ since: 0, until: now + 1 })).toEqual([
      expect.objectContaining(context),
      expect.objectContaining(voice),
    ]);
  });

  it("stores steps and geometry apart, skips retried events, and joins them on read", async () => {
    const { post, app, directory } = await fixture();
    settings.diagnostics.uiLog = true;
    const now = Date.now();
    const batch = { client: CLIENT, events: [press(1, now - 2000), press(2, now - 1000)] };
    await post("/ui-log/batches", batch);
    await post("/ui-log/batches", batch);
    const day = new Date(now - 1000).toISOString().slice(0, 10);
    const steps = (await readFile(join(directory, "steps", `${day}.jsonl`), "utf8")).trim().split("\n");
    expect(steps).toHaveLength(2);
    expect(steps[0]).not.toContain("box");
    const geometry = await readFile(join(directory, "geometry", `${day}.jsonl`), "utf8");
    expect(geometry).toContain("[10,20,300,40]");

    const plain = (await (await app.request("/ui-log/events?since=1h")).json()) as { events: Array<{ g?: unknown }> };
    expect(plain.events).toHaveLength(2);
    expect(plain.events[0].g).toBeUndefined();
    const detailed = (await (await app.request("/ui-log/events?since=1h&geometry=1")).json()) as {
      events: Array<{ g?: unknown; c: string }>;
    };
    expect(detailed.events[0]).toMatchObject({ c: "aaaaaaaa", g: { box: [10, 20, 300, 40] } });
  });

  it("counts flicker by what it was, with how long it was gone and how often behind a loading state", async () => {
    const { post, app } = await fixture();
    settings.diagnostics.uiLog = true;
    const now = Date.now();
    const flicker = (seq: number, id: string, ms: number, extra = {}) => ({
      ...{ seq, t: now - 1000 * seq, k: "flicker", what: { id }, how: "removed", ms, count: 1 },
      ...extra,
    });
    await post("/ui-log/batches", {
      client: CLIENT,
      events: [
        flicker(1, "conversation", 600, { loading: true, after: { what: "nav", ms: 20 } }),
        flicker(2, "conversation", 200, { with: ["composer"] }),
        flicker(3, "conversation", 100),
        flicker(4, "notice", 50),
      ],
    });
    const read = async (query: string) =>
      ((await (await app.request(`/ui-log/stats?since=1h${query}`)).json()) as { flickers: unknown[] }).flickers;
    expect(await read("")).toEqual([
      { what: "conversation", count: 3, medianMs: 200, maxMs: 600, loading: 1 },
      { what: "notice", count: 1, medianMs: 50, maxMs: 50, loading: 0 },
    ]);
    // An area also finds what went along with something else.
    expect(await read("&area=composer")).toEqual([
      { what: "conversation", count: 1, medianMs: 200, maxMs: 200, loading: 0 },
    ]);
  });

  it("counts with denominators: list picks by position and presses with no response", async () => {
    const { post, app } = await fixture();
    settings.diagnostics.uiLog = true;
    const now = Date.now();
    await post("/ui-log/batches", {
      client: CLIENT,
      events: [
        {
          seq: 1,
          t: now - 5000,
          k: "ctx",
          device: "phone",
          vw: 430,
          vh: 932,
          dpr: 3,
          theme: "light",
          app: "standalone",
        },
        { seq: 2, t: now - 4000, k: "offer", list: "attention", items: [{ item: "q-1" }, { item: "q-2" }], total: 2 },
        { seq: 3, t: now - 3000, k: "view", controls: ["attention-row", "send-button"] },
        // A view recorded as a change still counts its whole set.
        { seq: 6, t: now - 500, k: "view", drop: ["attention-row"] },
        press(4, now - 2000),
        press(5, now - 1000, { down: { id: "send-button" }, result: "none" }),
      ],
    });
    const stats = (await (await app.request("/ui-log/stats?since=1h&device=phone")).json()) as {
      screens: number;
      lists: Array<{ list: string; offers: number; picks: number; positions: Record<string, number> }>;
      controls: Array<{ control: string; presses: number; noResponse: number; onScreen: number }>;
    };
    expect(stats.screens).toBe(2);
    expect(stats.lists).toEqual([{ list: "attention", offers: 1, picks: 1, positions: { "2": 1 } }]);
    expect(stats.controls).toContainEqual({ control: "send-button", presses: 1, noResponse: 1, onScreen: 2, keys: 0 });
    expect(stats.controls).toContainEqual(expect.objectContaining({ control: "attention-row", onScreen: 1 }));
    const desktop = (await (await app.request("/ui-log/stats?since=1h&device=desktop")).json()) as {
      controls: unknown[];
    };
    expect(desktop.controls).toEqual([]);
  });

  it("keeps a moment's screen text and draws it as a labelled reconstruction", async () => {
    const { post, app, renderDocument } = await fixture();
    settings.diagnostics.uiLog = true;
    const saved = await post("/ui-log/moments", {
      client: CLIENT,
      events: [press(undefined as unknown as number, Date.now() - 500)].map(({ seq: _seq, ...event }) => event),
      snapshot: {
        vw: 430,
        vh: 932,
        nodes: [
          { box: [0, 0, 100, 20], tag: "button", id: "send-button", text: "Send it now", fg: "rgb(1, 2, 3)", fs: 13 },
        ],
      },
      pointed: [0],
    });
    expect(saved.status).toBe(200);
    const { id } = (await saved.json()) as { id: string };
    expect(id).toMatch(/^um-[0-9a-f]{8}$/);
    const moment = (await (await app.request(`/ui-log/moments/${id}`)).json()) as {
      snapshot: { nodes: Array<{ text: string }> };
    };
    expect(moment.snapshot.nodes[0].text).toBe("Send it now");
    const picture = await app.request(`/ui-log/moments/${id}/picture`);
    expect(picture.headers.get("content-type")).toBe("image/png");
    const html = (renderDocument.mock.calls[0] as unknown as [{ html: string }])[0].html;
    expect(html).toContain("Reconstruction from recorded boxes, not a screenshot");
    expect(html).toContain("Send it now");
    const list = (await (await app.request("/ui-log/moments")).json()) as {
      moments: Array<{ id: string; pointed: number }>;
    };
    expect(list.moments).toEqual([expect.objectContaining({ id, pointed: 1 })]);
  });
});

describe("UI log retention", () => {
  it("drops geometry after days and steps after a month, then the oldest files over the size cap", async () => {
    const { store, directory } = await fixture(1000);
    const now = Date.parse("2026-12-18T12:00:00Z");
    const write = async (folder: string, day: string, bytes: number) => {
      await mkdir(join(directory, folder), { recursive: true });
      await writeFile(join(directory, folder, `${day}.jsonl`), "x".repeat(bytes));
    };
    await write("geometry", "2026-12-10", 10); // past 3 days
    await write("steps", "2026-12-10", 10); // within 30 days
    await write("steps", "2026-11-01", 10); // past 30 days
    await write("geometry", "2026-12-17", 600);
    await write("steps", "2026-12-16", 600);
    await write("steps", "2026-12-17", 600);
    await mkdir(join(directory, "moments"), { recursive: true });
    const moment = join(directory, "moments", "um-0000abcd.json");
    await writeFile(moment, "{}");
    await utimes(moment, new Date(now - DAY), new Date(now - DAY));
    await store.runCleanup(now);
    // Over 1000 bytes: the geometry goes first, then the oldest steps; the moment stays.
    expect((await readdir(join(directory, "geometry"))).sort()).toEqual([]);
    expect((await readdir(join(directory, "steps"))).sort()).toEqual(["2026-12-17.jsonl"]);
    expect(await readdir(join(directory, "moments"))).toEqual(["um-0000abcd.json"]);
  });

  it("clears everything", async () => {
    const { store, post, app } = await fixture();
    settings.diagnostics.uiLog = true;
    await post("/ui-log/batches", { client: CLIENT, events: [press(1, Date.now())] } satisfies {
      client: string;
      events: unknown[];
    });
    expect((await app.request("/ui-log", { method: "DELETE" })).status).toBe(200);
    expect(await store.read({ since: 0, until: Date.now() })).toEqual([]);
    // The page's sequence starts over after a clear: new events are stored again.
    await store.append({ client: CLIENT, events: [press(1, Date.now())] } as unknown as UiLogBatch);
    expect(await store.read({ since: Date.now() - DAY, until: Date.now() })).toHaveLength(1);
  });
});
