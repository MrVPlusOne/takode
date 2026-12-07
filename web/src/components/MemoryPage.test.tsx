// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  MemoryCatalogResponse,
  MemoryRecentCommit,
  MemoryRecordResponse,
  MemorySpacesResponse,
  MemoryUpdateDiffResponse,
} from "../api.js";
import type { SessionState } from "../types.js";

vi.hoisted(() => {
  if (typeof globalThis.window !== "undefined" && typeof globalThis.window.matchMedia !== "function") {
    Object.defineProperty(globalThis.window, "matchMedia", {
      writable: true,
      configurable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });
  }
});

const mockListMemorySpaces = vi.fn();
const mockGetMemoryCatalog = vi.fn();
const mockGetMemoryRecord = vi.fn();
const mockGetMemoryUpdateDiff = vi.fn();
const mockOpenVsCodeRemoteFile = vi.fn();

vi.mock("../api.js", () => ({
  api: {
    listMemorySpaces: (...args: unknown[]) => mockListMemorySpaces(...args),
    getMemoryCatalog: (...args: unknown[]) => mockGetMemoryCatalog(...args),
    getMemoryRecord: (...args: unknown[]) => mockGetMemoryRecord(...args),
    getMemoryUpdateDiff: (...args: unknown[]) => mockGetMemoryUpdateDiff(...args),
    openVsCodeRemoteFile: (...args: unknown[]) => mockOpenVsCodeRemoteFile(...args),
  },
}));

import { MemoryPage } from "./MemoryPage.js";
import { useStore } from "../store.js";

function spacesResponse(): MemorySpacesResponse {
  return {
    currentServerId: "server-test",
    currentServerSlug: "prod",
    currentSessionSpaceSlug: "Takode",
    spaces: [
      {
        slug: "prod",
        root: "/Users/test/.companion/memory/prod/Takode",
        current: true,
        initialized: true,
        authoredDirs: ["current", "knowledge", "procedures", "decisions", "references", "artifacts"],
        hasAuthoredData: true,
        sessionSpaceSlug: "Takode",
        serverId: "server-test",
      },
      {
        slug: "prod",
        root: "/Users/test/.companion/memory/prod/Other",
        current: false,
        initialized: true,
        authoredDirs: ["current"],
        hasAuthoredData: true,
        sessionSpaceSlug: "Other",
        serverId: "server-test",
      },
    ],
  };
}

function spacesResponseWithMsi(): MemorySpacesResponse {
  const base = spacesResponse();
  return {
    ...base,
    spaces: [
      base.spaces[0],
      {
        slug: "prod",
        root: "/Users/test/.companion/memory/prod/Acme",
        current: false,
        initialized: true,
        authoredDirs: ["current"],
        hasAuthoredData: true,
        sessionSpaceSlug: "Acme",
        serverId: "server-test",
      },
      base.spaces[1],
    ],
  };
}

function makeSession(overrides: Partial<SessionState> = {}): SessionState {
  return {
    session_id: "session-1",
    cwd: "/repo",
    permission_mode: "default",
    messages: [],
    tasks: [],
    allowed_tools: [],
    mcp_servers: [],
    created_at: Date.now(),
    last_activity_at: Date.now(),
    ...overrides,
  } as SessionState;
}

function recentCommit(overrides: Partial<MemoryRecentCommit> = {}): MemoryRecentCommit {
  return {
    sha: "abcdef123456",
    shortSha: "abcdef1",
    timestamp: 1_700_000_000_000,
    message: "Seed memory",
    authorName: "Takode Memory",
    authorEmail: "takode-memory@local",
    actor: "session:1576",
    quest: "q-1220",
    session: "session:1576",
    sources: ["q-1220"],
    changedFiles: [{ status: "A", path: "knowledge/service-x.md" }],
    ...overrides,
  };
}

