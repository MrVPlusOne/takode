// @vitest-environment jsdom
import { act, render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeMarkdownReportFixture, makeSharedDraftFixture } from "../../shared/test-fixtures/markdown-report.js";
import { makeGuidedReviewReportFixture } from "../../shared/test-fixtures/guided-review.js";
import { buildThreadWindowSync } from "../../shared/thread-window.js";
import { readConversationAnnotations } from "../../shared/conversation-annotations.js";
import { normalizeHistoryMessageToChatMessages } from "../utils/history-message-normalization.js";
import { groupIntoTurns } from "../hooks/use-feed-model.js";
import { useStore } from "../store.js";
import { MessageBubble } from "./MessageBubble.js";
import { captureAnnotationSource, resolveAnnotationRange } from "./annotation-passages.js";
import { ComposerAnnotations } from "./ComposerAnnotations.js";
import { MarkdownContent } from "./MarkdownContent.js";
import { useLibraryNav } from "../utils/library-nav.js";
import { useReportSectionRequest } from "../utils/report-section-request.js";
import { applySessionDraftWrite } from "../../server/bridge/session-drafts-controller.js";
import { applySessionDraftsSnapshot, flushPendingDrafts, resetDraftSyncForTests } from "../draft-sync.js";

// Unsent report comments are part of the composer draft, which the server keeps for
// every browser of the user; this in-memory server uses the real draft controller.
const draftServer = vi.hoisted(() => ({ session: { id: "", notifications: [], drafts: undefined as any } }));
vi.mock("../api/session-drafts.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/session-drafts.js")>()),
  writeSessionDraft: async (_sessionId: string, request: any) => {
    const result = applySessionDraftWrite(draftServer.session, request, {
      broadcastToBrowsers: () => {},
      persistSession: () => {},
    });
    if (!result.ok) throw new Error(result.error);
    return result.change;
  },
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useStore.setState({ composerDrafts: new Map(), annotationEditor: null });
  localStorage.clear();
});

