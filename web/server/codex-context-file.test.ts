import { mkdir, mkdtemp, readFile, rm, stat, writeFile, appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LEFT_OUT_IMAGE_NOTE, leaveOutCodexImages, measureCodexContext } from "./codex-context-file.js";

// Rollout lines in the shape Codex 0.173 writes them (`paginated` history):
// every line has a timestamp and an ordinal, `response_item` payloads are sent
// to the model as they stand, `event_msg` lines are not, and a reverted or
// forked thread's file starts with the position its earlier history ends at.

const THREAD = "01a00000-0000-7000-8000-000000000001";
const REVERTED = "01a00000-0000-7000-8000-000000000002";
const NO_LIMITS = { maxBytes: Number.MAX_SAFE_INTEGER, maxImages: null };

let home: string;
let day: string;
let ordinal: number;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "codex-context-"));
  day = join(home, "sessions", "2026", "12", "22");
  await mkdir(day, { recursive: true });
  ordinal = 0;
});
afterEach(() => rm(home, { recursive: true, force: true }));

function line(type: string, payload: unknown): string {
  return `${JSON.stringify({ timestamp: "2026-12-22T01:02:03.004Z", ordinal: ordinal++, type, payload })}\n`;
}
const meta = (historyBase?: unknown) =>
  line("session_meta", { id: THREAD, ...(historyBase ? { history_base: historyBase } : {}) });
const text = (content: string) => ({ type: "message", role: "user", content: [{ type: "input_text", text: content }] });
const image = (kilobytes: number, fill = "A") => ({
  type: "custom_tool_call_output",
  call_id: "c1",
  output: [
    { type: "input_text", text: "Output:" },
    { type: "input_image", image_url: `data:image/png;base64,${fill.repeat(kilobytes * 1024)}`, detail: "original" },
  ],
});
const sent = (...items: unknown[]) => items.reduce((sum: number, item) => sum + JSON.stringify(item).length + 1, 0);
const itemsIn = (content: string) =>
  content
    .trim()
    .split("\n")
    .map((entry) => JSON.parse(entry))
    .filter((entry) => entry.type === "response_item")
    .map((entry) => entry.payload);

describe("measureCodexContext", () => {
  it("adds up exactly the items Codex sends, and only what was added on the next measure", async () => {
    const path = join(day, `rollout-a-${THREAD}.jsonl`);
    // An event repeating an image is for clients; the model never gets it. Text that quotes an image part is text.
    const quoted = text('{"type":"input_image","image_url":"data:"}');
    await writeFile(
      path,
      meta() +
        line("response_item", text("héllo")) +
        line("event_msg", { type: "item_completed", item: image(5) }) +
        line("response_item", image(3)) +
        line("response_item", quoted),
    );
    const first = await measureCodexContext(path);
    // "é" is one character and two bytes.
    expect(first).toEqual({
      path,
      offset: (await stat(path)).size,
      bytes: sent(text("héllo"), image(3), quoted) + 1,
      images: 1,
    });

    // A line still being written is read once it is complete.
    const added = line("response_item", image(2));
    await appendFile(path, added.slice(0, 100));
    expect(await measureCodexContext(path, first)).toEqual(first);
    await appendFile(path, added.slice(100));
    const second = await measureCodexContext(path, first);
    expect(second).toMatchObject({ bytes: first.bytes + sent(image(2)), images: 2 });
    expect(await measureCodexContext(path)).toEqual(second);
  });

  it("starts over at a compaction, with the history that replaced everything before it", async () => {
    const path = join(day, `rollout-a-${THREAD}.jsonl`);
    const summary = text("summary");
    await writeFile(
      path,
      meta() +
        line("response_item", image(9)) +
        // The images a compaction dropped may still stand elsewhere in its line.
        line("compacted", { message: "summary", replacement_history: [summary], dropped: [image(1)] }) +
        line("response_item", text("next")),
    );
    expect(await measureCodexContext(path)).toMatchObject({
      bytes: JSON.stringify([summary]).length + sent(text("next")),
      images: 0,
    });
  });

  it("follows a reverted thread into the file with its earlier history, up to where that ends", async () => {
    const earlier = join(home, "sessions", "2026", "12", "21");
    await mkdir(earlier);
    const kept = meta() + line("response_item", image(4));
    await writeFile(join(earlier, `rollout-a-${THREAD}.jsonl`), kept + line("response_item", image(7)));
    const path = join(day, `rollout-b-${THREAD}_${REVERTED}.jsonl`);
    const base = { thread_id: THREAD, end_ordinal_exclusive: 2, end_byte_offset: kept.length };
    await writeFile(path, meta(base) + line("response_item", text("after")));
    expect(await measureCodexContext(path)).toMatchObject({ bytes: sent(image(4), text("after")), images: 1 });
  });

  it("counts a thread Codex has not written yet as empty", async () => {
    const path = join(day, "rollout-new.jsonl");
    expect(await measureCodexContext(path)).toEqual({ path, offset: 0, bytes: 0, images: 0 });
  });
});

