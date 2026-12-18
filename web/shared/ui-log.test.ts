import { describe, expect, it } from "vitest";
import { controlKind, resolveUiLogEvents, type UiLogEvent } from "./ui-log.js";

/**
 * Pages record views and repeated list offers as changes to save bytes; readers (stats, the log,
 * marked moments) turn them back into whole sets so each step can be read on its own.
 */
describe("resolveUiLogEvents", () => {
  it("applies view changes to the last whole set and restores a repeated offer's items", () => {
    const events: UiLogEvent[] = [
      { k: "view", t: 1, controls: ["a", "b"] },
      { k: "view", t: 2, add: ["c"], drop: ["a"] },
      { k: "offer", t: 3, list: "attention", items: [{ item: "q-1" }, { item: "q-2" }], total: 2 },
      { k: "offer", t: 4, list: "attention", same: true, total: 2 },
    ];
    const resolved = resolveUiLogEvents(events);
    expect(resolved[1]).toMatchObject({ controls: ["b", "c"] });
    expect(resolved[3]).toMatchObject({ items: [{ item: "q-1" }, { item: "q-2" }] });
    expect(resolved[3]).not.toHaveProperty("same", true);
  });

  it("leaves changes before any whole set as they are", () => {
    const events: UiLogEvent[] = [{ k: "view", t: 1, add: ["c"] }];
    expect(resolveUiLogEvents(events)).toEqual(events);
  });
});

describe("controlKind", () => {
  it("counts instances of a control together", () => {
    expect(controlKind("session-row-0b6a1c2d-1111-4222-8333-444455556666")).toBe("session-row-*");
    expect(controlKind("thread-button-q-3627")).toBe("thread-button-*");
    expect(controlKind("send-button")).toBe("send-button");
  });
});