describe("saved Markdown reports", () => {
  it("restores saved unsent comments and exact anchors after a page reload, then retires them after send", async () => {
    // Simulate reload by clearing the in-memory store and draft sync, then applying the server's drafts
    // the way the next subscribe snapshot does.
    const source = makeMarkdownReportFixture().source;
    draftServer.session = { id: source.sessionId, notifications: [], drafts: undefined };
    const draft = {
      text: "Follow up",
      images: [],
      annotations: [
        {
          id: "comment",
          selectedText: "one hour",
          comment: "Why?",
          sourceMessageId: source.reportId,
          sourceAnchor: { scopeIndex: 0, start: 8, end: 16, text: "one hour" },
          reportSource: source,
        },
      ],
    };
    act(() => useStore.getState().setComposerDraft(source.sessionId, draft));
    flushPendingDrafts();
    await vi.waitFor(() => expect(draftServer.session.drafts?.composer).toBeDefined());
    resetDraftSyncForTests();
    useStore.setState({ composerDrafts: new Map() });
    applySessionDraftsSnapshot(source.sessionId, draftServer.session.drafts);
    expect(useStore.getState().composerDrafts.get(source.sessionId)).toEqual(draft);
    act(() => useStore.getState().clearComposerDraft(source.sessionId));
    await vi.waitFor(() => expect(draftServer.session.drafts?.composer).toBeUndefined());
    resetDraftSyncForTests();
  });

  it.each([false, true])("keeps the complete report visible in collapsed feeds, leader=%s", (leader) => {
    // Use server-produced selected-window entries, not a frontend-only invented route shape.
    const report = makeMarkdownReportFixture();
    report.content += "\n[thread:q-99:C]\n{[(Thread Ready: q-99 | literal report text)]}\n";
    const window = buildThreadWindowSync({
      messageHistory: [report],
      threadKey: report.threadKey,
      fromItem: -1,
      itemCount: 2,
      sectionItemCount: 1,
      visibleItemCount: 2,
    });
    const messages = window.entries.flatMap((entry) =>
      normalizeHistoryMessageToChatMessages(entry.message, entry.history_index),
    );
    expect(messages[0].content).toBe(report.content);
    const turns = groupIntoTurns(
      messages.map((msg) => ({ kind: "message" as const, msg })),
      leader,
    );
    expect(
      turns[0].collapsedEntries?.some(
        (entry) => entry.kind === "entry" && entry.entry.kind === "message" && entry.entry.msg.id === report.id,
      ),
    ).toBe(true);
    expect(turns[0].responseEntry).toBeNull();
    render(
      <div data-message-id={report.id} data-message-role="assistant">
        <MessageBubble message={messages[0]} sessionId={report.source.sessionId} />
      </div>,
    );
    expect(screen.getByText("Final source detail retained.")).toBeTruthy();
    expect(screen.getAllByRole("table")).toHaveLength(35);
    expect(screen.getByRole("link", { name: "source 35" }).getAttribute("href")).toBe("https://example.com/updates/35");
    expect(screen.getByText(/literal report text/)).toBeTruthy();
  });

  it("renders HTML inertly and restores the exact repeated passage after remount", () => {
    const report = makeMarkdownReportFixture();
    report.content =
      "# Report\n\nRepeated **passage**.\n\nRepeated **passage**.\n\n<script>window.reportExecuted=true</script>";
    const [message] = normalizeHistoryMessageToChatMessages(report, 0);
    const view = render(
      <div data-message-id={report.id} data-message-role="assistant">
        <MessageBubble message={message} sessionId={report.source.sessionId} />
      </div>,
    );
    expect(view.container.querySelector("script")).toBeNull();
    const paragraph = view.container.querySelectorAll(".markdown-body p")[1];
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const captured = captureAnnotationSource(range);
    const annotation = {
      id: "comment",
      selectedText: range.toString(),
      comment: "Explain the second occurrence.",
      ...captured,
    };
    expect(captured.reportSource).toEqual(report.source);
    expect(readConversationAnnotations([annotation])[0]).toEqual(annotation);
    view.unmount();
    const next = render(
      <div data-message-id={report.id} data-message-role="assistant">
        <MessageBubble message={message} sessionId={report.source.sessionId} />
      </div>,
    );
    const restored = resolveAnnotationRange(next.container.querySelector("[data-message-id]")!, annotation);
    expect(restored?.toString()).toBe(annotation.selectedText);
    expect(restored?.startContainer.parentElement?.closest("p")).toBe(
      next.container.querySelectorAll(".markdown-body p")[1],
    );
  });

  it("keeps malformed relative links readable without breaking the rest of the report", () => {
    // Invalid escaping is permitted in source text and must not throw during path resolution.
    const report = makeMarkdownReportFixture();
    report.source.sourcePath = "/project/report #1/daily.md";
    report.content = "[malformed](relative%zz.md)\n\nLast paragraph remains visible.";
    const [message] = normalizeHistoryMessageToChatMessages(report, 0);
    render(<MessageBubble message={message} sessionId={report.source.sessionId} />);
    expect(screen.getByRole("link", { name: "malformed" })).toBeTruthy();
    expect(screen.getByText("Last paragraph remains visible.")).toBeTruthy();
  });

  it("lists saved report comments in the composer without asking who receives them", () => {
    // Report comments go to the session showing the report, like any other comment, so the
    // composer shows the saved comment and no recipient choice.
    const report = makeMarkdownReportFixture();
    useStore.getState().setComposerDraft(report.source.sessionId, {
      text: "",
      images: [],
      annotations: [
        { id: "a", selectedText: "one hour", comment: "Why?", sourceMessageId: report.id, reportSource: report.source },
      ],
    });
    render(<ComposerAnnotations sessionId={report.source.sessionId} threadKey={report.threadKey} />);
    expect(screen.getByRole("button", { name: "Comment 1" }).textContent).toContain("Why?");
    expect(screen.queryByLabelText("Report comment recipient")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("opens full screen from its header and keeps the Library, copying and export in More", async () => {
    // The Library button and the full-screen button both opened the report, so the header keeps
    // full screen and Read aloud; the Library, Copy Markdown and the exports moved to More. A PDF
    // export sends the report as a standalone light page to the server and downloads the file.
    const report = makeMarkdownReportFixture();
    report.content = "# Daily engineering report\n\nThe cache expires after **one hour**.";
    const [message] = normalizeHistoryMessageToChatMessages(report, 0);
    message.metadata = {
      ...message.metadata,
      artifacts: [{ id: "artifact-r", kind: "report", title: "Daily engineering report", version: 2, versionCount: 2 }],
    };
    const fetchMock = vi.fn(async () => new Response("%PDF-", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const createObjectURL = vi.fn(() => "blob:report");
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
    render(<MessageBubble message={message} sessionId={report.source.sessionId} />);

    expect(screen.getByRole("button", { name: "Full screen" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /in Library/ })).toBeNull();
    fireEvent.click(screen.getByTestId("card-more-menu"));
    expect(screen.getByRole("button", { name: "Open version 2 of 2 in Library" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy Markdown" })).toBeTruthy();
    // Download (the Markdown as written) sits beside Export, whose submenu has the converted formats.
    expect(screen.getByRole("button", { name: "Download (.md)" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    expect(
      ["PDF (.pdf)", "Image (.png)", "Web page (.html)"].map((name) => !!screen.getByRole("button", { name })),
    ).toEqual([true, true, true]);
    expect(screen.queryByRole("button", { name: "Markdown (.md)" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "PDF (.pdf)" }));

    await waitFor(() => expect(createObjectURL).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/exports/document");
    const body = JSON.parse(String(init.body)) as { html: string; format: string };
    expect(body.format).toBe("pdf");
    expect(body.html).toContain("<title>Daily engineering report</title>");
    expect(body.html).toContain("one hour");
    // Controls stay out of the export.
    expect(body.html).not.toContain("More options");
  });

  it("stars a report or a guided review from its More menu, as in the Library", () => {
    // The star is the Library's: the item reads Star or Unstar from the message's marker, which the
    // server refreshes after the PATCH. Guided review cards gained a More menu for this.
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const report = makeMarkdownReportFixture();
    const [message] = normalizeHistoryMessageToChatMessages(report, 0);
    message.metadata = {
      ...message.metadata,
      artifacts: [{ id: "artifact-r", kind: "report", title: "Report", version: 1, versionCount: 1 }],
    };
    render(<MessageBubble message={message} sessionId={report.source.sessionId} />);
    fireEvent.click(screen.getByTestId("card-more-menu"));
    fireEvent.click(screen.getByRole("button", { name: "Star" }));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/artifacts/artifact-r",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ starred: true }) }),
    );
    cleanup();

    const [review] = normalizeHistoryMessageToChatMessages(makeGuidedReviewReportFixture(), 0);
    review.metadata = {
      ...review.metadata,
      artifacts: [{ id: "artifact-g", kind: "review", title: "Review", version: 1, versionCount: 1, starred: true }],
    };
    render(<MessageBubble message={review} sessionId="s1" />);
    expect(screen.getByTestId("guided-review-card").contains(screen.getByTestId("card-more-menu"))).toBe(true);
    fireEvent.click(screen.getByTestId("card-more-menu"));
    expect(screen.getByRole("button", { name: "Open in Library" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Unstar" }));
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/artifacts/artifact-g",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ starred: false }) }),
    );
  });

  it("shows a shared draft as its normal draft card, naming the session that wrote it", () => {
    // A leader shares a worker's draft (takode artifact share) as a report; the user sees the same
    // card the draft has in the worker's session, with its Library marker, not a report card.
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const [message] = normalizeHistoryMessageToChatMessages(makeSharedDraftFixture(), 0);
    message.metadata = {
      ...message.metadata,
      artifacts: [{ id: "artifact-draft", kind: "post", title: "Cache rollout update", version: 3, versionCount: 3 }],
    };
    render(<MessageBubble message={message} sessionId="report-host" />);
    expect(screen.getByTestId("shared-draft").textContent).toContain("Draft by #7");
    const card = screen.getByTestId("draft-post-card");
    expect(screen.getAllByTestId("draft-post-part")).toHaveLength(2);
    expect(card.textContent).toContain("Hit rate settled at 92%");
    expect(screen.getByTestId("draft-post-destination").textContent).toContain("#cache-rollout thread");
    expect(screen.queryByText("Markdown report")).toBeNull();
    // Its More menu is the Library artifact's, opened at the shared version.
    fireEvent.click(screen.getByTestId("card-more-menu"));
    expect(screen.getByRole("button", { name: "Open version 3 of 3 in Library" })).toBeTruthy();
  });

  it("names the session that wrote a shared report and reads its pictures there", async () => {
    // A leader shares a worker's report (takode artifact share): it keeps the report card, says
    // whose report it is, and its pictures (beside the report's file) load through the worker.
    const report = makeMarkdownReportFixture();
    delete report.source.responsibleWorkerId;
    report.content = "# Print results\n\n![benchy](photos/benchy.jpg)";
    report.sharedReport = { artifactId: "artifact-r", version: 2, sessionId: "print-worker", sessionNum: 7 };
    const [message] = normalizeHistoryMessageToChatMessages(report, 0);
    render(<MessageBubble message={message} sessionId={report.source.sessionId} />);
    expect(screen.getByText("Report by")).toBeTruthy();
    expect(screen.getByText("#7")).toBeTruthy();
    // The picture shows once the file's version is known (its URL names it).
    const image = await screen.findByAltText("benchy");
    expect(Object.fromEntries(new URL(image.getAttribute("src")!, "http://x").searchParams)).toMatchObject({
      path: "/project/reports/photos/benchy.jpg",
      sessionId: "print-worker",
    });
  });

  describe("a report or draft whose thread lacks the newest version", () => {
    // Dec 21, 2026: a report was corrected twice after a leader shared it, and the leader's thread
    // had no card with it left. The server then marks the thread's last card (`holds`), and it shows
    // the newest version in the normal card, saying which version that is.
    const NEWEST_SHA = "c".repeat(64);
    const versionResponses = (respond: () => Response) => {
      const fetchMock = vi.fn(async (_url: string) => respond());
      vi.stubGlobal("fetch", fetchMock);
      return fetchMock;
    };
    const reportHolding = (id: string) => {
      const report = makeMarkdownReportFixture();
      report.content = "# Daily engineering report\n\nThe cache expires after one hour.";
      const [message] = normalizeHistoryMessageToChatMessages(report, 0);
      const newest = { version: 4, versionCount: 4, holds: 2, newestAt: report.timestamp + 60_000 };
      message.metadata = {
        ...message.metadata,
        artifacts: [{ id, kind: "report", title: "Daily engineering report", ...newest }],
      };
      return { report, message };
    };

    it("shows the newest version, and comments and copying act on it", async () => {
      const markdown = "# Daily engineering report\n\nCorrected twice.\n\nThe cache expires after one hour.";
      const fetchMock = versionResponses(() =>
        Response.json({ kind: "report", markdown, sourcePath: "/project/reports/final.md", sha256: NEWEST_SHA }),
      );
      const { report, message } = reportHolding("artifact-newest");
      const view = render(
        <div data-message-id={report.id}>
          <MessageBubble message={message} sessionId={report.source.sessionId} />
        </div>,
      );
      expect(await screen.findByText("Corrected twice.")).toBeTruthy();
      expect(fetchMock.mock.calls[0]![0]).toBe("/api/artifacts/artifact-newest/versions/4");
      expect(screen.getByTestId("report-card").textContent).toContain("Version 4 of 4 · Saved snapshot");
      expect(screen.getByText("/project/reports/final.md")).toBeTruthy();

      const root = view.container.querySelector<HTMLElement>("[data-message-id]")!;
      const range = document.createRange();
      range.selectNodeContents(screen.getByText("Corrected twice."));
      expect(captureAnnotationSource(range)).toMatchObject({
        sourceMessageId: report.id,
        reportSource: { reportId: report.id, sourcePath: "/project/reports/final.md", sha256: NEWEST_SHA },
      });
      // A comment made on the older version finds its passage where it stands now.
      const text = "The cache expires after one hour.";
      const older = { id: "c", selectedText: text, comment: "Why?", reportSource: report.source };
      const sourceAnchor = { scopeIndex: 0, start: 26, end: 26 + text.length, text };
      expect(resolveAnnotationRange(root, { ...older, sourceAnchor })?.toString()).toBe(text);

      const writeText = vi.fn(async () => {});
      vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));
      fireEvent.click(screen.getByTestId("card-more-menu"));
      expect(screen.getByRole("button", { name: "Open version 4 of 4 in Library" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Copy Markdown" }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(markdown));
    });

    it("keeps its own version, named as such, when the newest can't be loaded", async () => {
      const fetchMock = versionResponses(() => Response.json({ error: "Version not found" }, { status: 404 }));
      const { report, message } = reportHolding("artifact-missing");
      render(<MessageBubble message={message} sessionId={report.source.sessionId} />);
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
      expect(screen.getByText("The cache expires after one hour.")).toBeTruthy();
      expect(screen.getByTestId("report-card").textContent).toContain("Version 2 of 4 · Saved snapshot");
    });

    it("shows a shared draft's newest version, whose copies are recorded on it", async () => {
      const fetchMock = versionResponses(() =>
        Response.json({ kind: "post", parts: ["The rewritten update."], figureIds: [] }),
      );
      const [message] = normalizeHistoryMessageToChatMessages(makeSharedDraftFixture(), 0);
      const newest = { version: 4, versionCount: 4, holds: 3, newestAt: 1791000060000 };
      message.metadata = {
        ...message.metadata,
        artifacts: [{ id: "artifact-shared-draft", kind: "post", title: "Cache rollout update", ...newest }],
      };
      render(<MessageBubble message={message} sessionId="report-host" />);
      expect(screen.getByTestId("draft-post-card").textContent).toContain("Version 3 of 4");
      expect(await screen.findByText("The rewritten update.")).toBeTruthy();
      expect(screen.getAllByTestId("draft-post-part")).toHaveLength(1);
      expect(screen.getByTestId("draft-post-card").textContent).toContain("Version 4 of 4");
      expect(fetchMock.mock.calls[0]![0]).toBe("/api/artifacts/artifact-shared-draft/versions/4");
    });
  });

  it("names a report by its Library title, else by its first heading", () => {
    // The pinned bar of an expanded report and its full-screen view carry this title. The
    // Library's name is the agent's or the user's choice, so it wins over the heading. A short
    // report keeps this fast: the full fixture rendered four times took over 10s on a busy CI runner.
    const report = makeMarkdownReportFixture();
    report.content = "# Daily engineering report\n\nThe cache expires after **one hour**.";
    const [message] = normalizeHistoryMessageToChatMessages(report, 0);
    const view = render(<MessageBubble message={message} sessionId={report.source.sessionId} />);
    fireEvent.click(screen.getByRole("button", { name: "Full screen" }));
    expect(screen.getByRole("dialog").getAttribute("aria-label")).toBe("Daily engineering report");
    view.unmount();

    message.metadata = {
      ...message.metadata,
      artifacts: [{ id: "artifact-r", kind: "report", title: "Cache follow-ups", version: 1, versionCount: 1 }],
    };
    render(<MessageBubble message={message} sessionId={report.source.sessionId} />);
    fireEvent.click(screen.getByRole("button", { name: "Full screen" }));
    expect(screen.getByRole("dialog").getAttribute("aria-label")).toBe("Cache follow-ups");
  });

  describe("opening a report at one of its sections", () => {
    // A report in the Library; section links name it by (a prefix of) its hex ID.
    function renderLibraryReport() {
      const report = makeMarkdownReportFixture();
      report.content = [
        "# Game reproduction",
        "",
        "Where it stands.",
        "",
        "## What the task is",
        "",
        "Frames only.",
        "",
        "## Five concrete examples",
        "",
        "Beamwright.",
      ].join("\n");
      const [message] = normalizeHistoryMessageToChatMessages(report, 0);
      message.metadata = {
        ...message.metadata,
        artifacts: [{ id: "a1b2c3d4-0000", kind: "report", title: "Game reproduction", version: 2, versionCount: 2 }],
      };
      render(<MessageBubble message={message} sessionId={report.source.sessionId} />);
    }

    function scrolledHeadings(scrollIntoView: ReturnType<typeof vi.fn>) {
      return scrollIntoView.mock.instances.map((element) => (element as unknown as HTMLElement).textContent);
    }

    function stubLayout() {
      vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
        callback(0);
        return 1;
      });
      // jsdom has no layout: a shown report must look rendered for links to find it.
      vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
      const scrollIntoView = vi.fn();
      Element.prototype.scrollIntoView = scrollIntoView;
      return scrollIntoView;
    }

    it("opens the reading panel at the linked section when the conversation shows the report", () => {
      // The short answer beside a report links the section a point rests on; the reader lands there
      // in the report's full-screen view and closes it to return to the answer.
      const scrollIntoView = stubLayout();
      renderLibraryReport();
      render(<MarkdownContent text={"Basis: [examples](<artifact:a1b2c3d4#five concrete examples>)"} />);
      fireEvent.click(screen.getByRole("link", { name: /examples/ }));
      const panel = screen.getByTestId("markdown-report-panel");
      expect(panel).toBeTruthy();
      expect(scrolledHeadings(scrollIntoView)).toEqual(["Five concrete examples"]);
      expect(useLibraryNav.getState().artifactId).toBeNull();
      vi.restoreAllMocks();
    });

    it("opens the Library with the section requested when the report is not on screen", () => {
      // Another version than the one shown, so the conversation's card doesn't take it.
      stubLayout();
      renderLibraryReport();
      render(<MarkdownContent text={"[examples](<artifact:a1b2c3d4:v1#Five concrete examples>)"} />);
      fireEvent.click(screen.getByRole("link", { name: /examples/ }));
      expect(screen.queryByTestId("markdown-report-panel")).toBeNull();
      expect(useLibraryNav.getState()).toMatchObject({ artifactId: "a1b2c3d4", version: 1 });
      expect(useReportSectionRequest.getState().request).toMatchObject({
        artifactId: "a1b2c3d4",
        section: "Five concrete examples",
      });
      useLibraryNav.setState({ artifactId: null, version: null });
      vi.restoreAllMocks();
    });

    it("opens the reading panel at a section picked from the clipped card", () => {
      const scrollIntoView = stubLayout();
      vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(2000);
      renderLibraryReport();
      fireEvent.click(screen.getByTestId("report-card-sections"));
      fireEvent.click(screen.getByRole("button", { name: "What the task is" }));
      expect(screen.getByTestId("markdown-report-panel")).toBeTruthy();
      expect(scrolledHeadings(scrollIntoView)).toEqual(["What the task is"]);
      vi.restoreAllMocks();
    });
  });
});
