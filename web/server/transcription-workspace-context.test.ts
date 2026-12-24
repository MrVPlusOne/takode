import { describe, expect, it, vi } from "vitest";
import type { ActivityThread } from "./activity-stream.js";
import {
  buildWorkspaceVocabulary,
  extractKeyTerms,
  rankTermsFor,
  recentActivityLines,
  sttVocabulary,
  workspaceEnhancerBlocks,
  workspaceSttLines,
  WorkspaceVocabularyCache,
  type WorkspaceVocabulary,
} from "./transcription-workspace-context.js";

const HOUR = 3600_000;
const NOW = Date.UTC(2026, 9, 20, 20, 0, 0);

function thread(
  sessionId: string,
  messages: Array<[hoursAgo: number, role: "user" | "answer", text: string]>,
  threadKey?: string,
): ActivityThread {
  return {
    session: null,
    sessionId,
    sessionName: sessionId,
    space: "Work",
    ...(threadKey ? { thread: threadKey } : {}),
    messages: messages.map(([hoursAgo, role, text], index) => ({ role, index, at: NOW - hoursAgo * HOUR, text })),
  };
}

describe("extractKeyTerms", () => {
  it("picks names, acronyms, words with digits and joined names, ranked by weighted count", () => {
    // Validates the word rules on dictation-shaped text: names in mid-sentence, digit words,
    // joined dataset names and acronyms qualify; plain English words never do.
    const terms = extractKeyTerms(
      [
        { text: "Ask Tianle about the synth-QA mix for the 13B run on Cobalt.", weight: 2 },
        { text: "The 13B run uses synth-QA and app_telemetry; ETL is done.", weight: 1 },
        { text: "Tianle said ETL finished on Cobalt.", weight: 1 },
      ],
      100,
    );
    expect(terms).toEqual(expect.arrayContaining(["Tianle", "synth-QA", "13B", "Cobalt", "ETL"]));
    expect(terms.slice(0, 3)).toEqual(expect.arrayContaining(["13B", "synth-QA"]));
    expect(terms).not.toContain("Ask");
    expect(terms).not.toContain("run");
  });

  it("requires a weight of 2, so a word seen once in an agent answer is not a term", () => {
    expect(extractKeyTerms([{ text: "Then Haoran replied.", weight: 1 }], 100)).toEqual([]);
    expect(extractKeyTerms([{ text: "Then Haoran replied.", weight: 2 }], 100)).toEqual(["Haoran"]);
  });

  it("skips capitalized words that are usually written in lowercase", () => {
    // "Restart" is a UI label capitalized at the start of lines; the text also uses "restart".
    const terms = extractKeyTerms(
      [
        { text: "Press Restart Server, then restart the run. We restart often; restart is fine.", weight: 2 },
        { text: "Then Mira checked it.", weight: 2 },
      ],
      100,
    );
    expect(terms).toContain("Mira");
    expect(terms).not.toContain("Restart");
  });

  it("ignores URLs, Takode links and IDs, hashes, dates, file names, and overlong tokens", () => {
    const terms = extractKeyTerms(
      [
        {
          text: "See [q-12](quest:q-12) and https://Example.com/Path, commit 5f9632f4262983e8 on 2026-10-20 in Composer.test.tsx with an_extremely_long_identifier_name_that_goes_on.",
          weight: 3,
        },
      ],
      100,
    );
    expect(terms).toEqual([]);
  });

  it("drops everyday spoken words, however they are capitalized", () => {
    // "Yes" and "Main" pass the capitalization rules (mid-sentence capitals, UI labels) but any
    // recognizer knows them; names and jargon used the same way stay.
    const terms = extractKeyTerms(
      [
        { text: "Then Yes was the answer. Open the Main tab, then ask Tianle. Why Cobalt?", weight: 2 },
        { text: "Again Yes and Main, and Tianle on Cobalt.", weight: 2 },
      ],
      100,
    );
    expect(terms).toEqual(expect.arrayContaining(["Tianle", "Cobalt"]));
    expect(terms).not.toEqual(expect.arrayContaining(["Yes"]));
    expect(terms).not.toContain("Main");
    expect(terms).not.toContain("Why");
  });

  it("drops terms that repeat other candidates or are ordinary phrases", () => {
    // Plurals of candidates or excluded words, adjective forms and joins of candidates repeat a term
    // already picked; capitalized ordinary hyphenated words and counted words are plain English.
    const text =
      "Use the GPU and GPUs with SDK and SDK-style LLM and LLM-based APIs, 13B and 70B and 13B-vs-70B. One-time Read-aloud 3-hourly from 8,096-character text.";
    const terms = extractKeyTerms([{ text, weight: 2 }], 100);
    expect(terms).toEqual(expect.arrayContaining(["GPU", "SDK", "LLM", "13B", "70B"]));
    for (const noise of [
      "GPUs",
      "SDK-style",
      "LLM-based",
      "APIs",
      "13B-vs-70B",
      "One-time",
      "Read-aloud",
      "3-hourly",
      "096-character",
    ])
      expect(terms).not.toContain(noise);
  });

  it("drops one- and two-character terms, but still treats them as repeated in plurals", () => {
    // MB, AI and T7 are mostly noise; three-letter acronyms (MCP) stay. CCs is the plural of a dropped term.
    const terms = extractKeyTerms([{ text: "The MB and KB of AI on T7 for MCP, with CC and CCs.", weight: 2 }], 100);
    expect(terms).toEqual(["MCP"]);
  });

  it("leaves out words the caller already knows, and their repeats, so other terms take the slots", () => {
    // Known words are the user's own vocabulary, lowercased: matched whatever their case in the text.
    const texts = [{ text: "Then Takode, Codex, Codex-style Takodes, Tianle and Cobalt.", weight: 2 }];
    expect(extractKeyTerms(texts, 2, new Set(["takode", "codex"]))).toEqual(["Tianle", "Cobalt"]);
  });

  it("keeps joined names whose parts are not all candidates", () => {
    const terms = extractKeyTerms([{ text: "The QA set and synth-QA, SWE and SWE-bench.", weight: 2 }], 100);
    expect(terms).toEqual(expect.arrayContaining(["synth-QA", "SWE-bench"]));
  });

  it("returns at most `limit` terms", () => {
    const text = Array.from({ length: 30 }, (_, i) => `T${i}0`).join(" ");
    expect(extractKeyTerms([{ text, weight: 2 }], 10)).toHaveLength(10);
  });
});

