import { describe, expect, it } from "vitest";
import { parseArtifactLinkHref } from "./artifact-library.js";
import { headingMatchesSection, readingMinutes, reportSections, sectionMarkdown } from "./report-sections.js";

// A report shaped like the ones agents publish: a title, an opening line, top-level sections with
// subsections, and a fenced block whose `##` lines are code, not sections.
const REPORT = [
  "# Game reproduction: where it stands",
  "",
  "**In one sentence:** S1 runs end to end.",
  "",
  "## 1. What the task is",
  "",
  "The agent sees only frames of the reference game.",
  "",
  "### How it is scored",
  "",
  "A judge compares *checkpoint* frames.",
  "",
  "```python",
  "## not a heading",
  "print('frames')",
  "```",
  "",
  "## Five concrete examples",
  "",
  "Example 1: Beamwright, reward 0.86.",
  "",
  "## 还没定的事",
  "",
  "三件事等你决定。",
].join("\n");

describe("reportSections", () => {
  it("lists top-level sections in order and ignores headings inside fenced blocks", () => {
    expect(reportSections(REPORT)).toEqual(["1. What the task is", "Five concrete examples", "还没定的事"]);
  });
});

describe("headingMatchesSection", () => {
  it("ignores case, spacing, inline Markdown and a leading number", () => {
    // Agents copy headings as readers see them, so "What the task is" must find "1. What the task is".
    expect(headingMatchesSection("1. What the task is", "what  the task is")).toBe(true);
    expect(headingMatchesSection("3、**还没定的事**", "还没定的事")).toBe(true);
    expect(headingMatchesSection("Five concrete examples", "Five examples")).toBe(false);
    expect(headingMatchesSection("Anything", "  ")).toBe(false);
  });
});

describe("sectionMarkdown", () => {
  it("returns the section with its subsections, up to the next sibling", () => {
    const section = sectionMarkdown(REPORT, "What the task is");
    expect(section?.title).toBe("1. What the task is");
    expect(section?.markdown).toMatch(/^The agent sees only frames of the reference game\./);
    expect(section?.markdown).toContain("### How it is scored");
    expect(section?.markdown).not.toContain("Beamwright");
  });

  it("finds subsections and shows visuals as their text", () => {
    expect(sectionMarkdown(REPORT, "How it is scored")?.markdown).toMatch(/^A judge compares \*checkpoint\* frames\./);
    const withVisual = "## Flow\n\n```visual\ntitle: Pipeline\nalt: Three steps in a row.\n---\n<svg></svg>\n```\n";
    const flow = sectionMarkdown(withVisual, "Flow")?.markdown ?? "";
    expect(flow).toContain("Three steps in a row.");
    expect(flow).not.toContain("<svg>");
  });

  it("returns null for a section the report doesn't have", () => {
    expect(sectionMarkdown(REPORT, "Appendix")).toBeNull();
  });
});

describe("readingMinutes", () => {
  it("reads Chinese at about 400 characters and English at about 230 words a minute", () => {
    expect(readingMinutes("字".repeat(4000))).toBe(10);
    expect(readingMinutes("word ".repeat(2300))).toBe(10);
    expect(readingMinutes("Short.")).toBe(1);
  });

  it("leaves code and visuals out", () => {
    const visual = "```visual\ntitle: x\n---\n" + "<div>label</div>\n".repeat(5000) + "```\n";
    expect(readingMinutes(`Intro.\n\n${visual}`)).toBe(1);
  });
});

describe("parseArtifactLinkHref", () => {
  it("reads a section after the artifact and version, decoding Markdown's percent-encoding", () => {
    expect(parseArtifactLinkHref("artifact:2ce89926#How it works")).toEqual({
      id: "2ce89926",
      section: "How it works",
    });
    // react-markdown hands links over percent-encoded, as here for "先检查，再给你".
    expect(parseArtifactLinkHref(`artifact:2CE89926:v2#${encodeURIComponent("先检查，再给你")}`)).toEqual({
      id: "2ce89926",
      version: 2,
      section: "先检查，再给你",
    });
  });

  it("keeps plain artifact links as they were and ignores an empty section", () => {
    expect(parseArtifactLinkHref("artifact:2ce89926:v3")).toEqual({ id: "2ce89926", version: 3 });
    expect(parseArtifactLinkHref("artifact:2ce89926#")).toEqual({ id: "2ce89926" });
    expect(parseArtifactLinkHref("artifact:xyz#a")).toBeNull();
  });
});