function catalogResponse(): MemoryCatalogResponse {
  return {
    repo: {
      root: "/Users/test/.companion/memory/prod/Takode",
      serverId: "server-test",
      serverSlug: "prod",
      sessionSpaceSlug: "Takode",
      initialized: true,
      authoredDirs: ["current", "knowledge", "procedures", "decisions", "references", "artifacts"],
    },
    entries: [
      {
        id: "knowledge/service-x.md",
        type: "knowledge",
        folder: "knowledge",
        updated: "2026-09-01",
        touched: "2026-09-01",
        path: "knowledge/service-x.md",
        description: "Explains Service X config and failure modes.",
        source: ["q-1220", "session:1576:99"],
        machines: ["laptop"],
        facets: { project: ["takode"] },
      },
      {
        id: "procedures/run-service.md",
        type: "procedure",
        folder: "procedures",
        updated: "2026-09-01",
        touched: "2026-09-01",
        path: "procedures/run-service.md",
        description: "Starts the local service.",
        source: ["q-1227"],
        machines: ["laptop"],
        facets: {},
      },
      {
        id: "decisions/memory-policy.md",
        type: "decision",
        folder: "decisions",
        updated: "2026-09-01",
        touched: "2026-09-01",
        path: "decisions/memory-policy.md",
        description: "Records how memory catalog freshness is evaluated.",
        source: ["q-1220"],
        machines: ["laptop"],
        facets: {},
      },
    ],
    issues: [
      {
        severity: "warning",
        path: "knowledge/service-x.md",
        message: 'Obsolete memory frontmatter field "title" is ignored.',
      },
    ],
    issueCounts: { errors: 0, warnings: 1 },
    lock: { locked: false, lockPath: "/Users/test/.companion/memory/prod/Takode/.git/takode-memory.lock" },
    git: {
      dirty: true,
      status: "?? current/live.md",
      statusEntries: [{ code: "??", path: "current/live.md", raw: "?? current/live.md" }],
      recentCommits: [
        recentCommit(),
        recentCommit({
          sha: "bcdef234567",
          shortSha: "bcdef23",
          message: "Document procedure",
          actor: null,
          quest: null,
          session: null,
          sources: [],
          changedFiles: [{ status: "M", path: "procedures/run-service.md" }],
        }),
      ],
    },
  };
}

function catalogWithTwentyCommits(): MemoryCatalogResponse {
  return {
    ...catalogResponse(),
    git: {
      ...catalogResponse().git,
      recentCommits: Array.from({ length: 20 }, (_, index) =>
        recentCommit({
          sha: `abcdef${index}`.padEnd(12, "0"),
          shortSha: `c${index}`.padEnd(7, "0"),
          message: `Memory edit ${index}`,
          changedFiles: [{ status: "M", path: index % 2 ? "procedures/run-service.md" : "knowledge/service-x.md" }],
        }),
      ),
    },
  };
}

function otherCatalogResponse(): MemoryCatalogResponse {
  return {
    ...catalogResponse(),
    repo: {
      root: "/Users/test/.companion/memory/prod/Other",
      serverId: "server-test",
      serverSlug: "prod",
      sessionSpaceSlug: "Other",
      initialized: true,
      authoredDirs: ["current"],
    },
    entries: [
      {
        id: "current/other-state.md",
        type: "current",
        folder: "current",
        updated: "2026-09-01",
        touched: "2026-09-01",
        path: "current/other-state.md",
        description: "Other session-space state.",
        source: ["q-1237"],
        machines: ["laptop"],
        facets: {},
      },
    ],
    issues: [],
    issueCounts: { errors: 0, warnings: 0 },
    git: { dirty: false, status: "", statusEntries: [], recentCommits: [] },
  };
}

function recordResponse(path = "knowledge/service-x.md"): MemoryRecordResponse {
  if (path === "procedures/run-service.md") {
    return {
      repo: catalogResponse().repo,
      file: {
        id: "procedures/run-service.md",
        type: "procedure",
        folder: "procedures",
        updated: "2026-09-01",
        path: "procedures/run-service.md",
        absolutePath: "/Users/test/.companion/memory/prod/Takode/procedures/run-service.md",
        description: "Starts the local service.",
        source: ["q-1227"],
        machines: ["laptop"],
        frontmatter: {},
        body: "Run `bun run dev` from the web directory.",
        content: "---\ndescription: Starts the local service.\n---\n\nRun `bun run dev` from the web directory.",
      },
      issues: [],
    };
  }

  return {
    repo: catalogResponse().repo,
    file: {
      id: "knowledge/service-x.md",
      type: "knowledge",
      folder: "knowledge",
      updated: "2026-09-01",
      path: "knowledge/service-x.md",
      absolutePath: "/Users/test/.companion/memory/prod/Takode/knowledge/service-x.md",
      description: "Explains Service X config and failure modes.",
      source: ["q-1220", "session:1576:99"],
      machines: ["laptop", "devbox"],
      frontmatter: { facets: { project: ["takode"] } },
      body: "Service X is started through a local dev command.",
      content: "---\ndescription: Explains Service X config and failure modes.\n---\n\nService X",
    },
    issues: [
      {
        severity: "warning",
        path: "knowledge/service-x.md",
        message: 'Obsolete memory frontmatter field "title" is ignored.',
      },
    ],
  };
}

