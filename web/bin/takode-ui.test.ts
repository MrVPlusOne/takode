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

  // An agent auditing flicker needs what went, for how long, what stood in for it and what it followed.
  it("says what flickered, for how long and after what", () => {
    const t = Date.parse("2026-12-22T16:30:00-08:00");
    const conversation = { id: "conversation", thread: "t-9", feed: "main" } as const;
    const press = { what: "press", control: { id: "composer-send-button" }, ms: 900 } as const;
    expect(
      formatStep(
        { k: "flicker", t, what: conversation, how: "removed", ms: 600, count: 2, loading: true, after: press },
        false,
      ),
    ).toContain(
      "flicker conversation{thread t-9} gone for 600 ms (taken off the page, a loading state in its place, 2 things together); 900 ms after the press on composer-send-button",
    );
    expect(
      formatStep(
        { k: "flicker", t, what: { id: "notice" }, how: "hidden", ms: 50, count: 2, with: ["composer"] },
        false,
      ),
    ).toContain(
      "flicker notice gone for 50 ms (hidden, 2 things together), along with composer; nothing happened just before",
    );
  });
});
