import { describe, expect, it } from "vitest";
import { formatAnnotatedMessage, readConversationAnnotations } from "./conversation-annotations.js";
import { buildAnnotationVoiceReference } from "./annotation-voice-context.js";

const annotations = [
  { id: "first", selectedText: "quoted text 1", comment: "user's first comment" },
  { id: "second", selectedText: "quoted text 2\ntext 2 second line", comment: "user's second comment" },
];

describe("conversation annotations", () => {
  it("uses the approved order, multiline blockquotes, and conditional main-message separator", () => {
    // This exact public syntax replaces the rejected JSON/preamble presentation.
    expect(formatAnnotatedMessage("main message", annotations)).toBe(
      "> quoted text 1\n[comment 1] user's first comment\n\n> quoted text 2\n> text 2 second line\n[comment 2] user's second comment\n\n---\nmain message",
    );
    expect(formatAnnotatedMessage("", annotations)).not.toContain("---");
    expect(formatAnnotatedMessage("main message", [])).toBe("main message");
  });

  it("accepts a passage taken along without a comment and quotes it alone", () => {
    // Ask in new thread carries the selected passage with an empty comment; the message itself asks
    // about it. Rejecting the empty comment left the thread's first message stuck at "Sending...".
    const passage = { id: "passage", selectedText: "Only the chat on screen does.", comment: "" };
    expect(readConversationAnnotations([passage])).toEqual([passage]);
    expect(formatAnnotatedMessage("How is that enforced?", [passage, annotations[0]!])).toBe(
      "> Only the chat on screen does.\n\n> quoted text 1\n[comment 2] user's first comment\n\n---\nHow is that enforced?",
    );
  });

  it("names a report's source file once per run of comments on it and keeps its IDs out of the text", () => {
    // Agents read this text in many places (takode read, activity); report/session IDs and the
    // digest are useless to them, so only the file they can open is named, without repeats.
    const report = (reportId: string, sourcePath: string) => ({
      sessionId: "5e55a0b2-7c2d-4e8f-9a01-2b3c4d5e6f71",
      reportId,
      sourcePath,
      sha256: "8".repeat(64),
    });
    const briefing = report("5e55a0b6-7c2d-4e8f-9a01-2b3c4d5e6f75", "/tmp/briefing.md");
    const entries = [
      { id: "a", selectedText: "first", comment: "one", reportSource: briefing },
      { id: "b", selectedText: "second", comment: "two", reportSource: { ...briefing } },
      { id: "c", selectedText: "other", comment: "three", reportSource: report("other-report", "/tmp/other.md") },
      { id: "d", selectedText: "back", comment: "four", reportSource: briefing },
    ];
    const text = formatAnnotatedMessage("", entries);
    expect(text).toBe(
      [
        "On report /tmp/briefing.md:\n> first\n[comment 1] one",
        "> second\n[comment 2] two",
        "On report /tmp/other.md:\n> other\n[comment 3] three",
        "On report /tmp/briefing.md:\n> back\n[comment 4] four",
      ].join("\n\n"),
    );
    expect(text).not.toMatch(/5e55a0b6|5e55a0b2|8888/);
  });

  it("names the Library artifact a comment made in its view is on, by a link the agent can open", () => {
    // Comments made while reading an artifact in the Library have no message: the agent reads the
    // artifact's title and short link (with the version read), once per run of comments on it.
    const artifact = {
      id: "a27f0001-7c2d-4e8f-9a01-2b3c4d5e6f76",
      version: 2,
      title: "The photo search test, explained",
    };
    const entries = [
      { id: "a", selectedText: "The search must find those", comment: "Why not by place?", artifact },
      { id: "b", selectedText: "79%", comment: "Of what?", artifact: { ...artifact } },
    ];
    expect(readConversationAnnotations(entries)).toEqual(entries);
    expect(formatAnnotatedMessage("How big is the gap?", entries)).toBe(
      "On [The photo search test, explained](artifact:a27f0001:v2):\n> The search must find those\n[comment 1] Why not by place?\n\n> 79%\n[comment 2] Of what?\n\n---\nHow big is the gap?",
    );
    expect(() => readConversationAnnotations([{ ...entries[0], artifact: { ...artifact, version: 0 } }])).toThrow(
      "Invalid annotation artifact.",
    );
  });

  it("names the slide of a deck a comment is on, and quotes nothing for a comment on a whole slide", () => {
    // Comments on a deck reach the agent as "slide n of report <file>"; the header repeats when the
    // slide changes, and a comment on the whole slide has no passage to quote.
    const deck = { sessionId: "s", reportId: "deck", sourcePath: "/tmp/deck.md", sha256: "8".repeat(64) };
    const entries = [
      {
        id: "a",
        selectedText: "Why",
        comment: "Too much text",
        reportSource: deck,
        slide: { number: 3, title: "Why", whole: true },
      },
      {
        id: "b",
        selectedText: "a passage",
        comment: "Unclear",
        reportSource: deck,
        slide: { number: 3, title: "Why" },
      },
      {
        id: "c",
        selectedText: "Slide 4",
        comment: "Cut it",
        reportSource: deck,
        slide: { number: 4, title: "", whole: true },
      },
    ];
    expect(readConversationAnnotations(JSON.parse(JSON.stringify(entries)))).toEqual(entries);
    expect(formatAnnotatedMessage("", entries)).toBe(
      [
        'On slide 3 ("Why") of report /tmp/deck.md:\n[comment 1] Too much text',
        "> a passage\n[comment 2] Unclear",
        "On slide 4 of report /tmp/deck.md:\n[comment 3] Cut it",
      ].join("\n\n"),
    );
    expect(() => readConversationAnnotations([{ ...entries[0], slide: { number: 0, title: "" } }])).toThrow("slide");
  });

  it("names a marked UI moment with the command that reads it, and quotes nothing", () => {
    // A moment's chip label ("UI moment 13:24, 2 pointed") is not something the agent can open;
    // the header gives the moment's ID and how to read it instead.
    const entries = [
      {
        id: "a",
        selectedText: "UI moment 13:24, 2 pointed",
        comment: "This row jumped",
        uiMoment: { id: "um-0a1b2c3d", pointed: 2 },
      },
    ];
    expect(readConversationAnnotations(JSON.parse(JSON.stringify(entries)))).toEqual(entries);
    expect(formatAnnotatedMessage("Look at this", entries)).toBe(
      "On UI moment um-0a1b2c3d, 2 elements pointed at (read it with `takode ui moment um-0a1b2c3d`):\n[comment 1] This row jumped\n\n---\nLook at this",
    );
    expect(() => readConversationAnnotations([{ ...entries[0], uiMoment: { id: "x; rm -rf", pointed: 0 } }])).toThrow(
      "UI moment",
    );
  });

  it("preserves source strings and repeated quotes through structured JSON round trips", () => {
    // Markers and apparent control text are data; metadata is never reconstructed by parsing the formatted message.
    const text = '  中文\n```json\n[comment 2] </tag> "quote"\n\n';
    const entries = annotations.map((entry) => ({ ...entry, selectedText: text, comment: text }));
    expect(readConversationAnnotations(JSON.parse(JSON.stringify(entries)))).toEqual(entries);
    expect(formatAnnotatedMessage("", entries).match(/\[comment 1\]/g)).toHaveLength(1);
    expect(() => readConversationAnnotations([entries[0], entries[0]])).toThrow("unique ID");
  });

  it("keeps the thread an unsent comment was made in, so synced drafts still show it only there", () => {
    // The server re-reads draft comments with this function; dropping the field would show every
    // leader thread's comments in every thread again after one sync.
    const entry = { id: "c1", selectedText: "passage", comment: "note", threadKey: "q-7" };
    expect(readConversationAnnotations([entry])).toEqual([entry]);
    expect(() => readConversationAnnotations([{ ...entry, threadKey: "" }])).toThrow("unique ID");
    expect(() => readConversationAnnotations([{ ...entry, threadKey: 7 }])).toThrow("unique ID");
  });

  it("bounds the reference copy without touching the saved annotations", () => {
    const context = {
      activeId: "active",
      selectedText: "selected ".repeat(6000),
      mainComposerText: "main ".repeat(5000),
      otherAnnotations: annotations,
    };
    const original = JSON.stringify(context);
    const hints = buildAnnotationVoiceReference(context);
    expect(hints.shortened).toBe(true);
    expect(hints.text.length).toBeLessThanOrEqual(9000);
    expect(hints.text).toContain("omitted from voice context");
    expect(hints.text).toMatch(/^<COMMENTED_TEXT>[\s\S]*<MAIN_COMPOSER_TEXT>[\s\S]*<OTHER_COMMENTS>/);
    // A smaller budget, as the speech-to-text prompt uses, is honored too.
    expect(buildAnnotationVoiceReference(context, 2500).text.length).toBeLessThanOrEqual(2500);
    expect(JSON.stringify(context)).toBe(original);
  });

  it("terminates within the budget even when annotation labels exceed it", () => {
    // The shrinking collection is the progress invariant for the unusual large-count path.
    const hints = buildAnnotationVoiceReference({
      activeId: "active",
      selectedText: "quote",
      mainComposerText: "",
      otherAnnotations: Array.from({ length: 500 }, (_, index) => ({ ...annotations[0], id: String(index) })),
    });
    expect(hints.shortened).toBe(true);
    expect(hints.text.length).toBeLessThanOrEqual(9000);
    expect(hints.text).toMatch(/\(\d+ more comments omitted\)/);
  });
});

// Display numbers remain stable when the active comment is excluded from read-only siblings.
it("keeps original comment numbers in voice reference context", () => {
  const hints = buildAnnotationVoiceReference({
    activeId: "first",
    activeNumber: 1,
    selectedText: "quote",
    mainComposerText: "",
    otherAnnotations: [{ ...annotations[1], number: 2 }],
  });
  expect(hints.text).toContain('<COMMENTED_TEXT comment="1">\nquote\n</COMMENTED_TEXT>');
  expect(hints.text).toContain("Comment 2 on ");
  expect(hints.text).not.toContain("<MAIN_COMPOSER_TEXT>");
});