function otherRecordResponse(): MemoryRecordResponse {
  return {
    repo: otherCatalogResponse().repo,
    file: {
      id: "current/other-state.md",
      type: "current",
      folder: "current",
      updated: "2026-09-01",
      path: "current/other-state.md",
      absolutePath: "/Users/test/.companion/memory/prod/Other/current/other-state.md",
      description: "Other session-space state.",
      source: ["q-1237"],
      machines: ["laptop"],
      frontmatter: {},
      body: "Other memory detail.",
      content: "---\ndescription: Other session-space state.\n---\n\nOther memory detail.",
    },
    issues: [],
  };
}

function updateDiffResponse(commit = recentCommit()): MemoryUpdateDiffResponse {
  const longLineTail =
    "alpha-beta-gamma-delta-epsilon-zeta-eta-theta-iota-kappa-lambda-mu-nu-xi-omicron-pi-rho-sigma-tau";
  const oldLines = Array.from({ length: 24 }, (_, index) => `Service X unchanged context ${index + 1}.`);
  const newLines = [...oldLines];
  oldLines[3] = "Service X is started through an old command.";
  newLines[3] = `Service X is started through the updated command. ${longLineTail}`;
  oldLines[20] = "Service X retry policy uses the old interval.";
  newLines[20] = "Service X retry policy uses the updated interval.";

  return {
    repo: catalogResponse().repo,
    commit,
    diff: [
      "diff --git a/knowledge/service-x.md b/knowledge/service-x.md",
      "index 1111111..2222222 100644",
      "--- a/knowledge/service-x.md",
      "+++ b/knowledge/service-x.md",
      "@@ -2,5 +2,5 @@",
      " Service X unchanged context 2.",
      " Service X unchanged context 3.",
      "-Service X is started through an old command.",
      `+Service X is started through the updated command. ${longLineTail}`,
      " Service X unchanged context 5.",
      " Service X unchanged context 6.",
      "@@ -19,5 +19,5 @@",
      " Service X unchanged context 19.",
      " Service X unchanged context 20.",
      "-Service X retry policy uses the old interval.",
      "+Service X retry policy uses the updated interval.",
      " Service X unchanged context 22.",
      " Service X unchanged context 23.",
      "",
    ].join("\n"),
    sourceFiles: [
      {
        status: "M",
        path: "knowledge/service-x.md",
        oldText: oldLines.join("\n"),
        newText: newLines.join("\n"),
      },
    ],
  };
}

