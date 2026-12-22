import { afterEach, describe, expect, it, vi } from "vitest";
import { printSessionInstructions, splitInstructionSections } from "./takode-info-instructions.js";

const PROMPT = [
  "## Waiting",
  "End your turn.",
  "```bash",
  "# not a heading",
  "```",
  "",
  "# Batch",
  "Stop when done.",
].join("\n");

async function output(section: string | true): Promise<string> {
  const lines: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));
  vi.stubGlobal("fetch", async () =>
    Response.json({ prompt: PROMPT, skills: ["quest"], phaseBriefs: ["~/phases/work/assignee.md"] }),
  );
  await printSessionInstructions("http://localhost:1/api", "12", section);
  return lines.join("\n");
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("takode info --instructions", () => {
  it("splits at headings outside code fences", () => {
    expect(splitInstructionSections(PROMPT).map(({ heading }) => heading)).toEqual(["Waiting", "Batch"]);
  });

  // The whole text runs to tens of thousands of characters, so the default must not print it.
  it("prints an outline by default, with the skills and briefs the session opened", async () => {
    const text = await output(true);
    expect(text).toMatch(/\d+ {2}Waiting/);
    expect(text).not.toContain("End your turn.");
    expect(text).toContain("Skills it opened: quest");
    expect(text).toContain("Phase briefs it opened: ~/phases/work/assignee.md");
  });

  it("prints one section by part of its heading, and everything on request", async () => {
    expect(await output("wait")).toBe("## Waiting\nEnd your turn.\n```bash\n# not a heading\n```");
    expect(await output("all")).toBe(PROMPT);
  });
});
