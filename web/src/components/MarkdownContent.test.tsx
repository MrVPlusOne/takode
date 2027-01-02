// @vitest-environment jsdom
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { useStore } from "../store.js";

const mockGetSettings = vi.fn();
const mockOpenVsCodeRemoteFile = vi.fn();
const mockReadFile = vi.fn();
const mockFetchMessagePreview = vi.fn();
const mockGetQuestValidated = vi.fn();
const mockResolveFileLinkAction = vi.fn();
const mockRevealFileLinkInFinder = vi.fn();
const mockReadFileLinkText = vi.fn();
const mockReadFileLinkFolder = vi.fn();
const mockDownloadFileLink = vi.fn();
const mockSavesThroughShareSheet = vi.fn(() => false);
const mockUseFileMachine = vi.fn();

vi.mock("../api.js", () => ({
  api: {
    getSettings: (...args: unknown[]) => mockGetSettings(...args),
    openVsCodeRemoteFile: (...args: unknown[]) => mockOpenVsCodeRemoteFile(...args),
    readFile: (...args: unknown[]) => mockReadFile(...args),
    fetchMessagePreview: (...args: unknown[]) => mockFetchMessagePreview(...args),
    getQuestValidated: (...args: unknown[]) => mockGetQuestValidated(...args),
  },
}));

vi.mock("../api/file-link-actions.js", async () => {
  const actual = await vi.importActual<typeof import("../api/file-link-actions.js")>("../api/file-link-actions.js");
  return {
    ...actual,
    resolveFileLinkAction: (...args: unknown[]) => mockResolveFileLinkAction(...args),
    revealFileLinkInFinder: (...args: unknown[]) => mockRevealFileLinkInFinder(...args),
    readFileLinkText: (...args: unknown[]) => mockReadFileLinkText(...args),
    readFileLinkFolder: (...args: unknown[]) => mockReadFileLinkFolder(...args),
    downloadFileLink: (...args: unknown[]) => mockDownloadFileLink(...args),
    savesThroughShareSheet: () => mockSavesThroughShareSheet(),
    savesThroughPage: () => mockSavesThroughShareSheet(),
  };
});

// The machine holding a file decides how Open in VS Code reaches it; tests choose it directly.
vi.mock("../remote-hosts.js", async () => {
  const actual = await vi.importActual<typeof import("../remote-hosts.js")>("../remote-hosts.js");
  return { ...actual, useFileMachine: (...args: unknown[]) => mockUseFileMachine(...args) };
});

import { MarkdownContent } from "./MarkdownContent.js";
import { FileViewerHost, closeFileViewers } from "./FileViewer.js";
import { FileLinkRequestError } from "../api/file-link-actions.js";

describe("MarkdownContent line breaks", () => {
  beforeEach(() => {
    useStore.getState().reset();
  });

  it("renders visible line breaks for single newlines inside a paragraph", () => {
    // Validates the shared renderer respects soft line breaks for normal prose.
    const { container } = render(<MarkdownContent text={"First line\nSecond line"} />);

    const paragraph = container.querySelector("p");
    expect(paragraph).toBeTruthy();
    expect(paragraph?.querySelector("br")).toBeTruthy();
    expect(paragraph?.textContent).toBe("First line\nSecond line");
  });

  it("joins a Markdown file's wrapped lines into one paragraph, but not a draft written in it", () => {
    // Reports, .md files and memory notes are often wrapped at a fixed width. As in any Markdown
    // viewer, a single newline there is a space, so a wrapped sentence must not break mid-line.
    // A ```draft block inside such a file is a chat message, whose newlines stay line breaks.
    const text = [
      "Measured with four 70B tries",
      "per row and audited by hand.",
      "",
      "```draft",
      "title: Status",
      "---",
      "First line",
      "Second line",
      "```",
    ].join("\n");
    const { container } = render(<MarkdownContent text={text} markdownFile />);

    const [paragraph, ...draftParagraphs] = container.querySelectorAll("p");
    expect(paragraph?.querySelector("br")).toBeNull();
    expect(paragraph?.textContent).toBe("Measured with four 70B tries\nper row and audited by hand.");
    const draftParagraph = draftParagraphs.find((p) => p.textContent?.startsWith("First line"));
    expect(draftParagraph?.querySelector("br")).toBeTruthy();
  });

  it("ends a message's quote or list item at a line typed without its mark, but not in a Markdown file", () => {
    // The message box draws each line with its own marks, so a line typed after "> abc" without ">"
    // shows outside the quote. The sent message must agree instead of folding it into the quote
    // (Markdown's lazy continuation). Markdown files keep standard Markdown.
    const text = "> quoted\nafter the quote\n\n- item\nafter the list";
    const { container } = render(<MarkdownContent text={text} variant="conservative" />);

    expect(container.querySelector("blockquote")?.textContent?.trim()).toBe("quoted");
    expect(container.querySelector("li")?.textContent?.trim()).toBe("item");
    const outside = [...container.querySelectorAll(".markdown-body > p")].map((p) => p.textContent);
    expect(outside).toEqual(["after the quote", "after the list"]);

    const { container: file } = render(<MarkdownContent text={text} markdownFile />);
    expect(file.querySelector("blockquote")?.textContent).toContain("after the quote");
    expect(file.querySelector("li")?.textContent).toContain("after the list");
  });

  it("keeps markdown lists structured as lists while allowing soft breaks in list items", () => {
    // Guards against the newline fix flattening list syntax into plain paragraphs.
    const { container } = render(<MarkdownContent text={"Agenda:\n- first item\n- second item"} />);

    expect(screen.getByText("Agenda:")).toBeTruthy();
    const list = screen.getByRole("list");
    expect(list).toBeTruthy();
    expect(screen.getByText("first item")).toBeTruthy();
    expect(screen.getByText("second item")).toBeTruthy();
    expect(container.querySelectorAll("li")).toHaveLength(2);
  });

  it("continues ordered-list numbering across bullet sublists", () => {
    // Reproduces the screenshot case where unindented bullet sublists split a single
    // logical ordered list into `[ol, ul, ol, ul]` sibling nodes in the markdown AST.
    const { container } = render(
      <MarkdownContent
        text={
          "What happened here was a combination of two things:\n\n1. Sessions became `idle` or `disconnected`\n\n- usually because of server restart or the idle manager killing the CLI process\n- that part is expected behaviour; disconnected sessions are supposed to be recoverable\n\n1. I failed to actively uninstall the board\n\n- q-362 stalled because the reviewer challenge existed, but I had not sent the required worker follow-up yet\n- q-427 stalled because the worker had already finished its investigation turn, but I had not advanced it into review\n"
        }
      />,
    );

    const markdownRoot = container.firstElementChild as HTMLElement | null;
    const orderedList = container.querySelector("ol");
    const orderedItems = orderedList?.querySelectorAll(":scope > li");
    const firstNestedList = orderedItems?.[0]?.querySelector(":scope > ul");
    const secondNestedList = orderedItems?.[1]?.querySelector(":scope > ul");

    expect(orderedList).toBeTruthy();
    expect(container.querySelectorAll("ol")).toHaveLength(1);
    expect(orderedItems).toHaveLength(2);
    expect(firstNestedList).toBeTruthy();
    expect(secondNestedList).toBeTruthy();
    expect(Array.from(markdownRoot?.children ?? []).filter((child) => child.tagName === "UL")).toHaveLength(0);
    expect(firstNestedList?.textContent).toContain(
      "usually because of server restart or the idle manager killing the CLI process",
    );
    expect(secondNestedList?.textContent).toContain(
      "q-427 stalled because the worker had already finished its investigation turn, but I had not advanced it into review",
    );
  });

  it("uses a compact readable rhythm for dense chat markdown", () => {
    // Protects the product-density target for long chat messages with wrapped prose,
    // bullets, nested bullets, numbered lists, and inline-code-heavy text.
    const { container } = render(
      <MarkdownContent
        text={
          "The feed should keep `inline-code-heavy` prose readable while using less vertical space across wrapped lines.\n\n- First finding wraps into a longer list item with `rollouts.jsonl` paths and counts that should not look airy.\n  - Nested detail keeps the same compact rhythm.\n- Second finding has another `dataset_id` value.\n\n1. Define the fixed default line height.\n2. Validate the screenshot before porting."
        }
      />,
    );

    const markdownRoot = container.firstElementChild as HTMLElement | null;
    const paragraph = container.querySelector("p");
    const unorderedList = container.querySelector("ul");
    const orderedList = container.querySelector("ol");
    const firstListItem = container.querySelector("li");
    const inlineCode = container.querySelector("p code");

    expect((markdownRoot as HTMLElement | null)?.style.lineHeight).toBe("1.45");
    expect(paragraph?.classList.contains("mb-2.5")).toBe(true);
    expect(unorderedList?.classList.contains("space-y-0.5")).toBe(true);
    expect(unorderedList?.classList.contains("mb-2.5")).toBe(true);
    expect(orderedList?.classList.contains("space-y-0.5")).toBe(true);
    expect((firstListItem as HTMLElement | null)?.style.lineHeight).toBe("1.45");
    expect(inlineCode?.className).toContain("font-mono-code");
    expect(inlineCode?.className).toContain("text-[13px]");
  });

  it("responds to the server-backed chat message line-height setting", () => {
    useStore.getState().setChatMessageLineHeight(1.62);

    const { container } = render(<MarkdownContent text={"Dense text\n\n- one\n- two"} />);

    const markdownRoot = container.firstElementChild as HTMLElement | null;
    const firstListItem = container.querySelector("li") as HTMLElement | null;
    expect(markdownRoot?.style.lineHeight).toBe("1.62");
    expect(firstListItem?.style.lineHeight).toBe("1.62");
  });

  it("preserves fenced code blocks while adding breaks only to surrounding prose", () => {
    // Ensures fenced code keeps raw newlines instead of being transformed into <br> tags.
    const { container } = render(
      <MarkdownContent text={"Summary line\nFollow-up line\n\n```ts\nconst x = 1;\nconst y = 2;\n```"} />,
    );

    const paragraph = container.querySelector("p");
    const code = container.querySelector("pre code");

    expect(paragraph?.querySelector("br")).toBeTruthy();
    expect(code?.querySelector("br")).toBeNull();
    expect(code?.textContent).toContain("const x = 1;\nconst y = 2;");
  });

  it("can wrap long inline and block code for constrained detail panels", () => {
    const longSha = "aa743fb345c5af4ac439f737d89e7a48d9da8090";
    const { container } = render(
      <MarkdownContent text={`Inline \`${longSha}\`\n\n\`\`\`\n${longSha}\n\`\`\``} wrapLongContent />,
    );

    const inlineCode = container.querySelector("p code");
    const codeBlock = container.querySelector("pre");

    expect(container.firstElementChild?.classList.contains("min-w-0")).toBe(true);
    expect(container.firstElementChild?.classList.contains("max-w-full")).toBe(true);
    expect(container.firstElementChild?.classList.contains("[overflow-wrap:anywhere]")).toBe(true);
    expect(inlineCode?.classList.contains("whitespace-normal")).toBe(true);
    expect(inlineCode?.classList.contains("break-all")).toBe(true);
    expect(codeBlock?.classList.contains("overflow-x-hidden")).toBe(true);
    expect(codeBlock?.classList.contains("whitespace-pre-wrap")).toBe(true);
    expect(codeBlock?.classList.contains("break-words")).toBe(true);
    expect(codeBlock?.classList.contains("[overflow-wrap:anywhere]")).toBe(true);
  });
});

