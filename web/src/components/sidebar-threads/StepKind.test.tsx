// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StepKindIcon, stepKindOf, stepKindText } from "./StepKind.js";

/**
 * A waiting row shows what kind of step it asks as an icon (Dec 21: the user found rows spending their
 * one line on "看一眼就行：" and asked for a symbol per kind). Its kinds come from the assistant's label.
 */
describe("stepKindOf", () => {
  it("reads the kind from the label's effort and what waits on it", () => {
    expect(stepKindOf({ effort: "quick", waits: "none" })).toBe("look");
    // Read already, there is nothing left to glance at: what it still asks is a reply.
    expect(stepKindOf({ effort: "quick", waits: "none" }, { read: true })).toBe("reply");
    expect(stepKindOf({ effort: "quick", waits: "next" })).toBe("reply");
    expect(stepKindOf({ effort: "quick", waits: "agent" })).toBe("reply");
    expect(stepKindOf({ effort: "errand", waits: "none" })).toBe("errand");
    expect(stepKindOf({ effort: "think", waits: "person" })).toBe("read");
    // FYI asks nothing; no label, no kind.
    expect(stepKindOf({ effort: "fyi", waits: "none" })).toBeUndefined();
    expect(stepKindOf(undefined)).toBeUndefined();
  });

  // Jiayi, Dec 22: rows they had read still carried the book, "Read first". After reading, the icon says
  // what is left, and a book only when the assistant judged the thread again and found something unread.
  it("says what is left once the result was read", () => {
    const think = { effort: "think", waits: "none" } as const;
    expect(stepKindOf(think)).toBe("read");
    expect(stepKindOf(think, { read: true, beforeRead: true })).toBe("reply");
    expect(stepKindOf(think, { read: true })).toBe("unfinished");
    expect(stepKindText("unfinished")).toMatch(/^Still to read or watch/);
  });

  // Hovering explains the icon (Takode's tooltips read `title`).
  it("explains itself on hover", () => {
    render(<StepKindIcon kind="look" />);
    expect(screen.getByTestId("threads-mode-step-kind").getAttribute("title")).toBe(stepKindText("look"));
    expect(stepKindText("look")).toBe("Just look: a result to glance at; nothing waits on it");
  });
});
