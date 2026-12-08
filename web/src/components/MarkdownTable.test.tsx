// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { describe, expect, it, vi } from "vitest";
import { fingerTap } from "../test-fixtures/finger-tap.js";

vi.mock("../api.js", () => ({ api: {} }));

import { MarkdownContent } from "./MarkdownContent.js";

const TABLE = "| Domain | Share |\n| --- | --- |\n| SWE | 15.5% |";

// Copy and View table float over the table and stay out of sight until wanted, so a page of
// tables reads cleanly. A mouse reveals them by hovering (CSS). Touch screens have no hover, and
// floating buttons there covered the header, so on a coarse pointer they sit on their own line
// above the table, always shown. jsdom has no media queries, so these check the classes.
describe("table controls", () => {
  it("float over the table and are hidden by default for a mouse, taking no taps while hidden", () => {
    render(<MarkdownContent text={TABLE} />);
    const controls = screen.getByTestId("markdown-table-controls");
    expect(controls.className).toContain("absolute");
    expect(controls.className).toContain("opacity-0");
    // Invisible buttons over the header must not catch a click meant for the table.
    expect(controls.className).toContain("pointer-events-none");
    expect(controls.className).toContain("group-hover/table:opacity-100");
  });

  it("sit on their own line above the table on touch screens, always shown", () => {
    render(<MarkdownContent text={TABLE} />);
    const controls = screen.getByTestId("markdown-table-controls");
    const classes = controls.className.split(/\s+/);
    // In flow (not over the header), shown and tappable without a reveal tap that would shift layout.
    expect(classes).toEqual(
      expect.arrayContaining([
        "pointer-coarse:static",
        "pointer-coarse:opacity-100",
        "pointer-coarse:pointer-events-auto",
        "pointer-coarse:justify-end",
      ]),
    );
    // The line comes before the table, so the table starts below it.
    const table = screen.getByRole("table");
    expect(controls.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("open the table view from a tap", () => {
    render(<MarkdownContent text={TABLE} />);
    fingerTap(screen.getByRole("button", { name: "View table" }));
    expect(screen.getByTestId("markdown-table-dialog")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("markdown-table-dialog")).toBeNull();
  });
});