describe("MemoryPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Opened folders are remembered in this browser; each test starts with them collapsed.
    localStorage.clear();
    useStore.getState().reset();
    mockListMemorySpaces.mockResolvedValue(spacesResponse());
    mockGetMemoryCatalog.mockImplementation((opts?: { root?: string }) => {
      if (opts?.root?.endsWith("/Other")) return Promise.resolve(otherCatalogResponse());
      if (opts?.root?.endsWith("/Acme")) {
        const catalog = catalogResponse();
        return Promise.resolve({
          ...catalog,
          repo: {
            ...catalog.repo,
            root: "/Users/test/.companion/memory/prod/Acme",
            sessionSpaceSlug: "Acme",
          },
        });
      }
      return Promise.resolve(catalogResponse());
    });
    mockGetMemoryRecord.mockImplementation((opts?: { root?: string; path?: string }) =>
      Promise.resolve(opts?.root?.endsWith("/Other") ? otherRecordResponse() : recordResponse(opts?.path)),
    );
    mockGetMemoryUpdateDiff.mockImplementation((opts?: { sha?: string }) => {
      const commit = catalogResponse().git.recentCommits.find((item) => item.sha === opts?.sha) ?? recentCommit();
      return Promise.resolve(updateDiffResponse(commit));
    });
    mockOpenVsCodeRemoteFile.mockResolvedValue({ ok: true, sourceId: "source", commandId: "cmd" });
  });

  it("renders a compact header, tabbed side panel, grouped records, and contained detail", async () => {
    // Validates the Memory browser surface stays dense: no large Spaces column, tabbed left panel, and contained detail.
    const { container } = render(<MemoryPage embedded />);

    expect(await screen.findByRole("heading", { name: "Memory" })).toBeInTheDocument();
    expect(screen.getByLabelText("Memory space")).toHaveValue("/Users/test/.companion/memory/prod/Takode");
    expect(screen.queryByRole("complementary", { name: "Memory spaces" })).not.toBeInTheDocument();
    expect(screen.getByTestId("memory-side-panel")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Records" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Recent updates" })).toHaveAttribute("aria-selected", "false");
    // Folders start collapsed; expanding one shows its records.
    expect(await screen.findByRole("button", { name: /knowledge.*1/i })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: /procedures.*1/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /knowledge.*1/i }));

    const knowledgeGroup = screen.getByRole("region", { name: "knowledge memory records" });
    expect(within(knowledgeGroup).getByText("service-x.md")).toBeInTheDocument();
    expect(within(knowledgeGroup).getByText("Explains Service X config and failure modes.")).toBeInTheDocument();
    expect(within(knowledgeGroup).queryByText("q-1220")).not.toBeInTheDocument();

    expect(await screen.findByText("Service X is started through a local dev command.")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "q-1220" })[0]).toHaveAttribute("href", "#/questmaster?quest=q-1220");
    expect(screen.getByRole("link", { name: "session:1576:99" })).toHaveAttribute("href", "#/session/1576/msg/99");
    // The machines a note was written on tell the reader which environment its paths describe.
    expect(screen.getByTestId("memory-record-machines")).toHaveTextContent("laptopdevbox");
    // The side panel takes its width from a draggable divider.
    expect(screen.getByTestId("memory-page-layout")).toHaveClass("lg:grid-cols-[var(--split-w)_minmax(0,1fr)]");
    expect(screen.getByRole("separator", { name: "Resize the memory side panel" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Memory detail" })).toHaveClass("min-w-0", "overflow-hidden");
    expect(screen.getByTestId("memory-detail-body")).toHaveClass("space-y-4");
    expect(screen.getByTestId("memory-detail-body")).not.toHaveClass("grid");
    expect(screen.getByTestId("memory-record-current-content").querySelector(".max-w-none")).toBeTruthy();
    expect(container.querySelector("aside")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Open record" }));
    await waitFor(() =>
      expect(mockOpenVsCodeRemoteFile).toHaveBeenCalledWith({
        absolutePath: "/Users/test/.companion/memory/prod/Takode/knowledge/service-x.md",
        targetKind: "file",
      }),
    );

    fireEvent.click(screen.getByRole("tab", { name: "Recent updates" }));
    expect(screen.getByRole("tab", { name: "Records" })).toHaveAttribute("aria-selected", "false");
    expect(screen.getByRole("tab", { name: "Recent updates" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "Recent updates" })).toHaveClass("min-h-0", "flex-1");
    expect(screen.getAllByText(/by session:1576/).length).toBeGreaterThan(0);
    expect(screen.getByText("source unknown")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open" })).not.toBeInTheDocument();
  });

  it("selects recent updates and renders the committed diff in the detail pane", async () => {
    render(<MemoryPage embedded />);

    expect(await screen.findByText("Service X is started through a local dev command.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Recent updates" }));
    expect(await screen.findByText("Selected update")).toBeInTheDocument();
    expect(screen.queryByText("Selected record")).not.toBeInTheDocument();
    expect(screen.getByTestId("memory-update-detail-body")).toBeInTheDocument();
    // Long diff lines should scroll inside the shared diff frame instead of being clipped by a caller wrapper.
    const diffScroll = screen.getByTestId("memory-update-diff-scroll");
    expect(diffScroll).toHaveClass("min-w-0", "max-w-full", "overflow-x-auto");
    expect(diffScroll).not.toHaveClass("overflow-hidden");
    const sharedScrollFrame = diffScroll.querySelector(".diff-scroll-frame");
    expect(sharedScrollFrame).toBeTruthy();
    expect(diffScroll.querySelector(".diff-sticky-file-headers")).toBeTruthy();
    expect(sharedScrollFrame?.querySelector(".diff-file-body")).toBeTruthy();
    expect(diffScroll.querySelector(".diff-gutter")).toBeTruthy();
    expect(screen.getAllByText("service-x.md").length).toBeGreaterThan(0);
    expect(
      (
        await screen.findAllByText((_, element) =>
          Boolean(element?.textContent?.includes("Service X is started through the updated command.")),
        )
      ).length,
    ).toBeGreaterThan(0);
    expect(
      Array.from(diffScroll.querySelectorAll(".diff-content")).some((element) =>
        element.textContent?.includes("alpha-beta-gamma-delta-epsilon"),
      ),
    ).toBe(true);
    expect(screen.queryByText("Service X unchanged context 10.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Show \d+ unchanged lines/ }));
    expect(screen.getByText("Service X unchanged context 10.")).toBeInTheDocument();
    await waitFor(() =>
      expect(mockGetMemoryUpdateDiff).toHaveBeenCalledWith({
        root: "/Users/test/.companion/memory/prod/Takode",
        sha: "abcdef123456",
      }),
    );

    fireEvent.click(screen.getByText("Document procedure"));
    expect(await screen.findByText("procedures/run-service.md")).toBeInTheDocument();
    await waitFor(() =>
      expect(mockGetMemoryUpdateDiff).toHaveBeenLastCalledWith({
        root: "/Users/test/.companion/memory/prod/Takode",
        sha: "bcdef234567",
      }),
    );

    fireEvent.click(screen.getByRole("tab", { name: "Records" }));
    expect((await screen.findAllByText("Selected record")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Service X is started through a local dev command.").length).toBeGreaterThan(0);
  });

  it("selects memory spaces by dropdown root when sibling session spaces share a server slug", async () => {
    render(<MemoryPage embedded />);

    expect(await screen.findByText("Service X is started through a local dev command.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Memory space"), {
      target: { value: "/Users/test/.companion/memory/prod/Other" },
    });

    await waitFor(() =>
      expect(mockGetMemoryCatalog).toHaveBeenLastCalledWith({
        root: "/Users/test/.companion/memory/prod/Other",
        recentLimit: 20,
      }),
    );
    expect(await screen.findByText("Other memory detail.")).toBeInTheDocument();
    await waitFor(() =>
      expect(mockGetMemoryRecord).toHaveBeenLastCalledWith({
        root: "/Users/test/.companion/memory/prod/Other",
        path: "current/other-state.md",
      }),
    );
  });

  it("defaults to the last viewed session's explicit memory session space", async () => {
    mockListMemorySpaces.mockResolvedValueOnce(spacesResponseWithMsi());
    useStore.setState({
      currentSessionId: "acme-session",
      sessions: new Map([
        [
          "acme-session",
          makeSession({
            session_id: "acme-session",
            memorySessionSpaceSlug: "Acme",
            treeGroupId: "default",
          }),
        ],
      ]),
    });

    render(<MemoryPage embedded />);

    await waitFor(() =>
      expect(screen.getByLabelText("Memory space")).toHaveValue("/Users/test/.companion/memory/prod/Acme"),
    );
    await waitFor(() =>
      expect(mockGetMemoryCatalog).toHaveBeenLastCalledWith({
        root: "/Users/test/.companion/memory/prod/Acme",
        recentLimit: 20,
      }),
    );
  });

  it("derives the default memory space from tree-group metadata when the session has no explicit slug", async () => {
    mockListMemorySpaces.mockResolvedValueOnce(spacesResponseWithMsi());
    useStore.setState({
      currentSessionId: "grouped-session",
      sessions: new Map([["grouped-session", makeSession({ session_id: "grouped-session" })]]),
      treeGroups: [
        { id: "default", name: "Default" },
        { id: "acme", name: "Acme" },
      ],
      treeAssignments: new Map([["grouped-session", "acme"]]),
    });

    render(<MemoryPage embedded />);

    await waitFor(() =>
      expect(screen.getByLabelText("Memory space")).toHaveValue("/Users/test/.companion/memory/prod/Acme"),
    );
    await waitFor(() =>
      expect(mockGetMemoryCatalog).toHaveBeenLastCalledWith({
        root: "/Users/test/.companion/memory/prod/Acme",
        recentLimit: 20,
      }),
    );
  });

  it("keeps the existing fallback when the preferred session space is not listed", async () => {
    useStore.setState({
      currentSessionId: "missing-space-session",
      sessions: new Map([
        [
          "missing-space-session",
          makeSession({
            session_id: "missing-space-session",
            memorySessionSpaceSlug: "Acme",
          }),
        ],
      ]),
    });

    render(<MemoryPage embedded />);

    await waitFor(() =>
      expect(screen.getByLabelText("Memory space")).toHaveValue("/Users/test/.companion/memory/prod/Takode"),
    );
    await waitFor(() =>
      expect(mockGetMemoryCatalog).toHaveBeenLastCalledWith({
        root: "/Users/test/.companion/memory/prod/Takode",
        recentLimit: 20,
      }),
    );
  });

  it("preserves manual cross-space selection while remaining in Memory", async () => {
    mockListMemorySpaces.mockResolvedValueOnce(spacesResponseWithMsi());
    useStore.setState({
      currentSessionId: "takode-session",
      sessions: new Map([
        [
          "takode-session",
          makeSession({
            session_id: "takode-session",
            memorySessionSpaceSlug: "Takode",
          }),
        ],
      ]),
    });
    render(<MemoryPage embedded />);

    await waitFor(() =>
      expect(screen.getByLabelText("Memory space")).toHaveValue("/Users/test/.companion/memory/prod/Takode"),
    );
    fireEvent.change(screen.getByLabelText("Memory space"), {
      target: { value: "/Users/test/.companion/memory/prod/Other" },
    });
    await waitFor(() =>
      expect(mockGetMemoryCatalog).toHaveBeenLastCalledWith({
        root: "/Users/test/.companion/memory/prod/Other",
        recentLimit: 20,
      }),
    );

    act(() => {
      useStore.setState({
        currentSessionId: "acme-session",
        sessions: new Map([
          [
            "acme-session",
            makeSession({
              session_id: "acme-session",
              memorySessionSpaceSlug: "Acme",
            }),
          ],
        ]),
      });
    });

    await waitFor(() =>
      expect(screen.getByLabelText("Memory space")).toHaveValue("/Users/test/.companion/memory/prod/Other"),
    );
    expect(mockGetMemoryCatalog).toHaveBeenLastCalledWith({
      root: "/Users/test/.companion/memory/prod/Other",
      recentLimit: 20,
    });
  });

  it("starts folders collapsed, toggles them, and opens matching folders while filtering", async () => {
    render(<MemoryPage embedded />);

    // All folders start collapsed, even though the first record is selected in the detail pane.
    const knowledgeGroup = await screen.findByRole("region", { name: "knowledge memory records" });
    expect(await screen.findByText("Service X is started through a local dev command.")).toBeInTheDocument();
    expect(within(knowledgeGroup).queryByText("service-x.md")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /knowledge.*1/i }));
    expect(within(knowledgeGroup).getByText("service-x.md")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /knowledge.*1/i }));
    expect(within(knowledgeGroup).queryByText("service-x.md")).not.toBeInTheDocument();

    // A filter opens the folders holding matches without touching the selected detail.
    fireEvent.change(screen.getByLabelText("Filter memory"), { target: { value: "run-service" } });
    const proceduresGroup = screen.getByRole("region", { name: "procedures memory records" });
    expect(within(proceduresGroup).getByText("run-service.md")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "knowledge memory records" })).not.toBeInTheDocument();
    expect(screen.getByText("Service X is started through a local dev command.")).toBeInTheDocument();
    // Folders can still be collapsed while filtering.
    fireEvent.click(screen.getByRole("button", { name: /procedures.*1/i }));
    expect(within(proceduresGroup).queryByText("run-service.md")).not.toBeInTheDocument();

    // Clearing the filter restores the user's own (collapsed) state rather than leaving folders open.
    fireEvent.change(screen.getByLabelText("Filter memory"), { target: { value: "" } });
    expect(screen.getByRole("button", { name: /procedures.*1/i })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: /knowledge.*1/i })).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps a folder the user opened open after the page reloads", async () => {
    // Folders used to collapse again on every visit; the user's open folders are remembered.
    const first = render(<MemoryPage embedded />);
    await screen.findByRole("region", { name: "knowledge memory records" });
    fireEvent.click(screen.getByRole("button", { name: /knowledge.*1/i }));
    first.unmount();

    render(<MemoryPage embedded />);
    const knowledgeGroup = await screen.findByRole("region", { name: "knowledge memory records" });
    await waitFor(() => expect(within(knowledgeGroup).getByText("service-x.md")).toBeInTheDocument());
  });

  it("opens mobile drill-in detail and supports next/previous record navigation", async () => {
    render(<MemoryPage embedded />);

    const knowledgeGroup = await screen.findByRole("region", { name: "knowledge memory records" });
    fireEvent.click(screen.getByRole("button", { name: /knowledge.*1/i }));
    fireEvent.click(within(knowledgeGroup).getByRole("button", { name: /service-x\.md/ }));

    const mobileDetail = screen.getByTestId("memory-mobile-detail");
    expect(within(mobileDetail).getByText("Memory record")).toBeInTheDocument();
    // The record loads after the click; Next appears once it has (a busy CI runner still showed the
    // loading rows here).
    fireEvent.click(await within(mobileDetail).findByRole("button", { name: "Next" }));

    expect(await within(mobileDetail).findByText("bun run dev")).toBeInTheDocument();
    // Next landed in the collapsed procedures folder, which opens so the selected row stays visible.
    expect(screen.getByRole("button", { name: /procedures.*1/i })).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(within(mobileDetail).getByRole("button", { name: "Previous" }));
    expect(
      await within(mobileDetail).findByText("Service X is started through a local dev command."),
    ).toBeInTheDocument();

    fireEvent.click(within(mobileDetail).getByRole("button", { name: "Back to browser" }));
    expect(screen.queryByTestId("memory-mobile-detail")).not.toBeInTheDocument();
  });

  it("loads more recent memory timeline entries from the read-only catalog API", async () => {
    mockGetMemoryCatalog.mockResolvedValue(catalogWithTwentyCommits());
    render(<MemoryPage embedded />);

    await screen.findByRole("tab", { name: "Recent updates" });
    fireEvent.click(screen.getByRole("tab", { name: "Recent updates" }));
    await screen.findByText("Memory edit 0");
    expect(mockGetMemoryCatalog).toHaveBeenLastCalledWith({
      root: "/Users/test/.companion/memory/prod/Takode",
      recentLimit: 20,
    });
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));

    await waitFor(() =>
      expect(mockGetMemoryCatalog).toHaveBeenLastCalledWith({
        root: "/Users/test/.companion/memory/prod/Takode",
        recentLimit: 40,
      }),
    );
  });

  it("shows empty and error states with concrete backend messages", async () => {
    mockListMemorySpaces.mockResolvedValueOnce({
      ...spacesResponse(),
      spaces: [spacesResponse().spaces[0]!],
    });
    mockGetMemoryCatalog.mockResolvedValueOnce({
      ...catalogResponse(),
      entries: [],
      issues: [],
      issueCounts: { errors: 0, warnings: 0 },
      git: { dirty: false, status: "", statusEntries: [], recentCommits: [] },
    });
    render(<MemoryPage embedded />);

    expect(
      await screen.findByText("This memory repo has no Markdown records in authored directories."),
    ).toBeInTheDocument();

    mockGetMemoryCatalog.mockRejectedValueOnce(new Error("memory repo unavailable"));
    fireEvent.click(within(screen.getByRole("banner")).getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText("Failed to load catalog: memory repo unavailable")).toBeInTheDocument();
  });
});