describe("buildWorkspaceVocabulary", () => {
  it("keeps recent uncancelled quests and picks terms from the quests and the whole activity window", () => {
    const vocabulary = buildWorkspaceVocabulary({
      now: NOW,
      quests: [
        { title: "Old quest", createdAt: NOW - 30 * 24 * HOUR },
        { title: "Analyze synth-QA signals", tldr: "How T7 uses synth-QA", createdAt: NOW - 2 * HOUR },
        { title: "Cancelled quest", cancelled: true, createdAt: NOW - HOUR },
        // Created long ago but completed yesterday: recent by its status change.
        { title: "Audit Quokka rows", createdAt: NOW - 20 * 24 * HOUR, statusChangedAt: NOW - 24 * HOUR },
      ],
      activity: [
        thread("a", [[48, "user", "Two days ago Cobalt was down and Cobalt came back."]]),
        thread("b", [[2, "user", "I asked Tianle about the run."]], "q-7"),
      ],
    });
    expect(vocabulary.questTitles).toEqual(["Analyze synth-QA signals", "Audit Quokka rows"]);
    expect(vocabulary.terms).toEqual(expect.arrayContaining(["synth-QA", "Cobalt", "Tianle", "Quokka"]));
  });

  it("leaves out terms already in the user's custom vocabulary, whatever their case", () => {
    const vocabulary = buildWorkspaceVocabulary({
      now: NOW,
      quests: [],
      activity: [thread("a", [[1, "user", "Ask Tianle whether Cobalt and QUOKKA are up."]])],
      customVocabulary: "Takode, cobalt , Quokka",
    });
    expect(vocabulary.terms).toEqual(["Tianle"]);
  });
});

