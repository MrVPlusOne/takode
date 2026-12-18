import { describe, expect, it } from "vitest";
import { formatStep } from "./takode-ui.js";

describe("formatStep", () => {
  // An agent reading `takode ui log` sees how many places each lane held and how both orders began,
  // without the whole lists.
  it("summarizes an assistant order record by lane, with both orders' first places", () => {
    const line = formatStep(
      {
        k: "order",
        t: Date.parse("2026-12-18T14:30:00-08:00"),
        list: "attention",
        shown: [
          { item: "q-2", lane: "quick" },
          { item: "q-3", lane: "quick" },
          { item: "n-1", lane: "think" },
          { item: "q-4", lane: "unsorted" },
        ],
        byType: ["n-1", "q-4", "q-2", "q-3"],
      },
      false,
    );
    expect(line).toContain(
      "list attention in the assistant order (quick 2, think 1, unsorted 1): q-2, q-3, n-1, …; today's order: n-1, q-4, q-2, …",
    );
  });
});