describe("MarkdownContent tables", () => {
  beforeEach(() => {
    useStore.getState().reset();
  });

  it("adds a table-only view action without affecting normal markdown", () => {
    render(
      <div>
        <MarkdownContent text={"| Name | Role |\n| --- | --- |\n| Alice | Lead |"} />
        <MarkdownContent text={"Just a paragraph without any table syntax."} />
      </div>,
    );

    expect(screen.getByRole("button", { name: "View table" })).toBeTruthy();
    expect(screen.getByRole("table")).toBeTruthy();
    expect(screen.getByText("Just a paragraph without any table syntax.")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "View table" })).toHaveLength(1);
  });

  it("opens and closes the expanded table overlay", () => {
    render(
      <MarkdownContent
        text={"| Dataset | Path |\n| --- | --- |\n| Long recipes | /data/recipes/long |\n| Soups | /data/soups |"}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "View table" }));

    const dialog = screen.getByTestId("markdown-table-dialog");
    expect(dialog).toBeTruthy();
    expect(screen.getByTestId("markdown-table-backdrop")).toBeTruthy();
    expect(document.body.style.overflow).toBe("hidden");
    expect(screen.getAllByText("Soups")).toHaveLength(2);
    expect(dialog.className).toContain("max-w-none");
    expect(dialog.className).toContain("h-[calc(var(--app-height)-2rem)]");

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("markdown-table-dialog")).toBeNull();
    expect(document.body.style.overflow).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "View table" }));
    fireEvent.click(screen.getByTestId("markdown-table-backdrop"));
    expect(screen.queryByTestId("markdown-table-dialog")).toBeNull();
  });
});