describe("leaveOutCodexImages", () => {
  it("replaces the oldest images with a note until the rest fits, without moving anything in the file", async () => {
    const path = join(day, `rollout-a-${THREAD}.jsonl`);
    const items = [text("start"), image(40, "A"), image(30, "B"), image(20, "C")];
    await writeFile(path, meta() + items.map((item) => line("response_item", item)).join(""));
    const before = await readFile(path, "utf8");

    expect(await leaveOutCodexImages(path, { ...NO_LIMITS, maxBytes: 60 * 1024 })).toBe(1);

    const after = await readFile(path, "utf8");
    // Codex addresses rollouts by byte offset, so every line stays where it was.
    expect(after.split("\n").map((entry) => entry.length)).toEqual(before.split("\n").map((entry) => entry.length));
    const [, first, ...rest] = itemsIn(after);
    expect(first.output).toEqual([
      { type: "input_text", text: "Output:" },
      { type: "input_text", text: LEFT_OUT_IMAGE_NOTE },
    ]);
    expect(rest).toEqual(items.slice(2));
    // The padding is not sent, so it does not count.
    expect(await measureCodexContext(path)).toMatchObject({ bytes: sent(...itemsIn(after)), images: 2 });

    // What was taken out is kept with its position, enough to put it back.
    const kept = JSON.parse(
      await readFile(join(home, "takode-left-out-images", `rollout-a-${THREAD}.jsonl`), "utf8"),
    ) as { at: number; part: string };
    expect(before.slice(kept.at, kept.at + kept.part.length)).toBe(kept.part);
    expect(after.slice(0, kept.at) + kept.part + after.slice(kept.at + kept.part.length)).toBe(before);
  });

  it("keeps the newest images when their number is limited, across a reverted thread's files", async () => {
    const kept = meta() + line("response_item", image(1, "A")) + line("response_item", image(1, "B"));
    const earlier = join(day, `rollout-a-${THREAD}.jsonl`);
    await writeFile(earlier, kept);
    const path = join(day, `rollout-b-${THREAD}_${REVERTED}.jsonl`);
    const base = { thread_id: THREAD, end_ordinal_exclusive: 3, end_byte_offset: kept.length };
    await writeFile(path, meta(base) + line("response_item", image(1, "C")) + line("response_item", image(1, "D")));

    expect(await leaveOutCodexImages(path, { ...NO_LIMITS, maxImages: 1 })).toBe(3);
    expect(await measureCodexContext(path)).toMatchObject({ images: 1 });
    expect(itemsIn(await readFile(path, "utf8"))[1]).toEqual(image(1, "D"));
  });

  it("leaves a history that fits alone, and images from before a compaction", async () => {
    const path = join(day, `rollout-a-${THREAD}.jsonl`);
    const content =
      meta() +
      line("response_item", image(9)) +
      line("compacted", { replacement_history: [text("summary")] }) +
      line("response_item", image(1));
    await writeFile(path, content);
    expect(await leaveOutCodexImages(path, { ...NO_LIMITS, maxBytes: 5 * 1024 })).toBe(0);
    expect(await readFile(path, "utf8")).toBe(content);
  });
});