describe("recentActivityLines", () => {
  it("lists messages newest first, keeps links as written and drops the dictated thread's own lines", () => {
    // Links stay: their text carries names, and stripping them left empty "( )" and "[ ]" behind.
    const activity = [
      thread("a", [[3, "user", "In main."]]),
      thread("a", [[1, "user", "In the quest thread."]], "q-7"),
      thread("b", [[2, "answer", "See [the plan](file:docs/plan.md) from\n[q-7](quest:q-7)."]]),
    ];
    expect(recentActivityLines(activity)).toEqual([
      "[user] In the quest thread.",
      "[agent] See [the plan](file:docs/plan.md) from [q-7](quest:q-7).",
      "[user] In main.",
    ]);
    expect(recentActivityLines(activity, { sessionId: "a", threadKey: "main" })).toEqual([
      "[user] In the quest thread.",
      "[agent] See [the plan](file:docs/plan.md) from [q-7](quest:q-7).",
    ]);
  });
});

describe("workspace renderers", () => {
  const context = {
    questTitles: ["Analyze synth-QA signals", "Audit Quokka rows"],
    activity: Array.from({ length: 50 }, (_, i) => `[user] ${"x".repeat(i === 0 ? 3000 : 200)} ${i}`),
    terms: ["synth-QA", "Quokka"],
  };

  it("keeps the enhancer activity within its budget and lists the quest titles", () => {
    const [quests, activity] = workspaceEnhancerBlocks(context);
    expect(quests).toBe(
      "<RECENT_QUESTS>\nRecent quests: Analyze synth-QA signals; Audit Quokka rows\n</RECENT_QUESTS>",
    );
    expect(activity!.length).toBeLessThanOrEqual(5200);
    // The long first line is cut to the enhancer's line length, not dropped.
    expect(activity).toContain(`[user] ${"x".repeat(1100)}`);
    expect(activity).not.toContain("x".repeat(1300));
    expect(workspaceEnhancerBlocks(undefined)).toEqual([]);
  });

  it("gives speech-to-text the quest line and shorter, bounded activity lines", () => {
    const { questLine, activityLines } = workspaceSttLines(context);
    expect(questLine).toBe("Recent quests: Analyze synth-QA signals; Audit Quokka rows");
    expect(activityLines.join("\n").length).toBeLessThanOrEqual(3000);
    expect(activityLines[0]!.length).toBeLessThanOrEqual(400);
  });
});

describe("term ranking for one request", () => {
  it("moves terms of the current topic to the front, matching whole words only", () => {
    const terms = ["Cobalt", "Quokka", "Ruoxi", "13B"];
    expect(rankTermsFor(terms, "Run it on Ruoxi's pool with the 13B model, not 13Bx.")).toEqual([
      "Ruoxi",
      "13B",
      "Cobalt",
      "Quokka",
    ]);
    expect(rankTermsFor(terms, "QuokkaX only")).toEqual(terms);
  });

  it("caps the speech-to-text vocabulary at 48 entries but never drops the user's own terms", () => {
    // 108 keywords diluted the recognizer in real replays; the user's Settings vocabulary always comes first.
    const terms = Array.from({ length: 100 }, (_, i) => `Term${i}`);
    const list = sttVocabulary("Takode, Claude Code", { terms })!.split(", ");
    expect(list).toHaveLength(48);
    expect(list.slice(0, 3)).toEqual(["Takode", "Claude Code", "Term0"]);
    const own = Array.from({ length: 60 }, (_, i) => `Own${i}`).join(", ");
    expect(sttVocabulary(own, { terms })!.split(", ")).toHaveLength(60);
    expect(sttVocabulary(undefined, { terms: [] })).toBeUndefined();
    expect(sttVocabulary(undefined, undefined)).toBeUndefined();
  });

  it("puts phrases misheard before right after the user's own terms", () => {
    // Replays showed the keyword helps most early in the list.
    const misheard = [{ phrase: "tool call", heardAs: ["two cores"] }];
    expect(sttVocabulary("Takode", { terms: ["Cobalt", "Tianle"], misheard })).toBe(
      "Takode, tool call, Cobalt, Tianle",
    );
  });
});