describe("MarkdownContent quest links", () => {
  beforeEach(() => {
    window.history.replaceState({}, "", "/");
    window.location.hash = "#/session/s1";
    useStore.getState().reset();
    mockGetSettings.mockReset();
    mockOpenVsCodeRemoteFile.mockReset();
    mockReadFile.mockReset();
    mockFetchMessagePreview.mockReset();
    mockGetQuestValidated.mockReset();
    mockResolveFileLinkAction.mockReset();
    mockRevealFileLinkInFinder.mockReset();
    mockReadFileLinkText.mockReset();
    mockGetSettings.mockResolvedValue({ editorConfig: { editor: "none" } });
    mockReadFile.mockResolvedValue({ path: "/tmp/file", content: "" });
    mockGetQuestValidated.mockImplementation(async (questId: string, etag?: string | null) => {
      const key = questId.toLowerCase();
      const state = useStore.getState();
      const quest = state.questDetails.get(key) ?? state.quests.find((item) => item.questId.toLowerCase() === key);
      if (!quest) throw new Error("Quest not found");
      return etag ? { status: "not-modified", etag } : { status: "fresh", data: quest, etag: '"test-detail"' };
    });
    mockResolveFileLinkAction.mockImplementation(async ({ path }: { path: string }) => ({
      absolutePath: path.startsWith("/") ? path : `/repo/${path}`,
      requestedPath: path,
      exists: true,
      isFile: true,
      isDirectory: false,
      isImage: false,
      canRevealInFinder: false,
      platform: "linux",
    }));
    mockReadFileLinkFolder.mockReset();
    mockUseFileMachine.mockReset();
    // Open viewers live in a module store, so one test's viewers must not show up in the next.
    act(() => closeFileViewers());
    mockUseFileMachine.mockReturnValue({
      name: "devbox",
      settings: { claudeBinary: "", codexBinary: "", editorAccess: "ssh", sshHost: "devbox" },
    });
  });

  function setRepoSession({ isWorktree = false }: { isWorktree?: boolean } = {}) {
    useStore.setState((state) => ({
      ...state,
      currentSessionId: "s1",
      sessions: new Map([
        [
          "s1",
          {
            session_id: "s1",
            cwd: isWorktree ? "/worktrees/repo-branch" : "/repo",
            repo_root: "/repo",
            is_worktree: isWorktree,
          } as never,
        ],
      ]),
    }));
  }

  it("opens quest links as overlay on the current route", () => {
    render(<MarkdownContent text="[q-42](quest:q-42)" />);

    const link = screen.getByRole("link", { name: "q-42" });
    // href is still set for right-click "open in new tab"
    expect(link.getAttribute("href")).toBe("#/session/s1?quest=q-42");
    fireEvent.click(link);
    // Click opens the quest overlay instead of changing the hash
    expect(useStore.getState().questOverlayId).toBe("q-42");
    // Hash should NOT have changed (stays on current session)
    expect(window.location.hash).toBe("#/session/s1");
  });

  it.each([
    ["canonical", "quest:q-42:feedback:5"],
    ["legacy", "quest:q-42#feedback-5"],
  ])("normalizes %s exact-feedback links into the same in-app target", (_label, href) => {
    render(<MarkdownContent text={`[Work feedback](${href})`} />);

    const link = screen.getByRole("link", { name: "Work feedback" });
    expect(link.getAttribute("href")).toBe("#/session/s1?quest=q-42&feedback=5");
    expect(link.getAttribute("target")).not.toBe("_blank");
    fireEvent.click(link);

    expect(useStore.getState().questOverlayId).toBe("q-42");
    expect(useStore.getState().questOverlayFeedbackTarget).toEqual({ index: 5, requestId: 1 });
    expect(window.location.hash).toBe("#/session/s1?quest=q-42&feedback=5");
  });

  it("renders malformed reserved quest-scheme targets as inert text", () => {
    render(<MarkdownContent text="[broken feedback](quest:q-42:feedback:nope)" />);

    expect(screen.queryByRole("link", { name: "broken feedback" })).toBeNull();
    expect(screen.getByText("broken feedback").tagName).toBe("SPAN");
    expect(useStore.getState().questOverlayId).toBeNull();
  });

  it("leaves unrelated custom schemes on the ordinary external-link path", () => {
    render(<MarkdownContent text="[custom](custom:q-42:feedback:5)" />);

    const link = screen.getByRole("link", { name: "custom" });
    expect(link.getAttribute("href")).toBe("custom:q-42:feedback:5");
    expect(link.getAttribute("target")).toBe("_blank");
  });

  it("supports bare quest-id hrefs as a short schema", () => {
    render(<MarkdownContent text="[open](q-77)" />);

    const link = screen.getByRole("link", { name: "open" });
    expect(link.getAttribute("href")).toBe("#/session/s1?quest=q-77");
    fireEvent.click(link);
    // Click opens the quest overlay instead of changing the hash
    expect(useStore.getState().questOverlayId).toBe("q-77");
    expect(window.location.hash).toBe("#/session/s1");
  });

  it("auto-links plain quest references with the rich quest link behavior", () => {
    render(<MarkdownContent text="Please review q-42 before merge." />);

    const link = screen.getByRole("link", { name: "q-42" });
    expect(link.getAttribute("href")).toBe("#/session/s1?quest=q-42");
    fireEvent.click(link);
    expect(useStore.getState().questOverlayId).toBe("q-42");
  });

  it("auto-links plain session references with the rich session link behavior", () => {
    useStore.setState((state) => ({
      ...state,
      sdkSessions: [
        {
          sessionId: "session-abc",
          state: "connected",
          cwd: "/repo",
          createdAt: 1,
          sessionNum: 123,
          name: "Auth Worker",
        },
      ],
    }));

    render(<MarkdownContent text="Ask #123 to verify the UI." />);

    const link = screen.getByRole("link", { name: "#123" });
    expect(link.getAttribute("href")).toBe("#/session/123");
    fireEvent.click(link);
    expect(window.location.hash).toBe("#/session/session-abc");
  });

  it("does not auto-link plain references inside code or existing Markdown links", () => {
    const { container } = render(
      <MarkdownContent text="Keep `q-77` literal and leave [#123](session:123) explicit." />,
    );

    expect(screen.getByText("q-77").tagName).toBe("CODE");
    expect(screen.queryByRole("link", { name: "q-77" })).toBeNull();
    // Only the explicit session link renders as an anchor; session 123 is unknown, so it has no href.
    expect(container.querySelectorAll("a")).toHaveLength(1);
    expect(screen.getByText("#123").closest("a")?.hasAttribute("href")).toBe(false);
  });

  it("shows QuestHoverCard content when hovering a quest link", async () => {
    useStore.setState((state) => ({
      ...state,
      quests: [
        {
          id: "q-42-v1",
          questId: "q-42",
          version: 1,
          title: "Fix auth race condition",
          createdAt: 1,
          status: "in_progress",
          description: "Ensure claim state updates atomically.",
          sessionId: "session-abc",
          claimedAt: 1,
          tags: ["ui", "bugfix"],
        },
      ],
    }));

    render(<MarkdownContent text="[q-42](quest:q-42)" />);
    fireEvent.mouseEnter(screen.getByRole("link", { name: "q-42" }));

    expect(await screen.findByText("Fix auth race condition")).toBeTruthy();
    expect(screen.getByTestId("quest-hover-card").style.width).toBe("560px");
    expect(screen.getByText("In Progress")).toBeTruthy();
    // The status row is separate so the pill cannot steal horizontal space from the title.
    expect(within(screen.getByTestId("quest-hover-status-row")).getByText("In Progress")).toBeTruthy();
    expect(screen.getByTestId("quest-hover-status-row").contains(screen.getByTestId("quest-hover-title"))).toBe(false);
    // Tags are not essential in a preview, so the card leaves them out.
    expect(screen.queryByText("ui")).toBeNull();
    expect(screen.queryByText("bugfix")).toBeNull();
  });

  it("names a claimed quest's owner once, on the Open Worker button", async () => {
    useStore.setState((state) => ({
      ...state,
      quests: [
        {
          id: "q-42-v1",
          questId: "q-42",
          version: 1,
          title: "Fix auth race condition",
          createdAt: 1,
          status: "in_progress",
          description: "Ensure claim state updates atomically.",
          sessionId: "session-abc",
          claimedAt: 1,
          tags: ["ui", "bugfix"],
        },
      ],
      sdkSessions: [
        {
          sessionId: "session-abc",
          state: "connected",
          cwd: "/repo",
          createdAt: 1,
          sessionNum: 123,
          name: "Auth Worker",
        },
      ],
    }));

    render(<MarkdownContent text="[q-42](quest:q-42)" />);
    fireEvent.mouseEnter(screen.getByRole("link", { name: "q-42" }));

    // The owner is the session Open Worker opens, so no separate owner chip repeats it.
    const openWorker = await screen.findByRole("link", { name: "Open Worker #123" });
    expect(openWorker.getAttribute("title")).toBe("Open worker session #123 (Auth Worker)");
    expect(screen.queryByTestId("quest-hover-owner-session")).toBeNull();
  });

  it("shows leader attribution and full Journey data when hovering an orchestrated quest link", async () => {
    useStore.setState((state) => ({
      ...state,
      quests: [
        {
          id: "q-42-v1",
          questId: "q-42",
          version: 1,
          title: "Fix auth race condition",
          createdAt: 1,
          status: "in_progress",
          description: "Ensure claim state updates atomically.",
          sessionId: "session-abc",
          claimedAt: 1,
          tags: ["ui", "bugfix"],
        },
      ],
      sdkSessions: [
        {
          sessionId: "session-abc",
          state: "connected",
          cwd: "/repo",
          createdAt: 1,
          sessionNum: 123,
          name: "Auth Worker",
          herdedBy: "leader-abc",
        },
        {
          sessionId: "leader-abc",
          state: "connected",
          cwd: "/repo",
          createdAt: 1,
          sessionNum: 7,
          isOrchestrator: true,
          name: "Quest Leader",
        },
        {
          sessionId: "reviewer-abc",
          state: "connected",
          cwd: "/repo",
          createdAt: 1,
          sessionNum: 8,
          name: "Quest Reviewer",
        },
      ],
      sessionBoards: new Map([
        [
          "leader-abc",
          [
            {
              questId: "q-42",
              status: "IMPLEMENTING",
              updatedAt: 2,
              journey: {
                mode: "active",
                phaseIds: ["alignment", "implement", "code-review"],
                currentPhaseId: "implement",
              },
            },
          ],
        ],
      ]),
      sessionBoardRowStatuses: new Map([
        [
          "leader-abc",
          {
            "q-42": {
              worker: { sessionId: "session-abc", sessionNum: 123, name: "Auth Worker", status: "running" },
              reviewer: { sessionId: "reviewer-abc", sessionNum: 8, name: "Quest Reviewer", status: "idle" },
            },
          },
        ],
      ]),
    }));

    render(<MarkdownContent text="[q-42](quest:q-42)" />);
    fireEvent.mouseEnter(screen.getByRole("link", { name: "q-42" }));

    // Leader can come from live herding metadata even when the quest record itself lacks leaderSessionId.
    // The worker and leader appear once, on the top buttons; only the reviewer keeps a chip.
    const openThread = await screen.findByRole("link", { name: "Open Thread #7" });
    expect(openThread.getAttribute("href")).toBe("#/session/7?thread=q-42");
    expect(screen.getByRole("link", { name: "Open Worker #123" })).toBeTruthy();
    expect(screen.queryByTestId("quest-hover-leader-session")).toBeNull();
    expect(screen.queryByTestId("quest-hover-worker-session")).toBeNull();
    expect(screen.getByTestId("quest-hover-reviewer-session").textContent).toContain("Reviewer");
    expect(
      within(screen.getByTestId("quest-hover-reviewer-session")).getByRole("link", {
        name: "Reviewer #8 Quest Reviewer",
      }),
    ).toBeTruthy();
    expect(screen.queryByTestId("quest-hover-owner-session")).toBeNull();
    expect(screen.getByTestId("quest-journey-preview-card")).toBeTruthy();
    expect(screen.getByTestId("quest-journey-timeline").getAttribute("data-journey-mode")).toBe("active");
    expect(screen.getByText("Active Journey")).toBeTruthy();
    expect(within(screen.getByTestId("quest-hover-status-row")).getByText("Implement")).toBeTruthy();
    expect(within(screen.getByTestId("quest-journey-timeline")).getByText("Implement")).toBeTruthy();
  });

  it("shows completed quests with the full completed Journey in the shared hover card", async () => {
    useStore.setState((state) => ({
      ...state,
      quests: [
        {
          id: "q-77-v1",
          questId: "q-77",
          version: 1,
          title: "Finish hover Journey",
          createdAt: 1,
          status: "done",
          description: "Completed quest with retained Journey metadata.",
          completedAt: 4,
          verificationItems: [],
        },
      ],
      sessionCompletedBoards: new Map([
        [
          "leader-abc",
          [
            {
              questId: "q-77",
              title: "Finish hover Journey",
              status: "PORTING",
              updatedAt: 3,
              completedAt: 4,
              journey: {
                mode: "active",
                phaseIds: ["alignment", "implement", "code-review", "port"],
                currentPhaseId: "port",
              },
            },
          ],
        ],
      ]),
    }));

    render(<MarkdownContent text="[q-77](quest:q-77)" />);
    fireEvent.mouseEnter(screen.getByRole("link", { name: "q-77" }));

    const card = await screen.findByTestId("quest-hover-card");
    const timeline = within(card).getByTestId("quest-journey-timeline");
    expect(within(card).getByTestId("quest-journey-preview-card")).toBeTruthy();
    expect(timeline.getAttribute("data-journey-mode")).toBe("completed");
    expect(within(card).getByText("Completed Journey")).toBeTruthy();
    expect(within(card).queryByText("Active Journey")).toBeNull();
    expect(within(card).queryByText("current")).toBeNull();
  });

  it("keeps external links as normal web links", () => {
    render(<MarkdownContent text="[docs](https://example.com)" />);

    const link = screen.getByRole("link", { name: "docs" });
    expect(link.getAttribute("href")).toBe("https://example.com");
    expect(link.getAttribute("target")).toBe("_blank");
  });

  it("gives external links a rectangular hit target when they wrap", () => {
    // Long autolinks can wrap across line boxes. The inline-block shell keeps
    // the clickable element's box rectangular so center clicks do not fall
    // through to the parent paragraph.
    render(<MarkdownContent text="[https://example.com/very/long/path](https://example.com/very/long/path)" />);

    const link = screen.getByRole("link", { name: "https://example.com/very/long/path" });
    expect(link.className).toContain("inline-block");
    expect(link.className).toContain("max-w-full");
    expect(link.className).toContain("align-baseline");
  });

  it("routes session: schema links to the referenced session hash", () => {
    useStore.setState((state) => ({
      ...state,
      sdkSessions: [
        {
          sessionId: "session-abc",
          state: "connected",
          cwd: "/repo",
          createdAt: 1,
          sessionNum: 123,
          name: "Auth Worker",
        },
      ],
    }));

    render(<MarkdownContent text="[#123](session:123)" />);

    const link = screen.getByRole("link", { name: "#123" });
    expect(link.getAttribute("href")).toBe("#/session/123");
    fireEvent.click(link);
    expect(window.location.hash).toBe("#/session/session-abc");
  });

  it("routes session:N:M message-level links with msg query param in href", () => {
    useStore.setState((state) => ({
      ...state,
      sdkSessions: [
        {
          sessionId: "session-abc",
          state: "connected",
          cwd: "/repo",
          createdAt: 1,
          sessionNum: 123,
          name: "Auth Worker",
        },
      ],
    }));

    render(<MarkdownContent text="[#123 msg 42](session:123:42)" />);

    const link = screen.getByRole("link", { name: "#123 msg 42" });
    // Href should include ?msg= query param for right-click "open in new tab" support
    expect(link.getAttribute("href")).toBe("#/session/123?msg=42");
    expect(link.getAttribute("title")).toBe("Open session #123, message 42");
  });

  it("shows the referenced message in a dedicated hover preview for session:N:M links", async () => {
    mockFetchMessagePreview.mockResolvedValue({
      id: "hover-session-abc-42",
      role: "assistant",
      content: "The actual **message** preview.",
      contentBlocks: [{ type: "text", text: "The actual **message** preview." }],
      timestamp: 1000,
    });

    useStore.setState((state) => ({
      ...state,
      sdkSessions: [
        {
          sessionId: "session-abc",
          state: "connected",
          cwd: "/repo",
          createdAt: 1,
          sessionNum: 123,
          name: "Auth Worker",
        },
      ],
      sessionTaskHistory: new Map([
        [
          "session-abc",
          [
            {
              title: "This task chrome should stay out of the message preview",
              action: "new",
              timestamp: 1,
              triggerMessageId: "u1",
            },
          ],
        ],
      ]),
    }));

    render(<MarkdownContent text="[#123 msg 42](session:123:42)" />);
    fireEvent.mouseEnter(screen.getByRole("link", { name: "#123 msg 42" }));

    expect(await screen.findByTestId("message-link-hover-card")).toBeTruthy();
    expect(await screen.findByText("The actual", { exact: false })).toBeTruthy();
    expect(screen.queryByText("Loading message…")).toBeNull();
    expect(screen.queryByText("Tasks")).toBeNull();
    expect(screen.queryByText("Last message")).toBeNull();
    expect(mockFetchMessagePreview).toHaveBeenCalledWith("session-abc", 42);
  });

  it("shows successful result message content in a dedicated hover preview for session:N:M links", async () => {
    // Guards the q-468 regression: message-link hovers must render successful
    // `result` history entries instead of falling back to "Message unavailable."
    mockFetchMessagePreview.mockResolvedValue({
      id: "hover-session-abc-337",
      role: "assistant",
      content: "All 4 datasets now active.",
      timestamp: 1000,
    });

    useStore.setState((state) => ({
      ...state,
      sdkSessions: [
        {
          sessionId: "session-abc",
          state: "connected",
          cwd: "/repo",
          createdAt: 1,
          sessionNum: 123,
          name: "Auth Worker",
        },
      ],
    }));

    render(<MarkdownContent text="[#123 msg 337](session:123:337)" />);
    fireEvent.mouseEnter(screen.getByRole("link", { name: "#123 msg 337" }));

    expect(await screen.findByTestId("message-link-hover-card")).toBeTruthy();
    expect(await screen.findByText("All 4 datasets now active.", { exact: false })).toBeTruthy();
    expect(screen.queryByText("Message unavailable.")).toBeNull();
    expect(mockFetchMessagePreview).toHaveBeenCalledWith("session-abc", 337);
  });

  it("renders non-assistant message-link previews with their chat variants intact", async () => {
    mockFetchMessagePreview.mockResolvedValue({
      id: "hover-session-abc-7",
      role: "system",
      content: "Approved Bash",
      timestamp: 1000,
      variant: "approved",
      metadata: {
        answers: [{ question: "Proceed?", answer: "Yes" }],
      },
    });

    useStore.setState((state) => ({
      ...state,
      sdkSessions: [
        {
          sessionId: "session-abc",
          state: "connected",
          cwd: "/repo",
          createdAt: 1,
          sessionNum: 123,
          name: "Auth Worker",
        },
      ],
    }));

    render(<MarkdownContent text="[#123 msg 7](session:123:7)" />);
    fireEvent.mouseEnter(screen.getByRole("link", { name: "#123 msg 7" }));

    expect(await screen.findByTestId("message-link-hover-card")).toBeTruthy();
    expect(screen.getByText("Proceed?")).toBeTruthy();
    expect(screen.getByText("Yes")).toBeTruthy();
  });

  it("shows SessionHoverCard content when hovering a session link", async () => {
    useStore.setState((state) => ({
      ...state,
      sdkSessions: [
        {
          sessionId: "session-abc",
          state: "connected",
          cwd: "/repo",
          createdAt: 1,
          sessionNum: 123,
          name: "Auth Worker",
        },
      ],
    }));

    render(<MarkdownContent text="[#123](session:123)" />);
    fireEvent.mouseEnter(screen.getByRole("link", { name: "#123" }));

    expect(await screen.findByText("Auth Worker")).toBeTruthy();
  });

  it("keeps normal session links on the existing session hover behavior", async () => {
    useStore.setState((state) => ({
      ...state,
      sdkSessions: [
        {
          sessionId: "session-abc",
          state: "connected",
          cwd: "/repo",
          createdAt: 1,
          sessionNum: 123,
          name: "Auth Worker",
        },
      ],
      sessionTaskHistory: new Map([
        [
          "session-abc",
          [
            {
              title: "Keep existing session hover details",
              action: "new",
              timestamp: 1,
              triggerMessageId: "u1",
            },
          ],
        ],
      ]),
    }));

    render(<MarkdownContent text="[#123](session:123)" />);
    fireEvent.mouseEnter(screen.getByRole("link", { name: "#123" }));

    expect(await screen.findByText("Auth Worker")).toBeTruthy();
    expect(screen.getByText("Tasks")).toBeTruthy();
    expect(screen.getByText("Keep existing session hover details")).toBeTruthy();
    expect(screen.queryByTestId("message-link-hover-card")).toBeNull();
    expect(mockFetchMessagePreview).not.toHaveBeenCalled();
  });

  it("shows the active quest cross-link when hovering a session link", async () => {
    useStore.setState((state) => ({
      ...state,
      sdkSessions: [
        {
          sessionId: "session-abc",
          state: "connected",
          cwd: "/repo",
          createdAt: 1,
          sessionNum: 123,
          name: "Auth Worker",
          claimedQuestId: "q-42",
          claimedQuestTitle: "Fix auth race condition",
          claimedQuestStatus: "in_progress",
        },
      ],
      quests: [
        {
          id: "q-42-v1",
          questId: "q-42",
          version: 1,
          title: "Fix auth race condition",
          createdAt: 1,
          status: "in_progress",
          description: "Ensure claim state updates atomically.",
          sessionId: "session-abc",
          claimedAt: 1,
          tags: ["ui", "bugfix"],
        },
      ],
    }));

    render(<MarkdownContent text="[#123](session:123)" />);
    fireEvent.mouseEnter(screen.getByRole("link", { name: "#123" }));

    // The active quest is one row that jumps to the quest's thread (or its details without a leader).
    expect(await screen.findByTestId("session-hover-active-quest")).toBeTruthy();
    // Its title names it; the raw quest ID is left out of the card (the user, Dec 4, 2026).
    expect(screen.getByTestId("session-hover-active-quest-open").textContent).toBe("Fix auth race condition");
  });

  it("omits quest and session cross-link rows when no owner or active quest exists", async () => {
    useStore.setState((state) => ({
      ...state,
      quests: [
        {
          id: "q-42-v1",
          questId: "q-42",
          version: 1,
          title: "Fix auth race condition",
          createdAt: 1,
          status: "refined",
          description: "Ensure claim state updates atomically.",
          tags: ["ui", "bugfix"],
        },
      ],
      sdkSessions: [
        {
          sessionId: "session-abc",
          state: "connected",
          cwd: "/repo",
          createdAt: 1,
          sessionNum: 123,
          name: "Auth Worker",
        },
      ],
    }));

    render(
      <div>
        <MarkdownContent text="[q-42](quest:q-42)" />
        <MarkdownContent text="[#123](session:123)" />
      </div>,
    );

    fireEvent.mouseEnter(screen.getByRole("link", { name: "q-42" }));
    await screen.findByText("Fix auth race condition");
    expect(screen.queryByTestId("quest-hover-owner-session")).toBeNull();
    fireEvent.mouseLeave(screen.getByRole("link", { name: "q-42" }));

    fireEvent.mouseEnter(screen.getByRole("link", { name: "#123" }));
    await screen.findByText("Auth Worker");
    expect(screen.queryByTestId("session-hover-active-quest")).toBeNull();
  });

  it("can render local file links as inert text without changing the normal link surface", () => {
    const { rerender } = render(
      <MarkdownContent text="[app.ts](file:/tmp/project/app.ts:42)" fileLinkMode="text-only" />,
    );

    expect(screen.queryByRole("link", { name: "app.ts" })).toBeNull();
    expect(screen.getByText("app.ts").getAttribute("data-read-only-file-link")).toBe("true");
    expect(mockResolveFileLinkAction).not.toHaveBeenCalled();
    expect(mockGetSettings).not.toHaveBeenCalled();

    rerender(<MarkdownContent text="[app.ts](file:/tmp/project/app.ts:42)" />);
    expect(screen.getByRole("link", { name: "app.ts" }).getAttribute("href")).toBe("file:/tmp/project/app.ts:42");
  });

  it("renders Markdown images with local paths as file links instead of broken images", () => {
    // Agents write ![alt](/abs/shot.png) for screenshots. The browser cannot load a local
    // path as <img src>, so the image must become a working file link (thumbnails come from
    // the surface's preview strip), while remote images still render as images.
    const { container } = render(
      <MarkdownContent
        text={"![Option A](/tmp/shots/a.png) ![](file:/tmp/shots/b.png) ![remote](https://example.com/c.png)"}
      />,
    );

    expect(screen.getByRole("link", { name: "Option A" }).getAttribute("href")).toContain("/tmp/shots/a.png");
    expect(screen.getByRole("link", { name: "b.png" }).getAttribute("href")).toContain("/tmp/shots/b.png");
    const images = container.querySelectorAll("img");
    expect(images).toHaveLength(1);
    expect(images[0]?.getAttribute("src")).toBe("https://example.com/c.png");
  });

  it("keeps the rendered document in place while an image is opened and closed in the viewer", () => {
    // Regression: the viewer's state lives in MarkdownContent, and its Markdown components were
    // recreated on every render, so opening or closing an image gave every paragraph and image a
    // new component type. React then rebuilt the whole document: images reloaded at zero height
    // and a long report in the feed collapsed, throwing the reader back to its top.
    const { container } = render(
      <MarkdownContent text={"Intro paragraph\n\n![Shot](https://example.com/shot.png)\n\nAfter the shot"} />,
    );
    const paragraph = screen.getByText("Intro paragraph");
    const image = container.querySelector("img");
    expect(image).toBeTruthy();

    fireEvent.click(screen.getByTestId("viewable-image"));
    expect(screen.getByTestId("lightbox-image")).toBeTruthy();
    expect(paragraph.isConnected).toBe(true);
    expect(image?.isConnected).toBe(true);

    fireEvent.click(screen.getByTestId("lightbox-close"));
    expect(screen.queryByTestId("lightbox-image")).toBeNull();
    expect(paragraph.isConnected).toBe(true);
    expect(image?.isConnected).toBe(true);
    expect(container.querySelector("img")).toBe(image);
  });

  it("opens image file links in Takode preview on left click instead of the editor", async () => {
    // Left-click should now use the same file-link preview behavior that was
    // previously only reachable from the context menu for supported images.
    mockResolveFileLinkAction.mockResolvedValue({
      absolutePath: "/repo/artifacts/preview.png",
      requestedPath: "artifacts/preview.png",
      exists: true,
      isFile: true,
      isDirectory: false,
      isImage: true,
      mimeType: "image/png",
      canRevealInFinder: true,
      platform: "darwin",
    });
    setRepoSession();

    render(<MarkdownContent text="[preview](file:artifacts/preview.png)" />);
    fireEvent.click(screen.getByRole("link", { name: "preview" }));

    const image = await screen.findByTestId("lightbox-image");
    // The full-quality image variant, the same one the image viewer shows.
    expect(image.getAttribute("src")).toContain("/api/fs/file-link/image?");
    expect(image.getAttribute("src")).toContain("variant=full");
    expect(image.getAttribute("src")).toContain("path=artifacts%2Fpreview.png");
    expect(image.getAttribute("src")).toContain("sessionId=s1");
    expect(mockGetSettings).not.toHaveBeenCalled();
    expect(mockOpenVsCodeRemoteFile).not.toHaveBeenCalled();
  });

  it("opens Markdown file links in the in-app viewer instead of an editor", async () => {
    // A phone has no editor to open, and a local editor cannot reach a file on another machine
    // (the iPhone showed "the address is invalid" for the vscode:// URL). Markdown files are read
    // through the linking session, so the server reads them on that session's machine.
    mockGetSettings.mockResolvedValue({ editorConfig: { editor: "vscode-local" } });
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    mockReadFileLinkText.mockResolvedValue({
      absolutePath: "/repo/reports/briefing.md",
      content: "# Daily briefing\n\nAll quiet.",
    });
    setRepoSession();

    render(
      <>
        <MarkdownContent text="[briefing](file:/repo/reports/briefing.md)" />
        <FileViewerHost />
      </>,
    );
    fireEvent.click(screen.getByRole("link", { name: "briefing" }));

    const viewer = await screen.findByRole("dialog", { name: "briefing.md" });
    expect(await within(viewer).findByRole("heading", { name: "Daily briefing" })).toBeTruthy();
    // The header names the folder; the title names the file.
    expect(within(viewer).getByText("/repo/reports")).toBeTruthy();
    expect(mockReadFileLinkText).toHaveBeenCalledWith(
      { path: "/repo/reports/briefing.md", isRelative: false, sessionId: "s1" },
      expect.any(AbortSignal),
    );
    expect(openSpy).not.toHaveBeenCalled();

    fireEvent.click(within(viewer).getByRole("button", { name: "Close file" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    openSpy.mockRestore();
  });

  it("renders iCloud Drive file links whose paths hold spaces, tildes and parentheses", async () => {
    // Agents on a Mac link iCloud Drive files by their real path, as in the reported message.
    // CommonMark ends a bare link target at the first space, so the link showed as raw text
    // with `~apple~` struck through. Both the bare form agents write and the angle-bracket
    // form must become working links to the exact path.
    mockReadFileLinkText.mockResolvedValue({ absolutePath: "/x.md", content: "# Notes" });
    const icloud = "/Users/me/Library/Mobile Documents/com~apple~CloudDocs/Medical";
    const { container } = render(
      <>
        <MarkdownContent
          text={[
            `报告：[Research.md](file:${icloud}/Research 2026-10.md)。`,
            `Scan: [scan](<file:${icloud}/Scan (1).pdf:3>) and [copy](file:${icloud}/Copy (2).txt)`,
          ].join("\n\n")}
        />
        <FileViewerHost />
      </>,
    );

    expect(container.querySelector("del")).toBeNull();
    expect(container.textContent).not.toContain("](");
    // A PDF opens in a browser tab, read from the machine that holds it.
    expect(screen.getByRole("link", { name: "scan" }).getAttribute("href")).toBe(
      `/api/fs/file-link/pdf?${new URLSearchParams({ path: `${icloud}/Scan (1).pdf`, isRelative: "0" })}`,
    );
    expect(screen.getByRole("link", { name: "copy" }).getAttribute("href")).toBe(`file:${icloud}/Copy (2).txt:1`);

    fireEvent.click(screen.getByRole("link", { name: "Research.md" }));
    await screen.findByRole("dialog", { name: "Research 2026-10.md" });
    expect(mockReadFileLinkText).toHaveBeenCalledWith(
      { path: `${icloud}/Research 2026-10.md`, isRelative: false },
      expect.any(AbortSignal),
    );
  });

  it("leaves spaced file links in code exactly as written", () => {
    // The renderer only repairs prose; code shows the literal source an agent quoted.
    const source = "[a](file:/tmp/My Docs/a.txt)";
    const { container } = render(<MarkdownContent text={`\`${source}\`\n\n\`\`\`\n${source}\n\`\`\``} />);

    expect(screen.queryByRole("link")).toBeNull();
    const codes = [...container.querySelectorAll("code")].map((node) => node.textContent?.trim());
    expect(codes).toEqual([source, source]);
  });

  it("keeps single tildes literal while double tildes still strike through", () => {
    // Paths and approximations (`~/a and ~/b`, `~5 min`) must not render as strikethrough.
    const { container } = render(<MarkdownContent text="Edit ~/a and ~/b in ~5 min, not ~~this~~." />);

    expect(container.textContent).toContain("Edit ~/a and ~/b in ~5 min, not this.");
    expect([...container.querySelectorAll("del")].map((node) => node.textContent)).toEqual(["this"]);
  });

  it("underlines <u> spans, inside or around other formatting, and leaves other HTML as typed", () => {
    // Drafts mark Slack's bold-underlined titles as **<u>TL;DR</u>**. Only a matched <u>...</u> pair in
    // one span becomes an underline; a lone <u> and any other tag stay literal text.
    const { container } = render(
      <MarkdownContent text={"**<u>TL;DR</u>** then <u>*both*</u>\n\n- item <u>b</u> and <u>open\n\n<b>raw</b>"} />,
    );

    const underlined = [...container.querySelectorAll("u")];
    expect(underlined.map((node) => node.textContent)).toEqual(["TL;DR", "both", "b"]);
    expect(underlined[0].parentElement?.tagName).toBe("STRONG");
    expect(underlined[1].querySelector("em")?.textContent).toBe("both");
    expect(container.textContent).toContain("and <u>open");
    expect(container.textContent).toContain("<b>raw</b>");
    expect(container.querySelector("b")).toBeNull();
  });

  it("folds a GitHub-style <details> section under its summary, with Markdown inside", () => {
    // Reports keep optional detail one click away, written as on GitHub so the same file folds there too.
    const { container } = render(
      <MarkdownContent
        text={"Intro\n\n<details>\n<summary>Run logs &amp; notes</summary>\n\n- **bold** item\n\n</details>\n\nAfter"}
      />,
    );

    const details = container.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")?.textContent).toBe("Run logs & notes");
    expect(details.querySelector("li strong")?.textContent).toBe("bold");
    expect(container.textContent).not.toContain("<details>");
    expect(container.textContent).toContain("After");
  });

  it("folds sections written without blank lines, nested or open, but not inside code or without a close", () => {
    // Without blank lines Markdown would read the body as raw HTML; the renderer separates the tags first.
    const text = [
      "<details open><summary>Outer</summary>",
      "Body with *emphasis*",
      "<details>",
      "<summary>Inner</summary>",
      "Inner body",
      "</details>",
      "</details>",
      "",
      "```",
      "<details>",
      "<summary>Shown as code</summary>",
      "```",
      "",
      "<details>",
      "Never closed",
    ].join("\n");
    const { container } = render(<MarkdownContent text={text} />);

    const [outer, inner] = [...container.querySelectorAll("details")];
    expect(container.querySelectorAll("details")).toHaveLength(2);
    expect(outer.open).toBe(true);
    expect(outer.querySelector(":scope > summary")?.textContent).toBe("Outer");
    expect(outer.querySelector("em")?.textContent).toBe("emphasis");
    expect(outer.contains(inner)).toBe(true);
    expect(inner.open).toBe(false);
    expect(inner.textContent).toContain("Inner body");
    expect(container.querySelector("pre")?.textContent?.trimEnd()).toBe("<details>\n<summary>Shown as code</summary>");
    expect(container.textContent).toContain("<details>\nNever closed");
  });

  it("opens explicit and standard HTML file links through native same-browser new-tab navigation", () => {
    // A real target=_blank anchor preserves browser popup, modifier, and keyboard semantics
    // without an async window.open call that can be blocked or duplicated.
    setRepoSession();
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);

    render(
      <div>
        <MarkdownContent text="[relative HTML](file:web/src/demo/index.html)" />
        <MarkdownContent text="[uppercase HTML](file:/tmp/report.HTML)" />
        <MarkdownContent text="[standard HTML](web/docs/tutorial.html)" />
      </div>,
    );

    const relativeLink = screen.getByRole("link", { name: "relative HTML" });
    const uppercaseLink = screen.getByRole("link", { name: "uppercase HTML" });
    const standardLink = screen.getByRole("link", { name: "standard HTML" });
    for (const link of [relativeLink, uppercaseLink, standardLink]) {
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
      expect(link.getAttribute("href")).toMatch(/^\/file-preview\/open\?/);
    }

    const relativeUrl = new URL(relativeLink.getAttribute("href")!, "http://localhost");
    expect(relativeUrl.searchParams.get("path")).toBe("web/src/demo/index.html");
    expect(relativeUrl.searchParams.get("isRelative")).toBe("1");
    expect(relativeUrl.searchParams.get("sessionId")).toBe("s1");
    const uppercaseUrl = new URL(uppercaseLink.getAttribute("href")!, "http://localhost");
    expect(uppercaseUrl.searchParams.get("path")).toBe("/tmp/report.HTML");
    expect(uppercaseUrl.searchParams.get("isRelative")).toBe("0");

    let preventedBeforeNavigationGuard: boolean | undefined;
    document.addEventListener(
      "click",
      (event) => {
        preventedBeforeNavigationGuard = event.defaultPrevented;
        event.preventDefault();
      },
      { once: true },
    );
    relativeLink.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    expect(preventedBeforeNavigationGuard).toBe(false);
    expect(mockResolveFileLinkAction).not.toHaveBeenCalled();
    expect(mockGetSettings).not.toHaveBeenCalled();
    expect(mockOpenVsCodeRemoteFile).not.toHaveBeenCalled();
    expect(openSpy).not.toHaveBeenCalled();
    openSpy.mockRestore();
  });

  it("preserves native modifier, keyboard-generated, and auxiliary activation without duplicate HTML opens", () => {
    // Browser-native activation owns exactly one navigation. React only observes the
    // event and never adds a second window.open or editor action.
    setRepoSession();
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    render(<MarkdownContent text="[tutorial](file:web/docs/tutorial.html)" />);
    const link = screen.getByRole("link", { name: "tutorial" });

    for (const init of [
      { ctrlKey: true },
      { metaKey: true },
      { shiftKey: true },
      { detail: 0 },
    ] satisfies MouseEventInit[]) {
      let preventedBeforeNavigationGuard: boolean | undefined;
      document.addEventListener(
        "click",
        (event) => {
          preventedBeforeNavigationGuard = event.defaultPrevented;
          event.preventDefault();
        },
        { once: true },
      );
      link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
      expect(preventedBeforeNavigationGuard).toBe(false);
    }

    let auxiliaryPrevented: boolean | undefined;
    document.addEventListener(
      "auxclick",
      (event) => {
        auxiliaryPrevented = event.defaultPrevented;
        event.preventDefault();
      },
      { once: true },
    );
    link.dispatchEvent(new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
    expect(auxiliaryPrevented).toBe(false);

    expect(mockResolveFileLinkAction).not.toHaveBeenCalled();
    expect(mockGetSettings).not.toHaveBeenCalled();
    expect(mockOpenVsCodeRemoteFile).not.toHaveBeenCalled();
    expect(openSpy).not.toHaveBeenCalled();
    openSpy.mockRestore();
  });

  it("retains explicit context-menu editor access for HTML links", async () => {
    // HTML changes the ordinary click default only; the established authoritative
    // resolver and editor action remain available from the shared file menu.
    window.history.replaceState({}, "", "/?takodeHost=vscode");
    mockGetSettings.mockResolvedValue({ editorConfig: { editor: "vscode-remote" } });
    mockOpenVsCodeRemoteFile.mockResolvedValue({ ok: true, sourceId: "window-a", commandId: "cmd-html-editor" });
    mockResolveFileLinkAction.mockResolvedValue({
      absolutePath: "/repo/web/docs/tutorial.html",
      requestedPath: "web/docs/tutorial.html",
      exists: true,
      isFile: true,
      isDirectory: false,
      isImage: false,
      canRevealInFinder: true,
      canOpenContainingFolder: true,
      openContainingFolderLabel: "Open in Finder",
      platform: "darwin",
    });
    setRepoSession();

    render(<MarkdownContent text="[tutorial](file:web/docs/tutorial.html)" />);
    fireEvent.contextMenu(screen.getByRole("link", { name: "tutorial" }), { clientX: 24, clientY: 40 });

    expect(await screen.findByText("Open in VS Code")).toBeTruthy();
    expect(screen.getByText("Copy File Path")).toBeTruthy();
    expect(await screen.findByText("Open in Finder")).toBeTruthy();
    fireEvent.click(screen.getByText("Open in VS Code"));

    await waitFor(() => {
      expect(mockOpenVsCodeRemoteFile).toHaveBeenCalledWith({
        absolutePath: "/repo/web/docs/tutorial.html",
        line: 1,
        column: 1,
      });
    });
  });

  it("suppresses the one native HTML navigation after a mobile long press", () => {
    // Mobile browsers synthesize a click after long-press. The existing guard must
    // continue cancelling that click now that HTML uses a native target=_blank link.
    vi.useFakeTimers();
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    try {
      setRepoSession();
      render(<MarkdownContent text="[mobile tutorial](file:web/docs/tutorial.html)" />);
      const link = screen.getByRole("link", { name: "mobile tutorial" });

      fireEvent.touchStart(link, { touches: [{ clientX: 32, clientY: 48 }] });
      act(() => {
        vi.advanceTimersByTime(550);
      });

      expect(screen.getByText("Copy File Path")).toBeTruthy();
      // iOS can also emulate mousedown at finger lift; it must not dismiss the menu.
      fireEvent.mouseDown(link);
      expect(screen.getByText("Copy File Path")).toBeTruthy();
      const followUpClick = new MouseEvent("click", { bubbles: true, cancelable: true });
      expect(link.dispatchEvent(followUpClick)).toBe(false);
      expect(followUpClick.defaultPrevented).toBe(true);
      expect(mockOpenVsCodeRemoteFile).not.toHaveBeenCalled();
      expect(openSpy).not.toHaveBeenCalled();
    } finally {
      openSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("allows the next genuine HTML tap when a long press produces no synthetic click", () => {
    // Some mobile browsers cancel the long-press sequence without emitting the
    // click that normally clears suppression. A later touchstart must scope the
    // guard to the old gesture so the new tap can navigate natively.
    vi.useFakeTimers();
    try {
      setRepoSession();
      render(<MarkdownContent text="[mobile tutorial](file:web/docs/tutorial.html)" />);
      const link = screen.getByRole("link", { name: "mobile tutorial" });

      fireEvent.touchStart(link, { touches: [{ clientX: 32, clientY: 48 }] });
      act(() => {
        vi.advanceTimersByTime(550);
      });
      expect(screen.getByText("Copy File Path")).toBeTruthy();
      fireEvent.touchCancel(link);

      fireEvent.touchStart(link, { touches: [{ clientX: 32, clientY: 48 }] });
      fireEvent.touchEnd(link);
      let preventedBeforeNavigationGuard: boolean | undefined;
      document.addEventListener(
        "click",
        (event) => {
          preventedBeforeNavigationGuard = event.defaultPrevented;
          event.preventDefault();
        },
        { once: true },
      );
      link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      expect(preventedBeforeNavigationGuard).toBe(false);
      expect(mockOpenVsCodeRemoteFile).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves normal external and unsafe standard Markdown links as non-file links", () => {
    mockGetSettings.mockClear();

    render(
      <div>
        <MarkdownContent text="[external](https://example.com/file.ts)" />
        <MarkdownContent text="[unsafe](../outside.ts)" />
      </div>,
    );

    fireEvent.click(screen.getByRole("link", { name: "external" }));
    fireEvent.click(screen.getByRole("link", { name: "unsafe" }));

    expect(mockGetSettings).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "external" }).getAttribute("href")).toBe("https://example.com/file.ts");
    expect(screen.getByRole("link", { name: "unsafe" }).getAttribute("href")).toBe("../outside.ts");
  });

  it("opens a backend-resolved context menu for image file links", async () => {
    mockResolveFileLinkAction.mockResolvedValue({
      absolutePath: "/repo/artifacts/preview.png",
      requestedPath: "artifacts/preview.png",
      exists: true,
      isFile: true,
      isDirectory: false,
      isImage: true,
      mimeType: "image/png",
      canRevealInFinder: true,
      platform: "darwin",
    });
    setRepoSession();

    render(<MarkdownContent text="[preview](file:artifacts/preview.png)" />);
    fireEvent.contextMenu(screen.getByRole("link", { name: "preview" }), { clientX: 24, clientY: 40 });

    expect(screen.getByText("Copy File Path")).toBeTruthy();
    expect(await screen.findByText("Open in Finder")).toBeTruthy();
    // No editor is chosen in Settings, so the menu offers none.
    expect(screen.queryByText(/^Open in VS Code/)).toBeNull();
    fireEvent.click(screen.getByText("Preview in Takode"));

    const image = await screen.findByTestId("lightbox-image");
    // The full-quality image variant, the same one the image viewer shows.
    expect(image.getAttribute("src")).toContain("/api/fs/file-link/image?");
    expect(image.getAttribute("src")).toContain("variant=full");
    expect(image.getAttribute("src")).toContain("path=artifacts%2Fpreview.png");
    expect(image.getAttribute("src")).toContain("sessionId=s1");
  });

  // HTML pages, PDFs and images open outside the file viewer, so the link's menu offers Download too:
  // the resolved file, read through the linking session, which may live on a remote host.
  it("downloads a linked file from its context menu, whatever its size", async () => {
    mockDownloadFileLink.mockReset().mockResolvedValue(undefined);
    const resolved = {
      absolutePath: "/repo/out/report.html",
      requestedPath: "out/report.html",
      exists: true,
      isFile: true,
      isDirectory: false,
      isImage: false,
      size: 1200,
      canRevealInFinder: false,
      platform: "linux",
    };
    mockResolveFileLinkAction.mockResolvedValue(resolved);
    setRepoSession();

    const view = render(<MarkdownContent text="[report](file:out/report.html)" />);
    fireEvent.contextMenu(screen.getByRole("link", { name: "report" }), { clientX: 10, clientY: 12 });
    fireEvent.click(await screen.findByText("Download"));
    expect(mockDownloadFileLink.mock.calls[0]![0]).toMatchObject({ path: "/repo/out/report.html", sessionId: "s1" });
    view.unmount();

    mockResolveFileLinkAction.mockResolvedValue({ ...resolved, size: 900 * 1024 * 1024 });
    render(<MarkdownContent text="[report](file:out/report.html)" />);
    fireEvent.contextMenu(screen.getByRole("link", { name: "report" }), { clientX: 10, clientY: 12 });
    fireEvent.click(await screen.findByText("Download"));
    expect(mockDownloadFileLink).toHaveBeenCalledTimes(2);
  });

  // A film can go straight to a window of its own, by its link's menu or a Cmd/Ctrl-click.
  it("opens a film in its own window from its link", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    mockResolveFileLinkAction.mockResolvedValue({ absolutePath: "/repo/out/clip.mp4", exists: true, isFile: true });
    setRepoSession();
    render(<MarkdownContent text="[clip](file:out/clip.mp4) and [notes](file:out/notes.txt)" />);
    const link = screen.getByRole("link", { name: "clip" });
    fireEvent.click(link, { ctrlKey: true });
    expect(String(open.mock.calls[0]![0])).toContain("#/media?path=out%2Fclip.mp4");
    fireEvent.contextMenu(link, { clientX: 10, clientY: 12 });
    fireEvent.click(await screen.findByText(/^Open in new window/));
    expect(open).toHaveBeenCalledTimes(2);
    fireEvent.contextMenu(screen.getByRole("link", { name: "notes" }), { clientX: 10, clientY: 12 });
    await screen.findByText("Copy File Path");
    expect(screen.queryByText(/^Open in new window/)).toBeNull();
    open.mockRestore();
  });

  // On a phone the menu saves through the share sheet. When a slow fetch outlasts the tap's
  // permission to open the sheet, the file opens in the viewer, whose Save gives it a fresh tap.
  it("saves a linked file through the share sheet on a phone, falling back to the viewer", async () => {
    const { ShareNeedsTapError } = await import("../api/file-link-actions.js");
    const { FileViewerHost, closeFileViewers } = await import("./FileViewer.js");
    mockSavesThroughShareSheet.mockReturnValue(true);
    mockDownloadFileLink.mockReset().mockRejectedValue(new ShareNeedsTapError());
    mockReadFileLinkText.mockResolvedValue({ absolutePath: "/repo/out/clip.mp4", content: "" });
    const resolved = {
      absolutePath: "/repo/out/clip.mp4",
      requestedPath: "out/clip.mp4",
      exists: true,
      isFile: true,
      isDirectory: false,
      isImage: false,
      size: 1200,
      canRevealInFinder: false,
      platform: "linux",
    };
    mockResolveFileLinkAction.mockResolvedValue(resolved);
    setRepoSession();

    const view = render(
      <>
        <MarkdownContent text="[clip](file:out/clip.mp4)" />
        <FileViewerHost />
      </>,
    );
    fireEvent.contextMenu(screen.getByRole("link", { name: "clip" }), { clientX: 10, clientY: 12 });
    fireEvent.click(await screen.findByText("Save"));
    expect(mockDownloadFileLink.mock.calls[0]![0]).toMatchObject({ path: "/repo/out/clip.mp4", sessionId: "s1" });
    expect(await screen.findByRole("dialog", { name: "clip.mp4" })).toBeTruthy();
    act(() => closeFileViewers());
    view.unmount();

    // A film takes a while, so it is saved from the viewer, whose button shows how far it is.
    mockDownloadFileLink.mockReset().mockReturnValue(new Promise(() => {}));
    mockResolveFileLinkAction.mockResolvedValue({ ...resolved, size: 90 * 1024 * 1024 });
    render(
      <>
        <MarkdownContent text="[clip](file:out/clip.mp4)" />
        <FileViewerHost />
      </>,
    );
    fireEvent.contextMenu(screen.getByRole("link", { name: "clip" }), { clientX: 10, clientY: 12 });
    fireEvent.click(await screen.findByText("Save"));
    expect(await screen.findByRole("button", { name: "Downloading" })).toBeTruthy();
    expect(mockDownloadFileLink).toHaveBeenCalledTimes(1);
    act(() => closeFileViewers());
    mockSavesThroughShareSheet.mockReturnValue(false);
  });

  it("copies the backend-resolved absolute file path from the context menu", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const clipboardNavigator = { ...window.navigator, clipboard: { writeText } };
    Object.defineProperty(window, "navigator", {
      value: clipboardNavigator,
      configurable: true,
    });
    Object.defineProperty(globalThis, "navigator", {
      value: clipboardNavigator,
      configurable: true,
    });
    const alertSpy = vi.spyOn(window, "alert").mockImplementation(() => {});
    mockResolveFileLinkAction.mockResolvedValue({
      absolutePath: "/repo/web/src/app.ts",
      requestedPath: "web/src/app.ts",
      exists: true,
      isFile: true,
      isDirectory: false,
      isImage: false,
      canRevealInFinder: false,
      platform: "linux",
    });
    setRepoSession();

    render(<MarkdownContent text="[app](file:web/src/app.ts)" />);
    fireEvent.contextMenu(screen.getByRole("link", { name: "app" }), { clientX: 10, clientY: 12 });
    fireEvent.click(await screen.findByText("Copy File Path"));

    await waitFor(() => {
      expect(mockResolveFileLinkAction).toHaveBeenCalled();
      if (alertSpy.mock.calls.length) {
        throw new Error(String(alertSpy.mock.calls[0]?.[0]));
      }
      expect(writeText).toHaveBeenCalledWith("/repo/web/src/app.ts");
    });
    expect(alertSpy).not.toHaveBeenCalled();
    alertSpy.mockRestore();
    expect(screen.queryByText("Open in Finder")).toBeNull();
    expect(screen.queryByText("Preview in Takode")).toBeNull();
  });

  it("copies a backend-resolved path even when the file is missing", async () => {
    // Missing targets should still expose the absolute path because copy is a
    // path action, not a file-open action.
    const writeText = vi.fn().mockResolvedValue(undefined);
    const clipboardNavigator = { ...window.navigator, clipboard: { writeText } };
    Object.defineProperty(window, "navigator", {
      value: clipboardNavigator,
      configurable: true,
    });
    Object.defineProperty(globalThis, "navigator", {
      value: clipboardNavigator,
      configurable: true,
    });
    const alertSpy = vi.spyOn(window, "alert").mockImplementation(() => {});
    mockResolveFileLinkAction.mockResolvedValue({
      absolutePath: "/repo/missing.ts",
      requestedPath: "missing.ts",
      exists: false,
      isFile: false,
      isDirectory: false,
      isImage: false,
      canRevealInFinder: false,
      platform: "linux",
    });
    setRepoSession();

    render(<MarkdownContent text="[missing](file:missing.ts)" />);
    fireEvent.contextMenu(screen.getByRole("link", { name: "missing" }), { clientX: 10, clientY: 12 });
    await screen.findByText("File unavailable");
    fireEvent.click(await screen.findByText("Copy File Path"));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("/repo/missing.ts");
    });
    expect(alertSpy).not.toHaveBeenCalled();
    alertSpy.mockRestore();
  });

  // File links open in Takode's own viewer, read on the machine that holds the file, so they work
  // on phones and for files on another machine than the browser's. The editor is an explicit
  // action in the viewer and in the link's menu.
  describe("file links open in Takode's file viewer", () => {
    function renderWithViewer(text: string) {
      return render(
        <>
          <MarkdownContent text={text} />
          <FileViewerHost />
        </>,
      );
    }

    function markedLines(viewer: HTMLElement): number[] {
      return [...viewer.querySelectorAll("[data-marked]")].map((row) => Number(row.getAttribute("data-line")));
    }

    it("shows a code file scrolled to and marking the lines a link points at, without launching an editor", async () => {
      const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
      mockReadFileLinkText.mockResolvedValue({
        absolutePath: "/tmp/project/config.ts",
        content: Array.from({ length: 60 }, (_, index) => `const line${index + 1} = ${index + 1};`).join("\n"),
      });
      renderWithViewer("[config.ts:53-54](file:/tmp/project/config.ts:53-54)");
      fireEvent.click(screen.getByRole("link", { name: "config.ts:53-54" }));

      const viewer = await screen.findByRole("dialog", { name: "config.ts" });
      await waitFor(() => expect(markedLines(viewer)).toEqual([53, 54]));
      expect(openSpy).not.toHaveBeenCalled();
      openSpy.mockRestore();
    });

    it("reads repo-relative links through the linking session, which resolves them on its machine", async () => {
      mockReadFileLinkText.mockResolvedValue({ absolutePath: "/repo/web/src/components/TopBar.tsx", content: "x" });
      setRepoSession();
      renderWithViewer("[TopBar.tsx](file:web/src/components/TopBar.tsx:162)");
      fireEvent.click(screen.getByRole("link", { name: "TopBar.tsx" }));

      await screen.findByRole("dialog", { name: "TopBar.tsx" });
      expect(mockReadFileLinkText).toHaveBeenCalledWith(
        { path: "web/src/components/TopBar.tsx", isRelative: true, sessionId: "s1", line: 162 },
        expect.any(AbortSignal),
      );
    });

    it("keeps line ranges from GitHub-style fragments and line suffixes on standard repo links", async () => {
      mockReadFileLinkText.mockResolvedValue({
        absolutePath: "/repo/web/src/components/QuestDetailPanel.tsx",
        content: Array.from({ length: 80 }, (_, index) => `line ${index + 1}`).join("\n"),
      });
      setRepoSession();
      renderWithViewer(
        "[Panel](web/src/components/QuestDetailPanel.tsx#L42-L45) [Line](web/src/components/QuestDetailPanel.tsx:7)",
      );

      fireEvent.click(screen.getByRole("link", { name: "Panel" }));
      const range = await screen.findByRole("dialog", { name: "QuestDetailPanel.tsx" });
      await waitFor(() => expect(markedLines(range)).toEqual([42, 43, 44, 45]));
      fireEvent.click(within(range).getByRole("button", { name: "Close file" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

      fireEvent.click(screen.getByRole("link", { name: "Line" }));
      const line = await screen.findByRole("dialog", { name: "QuestDetailPanel.tsx" });
      await waitFor(() => expect(markedLines(line)).toEqual([7]));
    });

    it("shows a folder's files and opens one above it", async () => {
      mockResolveFileLinkAction.mockImplementation(async ({ path }: { path: string }) => ({
        absolutePath: path.replace(/\/$/, ""),
        requestedPath: path,
        exists: true,
        isFile: !path.endsWith("/"),
        isDirectory: path.endsWith("/"),
        isImage: false,
        canRevealInFinder: false,
        platform: "linux",
      }));
      mockReadFileLinkFolder.mockResolvedValue({
        path: "/home/coder/reports",
        truncated: false,
        entries: [
          { name: "old", path: "/home/coder/reports/old", isDirectory: true, size: 0, modifiedAt: 1 },
          { name: "run.log", path: "/home/coder/reports/run.log", isDirectory: false, size: 2048, modifiedAt: 1 },
        ],
      });
      mockReadFileLinkText.mockResolvedValue({ absolutePath: "/home/coder/reports/run.log", content: "started\ndone" });
      renderWithViewer("[the reports](file:/home/coder/reports/)");
      fireEvent.click(screen.getByRole("link", { name: "the reports" }));

      const folder = await screen.findByRole("dialog", { name: "reports" });
      expect(within(folder).getByText("2.0 KB")).toBeTruthy();
      // The machine holding the files is named beside their folder.
      expect(within(folder).getByText("devbox ·")).toBeTruthy();
      fireEvent.click(within(folder).getByRole("button", { name: /run\.log/ }));
      const file = await screen.findByRole("dialog", { name: "run.log" });
      expect(within(file).getByText("done")).toBeTruthy();
      expect(screen.getByRole("dialog", { name: "reports" })).toBeTruthy();
    });

    it("says why it can't show a file instead of failing silently", async () => {
      mockReadFileLinkText.mockRejectedValue(new FileLinkRequestError("Not a text file", 415, 40000));
      mockResolveFileLinkAction.mockImplementation(async ({ path }: { path: string }) => ({
        absolutePath: path,
        requestedPath: path,
        exists: true,
        isFile: true,
        isDirectory: false,
        isImage: false,
        size: 40000,
        canRevealInFinder: false,
        platform: "linux",
      }));
      renderWithViewer("[model.bin](file:/tmp/model.bin)");
      fireEvent.click(screen.getByRole("link", { name: "model.bin" }));

      const viewer = await screen.findByRole("dialog", { name: "model.bin" });
      expect(await within(viewer).findByText("Takode can't show this kind of file (39 KB).")).toBeTruthy();
    });

    it("opens HTML-like non-HTML suffixes in the viewer, not a browser tab", async () => {
      // Only a final .html or .pdf extension opens a browser tab.
      mockReadFileLinkText.mockResolvedValue({
        absolutePath: "/repo/web/docs/tutorial.html.txt",
        content: "<p>hi</p>",
      });
      setRepoSession();
      renderWithViewer("[source](file:web/docs/tutorial.html.txt)");
      const link = screen.getByRole("link", { name: "source" });
      expect(link.getAttribute("target")).toBeNull();
      fireEvent.click(link);
      expect(await screen.findByRole("dialog", { name: "tutorial.html.txt" })).toBeTruthy();
    });

    it("opens PDFs in a browser tab from the machine that holds them", () => {
      setRepoSession();
      render(<MarkdownContent text="[report](file:out/eval.pdf)" />);
      const link = screen.getByRole("link", { name: "report" });
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("href")).toBe("/api/fs/file-link/pdf?path=out%2Feval.pdf&isRelative=1&sessionId=s1");
    });

    it("still opens the viewer when checking for an image fails", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      mockResolveFileLinkAction.mockRejectedValueOnce(new Error("resolve unavailable"));
      mockReadFileLinkText.mockResolvedValue({ absolutePath: "/tmp/app.ts", content: "x" });
      renderWithViewer("[app](file:/tmp/app.ts)");
      fireEvent.click(screen.getByRole("link", { name: "app" }));
      expect(await screen.findByRole("dialog", { name: "app.ts" })).toBeTruthy();
      expect(warnSpy).toHaveBeenCalled();
      warnSpy.mockRestore();
    });
  });

  // Open in VS Code opens on the user's own computer, so it reaches a file directly only on that
  // computer, and on other machines over Remote-SSH once their SSH host is set up.
  describe("Open in VS Code from a file link's menu", () => {
    async function openMenu(text: string, name: string) {
      render(<MarkdownContent text={text} />);
      fireEvent.contextMenu(screen.getByRole("link", { name }), { clientX: 10, clientY: 12 });
    }

    it("opens a file on another machine over Remote-SSH at the linked line", async () => {
      mockGetSettings.mockResolvedValue({ editorConfig: { editor: "vscode-local" } });
      const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
      setRepoSession();
      await openMenu("[app.ts](file:web/src/app.ts:7:3)", "app.ts");
      fireEvent.click(await screen.findByText("Open in VS Code"));
      expect(openSpy).toHaveBeenCalledWith(
        "vscode://vscode-remote/ssh-remote+devbox/repo/web/src/app.ts:7:3",
        "_blank",
        "noopener,noreferrer",
      );
      openSpy.mockRestore();
    });

    it("opens a file on the user's own computer with a local link", async () => {
      mockGetSettings.mockResolvedValue({ editorConfig: { editor: "vscode-local" } });
      mockUseFileMachine.mockReturnValue({
        name: "laptop",
        settings: { claudeBinary: "", codexBinary: "", editorAccess: "local" },
      });
      const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
      await openMenu("[config.ts:53-54](file:/tmp/project/config.ts:53-54)", "config.ts:53-54");
      fireEvent.click(await screen.findByText("Open in VS Code"));
      expect(openSpy).toHaveBeenCalledWith(
        "vscode://file//tmp/project/config.ts:53:1",
        "_blank",
        "noopener,noreferrer",
      );
      openSpy.mockRestore();
    });

    it("grays the item out for a machine that isn't set up", async () => {
      mockGetSettings.mockResolvedValue({ editorConfig: { editor: "vscode-local" } });
      mockUseFileMachine.mockReturnValue({ name: "cobalt", settings: { claudeBinary: "", codexBinary: "" } });
      await openMenu("[app.ts](file:/tmp/app.ts)", "app.ts");
      // A disabled menu item is shown but can't be chosen.
      const item = await screen.findByText("Open in VS Code: not set up for cobalt");
      expect(item.closest("button")).toBeNull();
    });

    it("sends a line range's start and end to the Takode VS Code extension", async () => {
      mockGetSettings.mockResolvedValue({ editorConfig: { editor: "vscode-remote" } });
      mockOpenVsCodeRemoteFile.mockResolvedValue({ ok: true, sourceId: "window-a", commandId: "cmd-range" });
      await openMenu("[config.ts:53-54](file:/tmp/project/config.ts:53-54)", "config.ts:53-54");
      fireEvent.click(await screen.findByText("Open in VS Code"));
      await waitFor(() =>
        expect(mockOpenVsCodeRemoteFile).toHaveBeenCalledWith({
          absolutePath: "/tmp/project/config.ts",
          line: 53,
          column: 1,
          endLine: 54,
        }),
      );
    });

    it("shows the remote VSCode error when the server reports no running VSCode window", async () => {
      mockGetSettings.mockResolvedValue({ editorConfig: { editor: "vscode-remote" } });
      mockOpenVsCodeRemoteFile.mockRejectedValue(new Error("No running VSCode was detected on this machine."));
      const alertSpy = vi.spyOn(window, "alert").mockImplementation(() => {});
      await openMenu("[app.ts](file:/tmp/project/app.ts:7:3)", "app.ts");
      fireEvent.click(await screen.findByText("Open in VS Code"));
      await waitFor(() => expect(alertSpy).toHaveBeenCalledWith("No running VSCode was detected on this machine."));
      alertSpy.mockRestore();
    });
  });

  it("opens the file-link menu from a mobile long press without launching the editor", async () => {
    vi.useFakeTimers();
    try {
      setRepoSession();
      render(
        <>
          <MarkdownContent text="[mobile](file:web/src/mobile.ts)" />
          <FileViewerHost />
        </>,
      );

      fireEvent.touchStart(screen.getByRole("link", { name: "mobile" }), {
        touches: [{ clientX: 32, clientY: 48 }],
      });
      act(() => {
        vi.advanceTimersByTime(550);
      });

      expect(screen.getByText("Copy File Path")).toBeTruthy();
      // The click the browser sends after a long press must not also open the file.
      fireEvent.click(screen.getByRole("link", { name: "mobile" }));
      expect(screen.queryByRole("dialog", { name: "mobile.ts" })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
