import { describe, expect, it } from "vitest";
import { parseQuietMarkerLine, extractQuietMarkerFromText } from "./quiet-turn-marker.js";
import { markerLineText, parseQuestQuizDirectiveLine } from "./marker-lines.js";
import { extractThreadStatusMarkersFromText, parseThreadStatusMarkerLine } from "./thread-status-marker.js";
import { parseCommandThreadComment, parseThreadTextPrefix } from "./thread-routing.js";

// GPT-6.3 Astra sometimes ends a marker line with U+2063 INVISIBLE SEPARATOR, which `trim()` keeps:
// the marker then showed as text and never took effect (a Codex leader hit it 15 times). Every line
// marker agents write goes through one rule that ignores invisible characters at a marker's edges.
const SEP = "\u2063";
const ZWSP = "\u200B";
const BOM = "\uFEFF";

describe("marker lines with invisible characters", () => {
  it("recognizes status, quiet and quiz markers with invisible characters at either edge", () => {
    const status = `{[(Thread Waiting: q-335 | Held-out starter intake and trial validation continue)]}${SEP}`;
    expect(parseThreadStatusMarkerLine(status)).toMatchObject({
      kind: "waiting",
      target: { threadKey: "q-335" },
      summary: "Held-out starter intake and trial validation continue",
    });
    expect(parseThreadStatusMarkerLine(`${ZWSP}{[(Thread Ready: main | done)]}`)).toMatchObject({ kind: "ready" });
    expect(parseQuietMarkerLine(`{[(Quiet: nothing new)]}${SEP} `)).toBe("nothing new");
    expect(parseQuestQuizDirectiveLine(`${BOM}{[(Quest Quiz: Q-12)]}${SEP}`)).toBe("q-12");
  });

  it("removes such marker lines from the shown text, leaving no invisible remainder", () => {
    const text = `Checked the intake.\n{[(Thread Waiting: q-335 | trial validation)]}${SEP}`;
    const status = extractThreadStatusMarkersFromText(text);
    expect(status.text).toBe("Checked the intake.");
    expect(status.markers).toHaveLength(1);
    expect(extractQuietMarkerFromText(`Done.\n{[(Quiet: routine)]}${SEP}`)).toEqual({
      text: "Done.",
      summary: "routine",
    });
  });

  it("reads routing markers with invisible characters before or after them", () => {
    const answer = parseThreadTextPrefix(`${SEP}[thread:q-335:A:u4]${SEP} The trial passed.`);
    expect(answer).toMatchObject({
      ok: true,
      target: { threadKey: "q-335" },
      role: "answer",
      body: "The trial passed.",
    });
    const commentary = parseThreadTextPrefix(`[thread:main:C]${SEP}\nStill checking.`);
    expect(commentary).toMatchObject({ ok: true, role: "commentary", body: "Still checking." });
    expect(parseCommandThreadComment(`# thread:q-335${SEP}\nls`)).toMatchObject({ threadKey: "q-335" });
  });

  it("leaves ordinary text alone, including emoji joined by zero-width joiners", () => {
    const family = "\u{1F469}\u200D\u{1F469}\u200D\u{1F467}";
    expect(markerLineText(`  ${family}  `)).toBe(family);
    const text = `A family: ${family}\nNo marker here.`;
    expect(extractThreadStatusMarkersFromText(text)).toEqual({ text, markers: [] });
    expect(extractQuietMarkerFromText(text)).toEqual({ text, summary: null });
    // A marker only inside other text is still no marker.
    expect(parseThreadStatusMarkerLine(`See {[(Thread Ready: main | done)]}${SEP}`)).toBeNull();
  });
});