describe("WorkspaceVocabularyCache", () => {
  const MAX_AGE = 10 * 60_000;
  const vocabulary = (term: string): WorkspaceVocabulary => ({ questTitles: [], terms: [term] });
  /** A build the test finishes by hand, to tell whether a caller waited for it. */
  function deferredBuild(term: string) {
    let finish!: () => void;
    let fail!: (error: Error) => void;
    const build = vi.fn(
      () =>
        new Promise<WorkspaceVocabulary>((resolve, reject) => {
          finish = () => resolve(vocabulary(term));
          fail = reject;
        }),
    );
    return { build, finish: () => finish(), fail: (error: Error) => fail(error) };
  }

  it("waits for a space's first build and reuses it while fresh", async () => {
    const cache = new WorkspaceVocabularyCache(MAX_AGE);
    const first = deferredBuild("Cobalt");
    const pending = cache.get("Takode", "", first.build, NOW);
    first.finish();
    expect(await pending).toEqual(vocabulary("Cobalt"));

    const unused = vi.fn(async () => vocabulary("Other"));
    expect(await cache.get("Takode", "", unused, NOW + MAX_AGE)).toEqual(vocabulary("Cobalt"));
    expect(unused).not.toHaveBeenCalled();
  });

  it("answers with the old terms past the age limit and swaps in the rebuilt ones when ready", async () => {
    // The rebuild once took 5-21 s, which dictation waited for; now it happens behind the answer.
    const cache = new WorkspaceVocabularyCache(MAX_AGE);
    await cache.get("Takode", "", async () => vocabulary("Cobalt"), NOW);

    const rebuild = deferredBuild("Tianle");
    expect(await cache.get("Takode", "", rebuild.build, NOW + MAX_AGE + 1)).toEqual(vocabulary("Cobalt"));
    // A second request during the rebuild neither waits nor starts another build.
    expect(await cache.get("Takode", "", rebuild.build, NOW + MAX_AGE + 2)).toEqual(vocabulary("Cobalt"));
    expect(rebuild.build).toHaveBeenCalledTimes(1);

    rebuild.finish();
    await vi.waitFor(async () =>
      expect(await cache.get("Takode", "", rebuild.build, NOW + MAX_AGE + 3)).toEqual(vocabulary("Tianle")),
    );
    expect(rebuild.build).toHaveBeenCalledTimes(1);
  });

  it("keeps the old terms when a rebuild fails and tries again on the next request", async () => {
    const cache = new WorkspaceVocabularyCache(MAX_AGE);
    await cache.get("Takode", "", async () => vocabulary("Cobalt"), NOW);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failing = deferredBuild("never");
    await cache.get("Takode", "", failing.build, NOW + MAX_AGE + 1);
    failing.fail(new Error("quest store unavailable"));
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    warn.mockRestore();

    const retry = vi.fn(async () => vocabulary("Tianle"));
    expect(await cache.get("Takode", "", retry, NOW + MAX_AGE + 2)).toEqual(vocabulary("Cobalt"));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("waits for a rebuild when the user's vocabulary changed, since the terms leave it out", async () => {
    const cache = new WorkspaceVocabularyCache(MAX_AGE);
    await cache.get("Takode", "Cobalt", async () => vocabulary("Tianle"), NOW);
    const rebuild = deferredBuild("Ruoxi");
    const pending = cache.get("Takode", "Cobalt, Tianle", rebuild.build, NOW + 1);
    rebuild.finish();
    expect(await pending).toEqual(vocabulary("Ruoxi"));
  });

  it("forgets a failed first build so the next request builds again", async () => {
    const cache = new WorkspaceVocabularyCache(MAX_AGE);
    await expect(
      cache.get("Takode", "", async () => Promise.reject(new Error("quest store unavailable")), NOW),
    ).rejects.toThrow("quest store unavailable");
    expect(await cache.get("Takode", "", async () => vocabulary("Cobalt"), NOW + 1)).toEqual(vocabulary("Cobalt"));
  });
});
