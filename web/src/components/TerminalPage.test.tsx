// @vitest-environment jsdom
import { act, render, screen, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom";

interface MockStoreState {
  currentSessionId: string | null;
  sessions: Map<string, { cwd?: string }>;
  sdkSessions: Array<{ sessionId: string; cwd?: string; hostId?: string }>;
}

let mockState: MockStoreState;

function createMockState(overrides: Partial<MockStoreState> = {}): MockStoreState {
  return { currentSessionId: null, sessions: new Map(), sdkSessions: [], ...overrides };
}

const getTerminal = vi.hoisted(() => vi.fn());
vi.mock("../api.js", () => ({ api: { getTerminal } }));

vi.mock("../store.js", () => {
  const useStoreFn = (selector: (state: MockStoreState) => unknown) => selector(mockState);
  useStoreFn.getState = () => mockState;
  return { useStore: useStoreFn };
});

vi.mock("./TerminalView.js", () => ({
  TerminalView: ({
    cwd,
    hostId,
    terminalKey,
    onBusyChange,
  }: {
    cwd: string;
    hostId?: string | null;
    terminalKey?: string;
    onBusyChange?: (busy: boolean) => void;
  }) => (
    <div data-testid="terminal-view" data-host-id={hostId ?? ""} data-key={terminalKey}>
      {cwd}
      <button onClick={() => onBusyChange?.(true)}>Command starts</button>
    </div>
  ),
}));

vi.mock("./FolderPicker.js", () => ({
  FolderPicker: ({
    initialPath,
    hostId,
    onSelect,
    onClose,
  }: {
    initialPath: string;
    hostId?: string;
    onSelect: (path: string) => void;
    onClose: () => void;
  }) => (
    <div data-testid="folder-picker" data-host-id={hostId ?? ""} data-initial-path={initialPath}>
      <button
        onClick={() => {
          onSelect("/tmp/terminal-project");
          onClose();
        }}
      >
        Pick folder
      </button>
      <button onClick={onClose}>Cancel picker</button>
    </div>
  ),
}));

let mockHosts: Array<{ id: string; name: string; online: boolean }> = [];
vi.mock("../remote-hosts.js", () => ({
  useRemoteHosts: () => ({ hosts: mockHosts, loaded: true, local: { id: "local", name: "server-box" } }),
}));

vi.mock("../utils/recent-dirs.js", () => ({
  hostRecentDirsKey: (hostId: string) => `host:${hostId}`,
  getRecentDirs: (key?: string) => (key === "host:host-2" ? ["/srv/recent-on-host-2"] : []),
}));

import { TerminalPage } from "./TerminalPage.js";
import { setTouchDeviceForTest } from "./test-match-media.js";

const SESSION = { currentSessionId: "s1", sessions: new Map([["s1", { cwd: "/tmp/session" }]]) };

/** Renders the page and waits for the server's word on a running terminal. */
async function renderPage() {
  const view = render(<TerminalPage />);
  await act(async () => {});
  return view;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockState = createMockState();
  mockHosts = [];
  getTerminal.mockResolvedValue({ active: false });
  setTouchDeviceForTest(true);
});

describe("TerminalPage on a phone", () => {
  it("asks for a folder when there is no session and no terminal", async () => {
    await renderPage();
    expect(screen.getByText(/Choose a folder to start a terminal/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Choose folder" }));
    fireEvent.click(screen.getByText("Pick folder"));
    expect(screen.getByTestId("terminal-view")).toHaveTextContent("/tmp/terminal-project");
  });

  // The page's only chrome is the location row: no repeated title or
  // description, and no machine picker when there is only one machine.
  it("starts in the session's folder under a compact row", async () => {
    mockState = createMockState(SESSION);
    await renderPage();
    expect(screen.getByTestId("terminal-view")).toHaveTextContent("/tmp/session");
    expect(screen.getByTestId("terminal-view")).toHaveAttribute("data-key", "s1");
    expect(screen.getByTestId("terminal-folder")).toHaveTextContent("/tmp/session");
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Machine" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("terminal-window-blocked")).not.toBeInTheDocument();
  });

  it("comes back to the session's running terminal, also when it is in another folder", async () => {
    // The user switched folders before leaving; starting in the session's folder would end that shell.
    mockState = createMockState(SESSION);
    getTerminal.mockResolvedValue({ active: true, terminalId: "t1", cwd: "/tmp/elsewhere", hostId: "host-1" });
    await renderPage();
    expect(getTerminal).toHaveBeenCalledWith("s1");
    expect(screen.getByTestId("terminal-view")).toHaveTextContent("/tmp/elsewhere");
    expect(screen.getByTestId("terminal-view")).toHaveAttribute("data-host-id", "host-1");
  });

  // A remote session's terminal runs on its host: the row names that host, the
  // folder picker browses it, and an offline host is called out.
  it("follows a remote session's host and browses folders there", async () => {
    mockHosts = [{ id: "host-1", name: "build-box", online: false }];
    mockState = createMockState({
      currentSessionId: "s1",
      sdkSessions: [{ sessionId: "s1", cwd: "/srv/project", hostId: "host-1" }],
    });
    await renderPage();

    expect(screen.getByRole("combobox", { name: "Machine" })).toHaveValue("host-1");
    expect(screen.getByTestId("terminal-view")).toHaveAttribute("data-host-id", "host-1");
    expect(screen.getByTestId("terminal-host-offline")).toHaveTextContent("build-box is offline");

    fireEvent.click(screen.getByRole("button", { name: "Change folder" }));
    const picker = screen.getByTestId("folder-picker");
    expect(picker).toHaveAttribute("data-host-id", "host-1");
    expect(picker).toHaveAttribute("data-initial-path", "/srv/project");
    fireEvent.click(screen.getByText("Pick folder"));
    expect(screen.getByTestId("terminal-view")).toHaveTextContent("/tmp/terminal-project");
    expect(screen.getByTestId("terminal-view")).toHaveAttribute("data-host-id", "host-1");
  });

  // Switching machine asks for a folder on that machine, starting from its most
  // recent folder; the terminal only moves once a folder is chosen.
  it("switches machine through that machine's folder picker", async () => {
    mockHosts = [
      { id: "host-1", name: "build-box", online: true },
      { id: "host-2", name: "gpu-box", online: true },
    ];
    mockState = createMockState(SESSION);
    await renderPage();

    const select = screen.getByRole("combobox", { name: "Machine" });
    expect(select).toHaveValue("");
    expect(screen.getByRole("option", { name: "server-box" })).toBeInTheDocument();

    fireEvent.change(select, { target: { value: "host-2" } });
    expect(screen.getByTestId("folder-picker")).toHaveAttribute("data-initial-path", "/srv/recent-on-host-2");
    expect(select).toHaveValue("host-2");
    expect(screen.getByTestId("terminal-view")).toHaveTextContent("/tmp/session");

    // Cancelling keeps the terminal where it was.
    fireEvent.click(screen.getByText("Cancel picker"));
    expect(select).toHaveValue("");

    fireEvent.change(select, { target: { value: "host-2" } });
    fireEvent.click(screen.getByText("Pick folder"));
    expect(screen.getByTestId("terminal-view")).toHaveAttribute("data-host-id", "host-2");
  });

  it("asks before another folder ends a running command", async () => {
    mockState = createMockState(SESSION);
    await renderPage();
    fireEvent.click(screen.getByText("Command starts"));
    const pick = () => {
      fireEvent.click(screen.getByRole("button", { name: "Change folder" }));
      fireEvent.click(screen.getByText("Pick folder"));
    };
    pick();
    expect(screen.getByTestId("terminal-view")).toHaveTextContent("/tmp/session");
    fireEvent.click(screen.getByText("Keep it running"));
    expect(screen.queryByTestId("terminal-switch-warning")).not.toBeInTheDocument();
    pick();
    fireEvent.click(screen.getByText("End it and switch"));
    expect(screen.getByTestId("terminal-view")).toHaveTextContent("/tmp/terminal-project");
  });
});

it("on a computer, shows the window's terminal when the window was blocked and moves it there", async () => {
  setTouchDeviceForTest(false);
  mockState = createMockState(SESSION);
  await renderPage();
  expect(screen.getByTestId("terminal-window-blocked")).toHaveTextContent("Your browser blocked");
  const key = screen.getByTestId("terminal-view").dataset.key!;
  expect(key).toMatch(/^window:.+:main$/);
  const open = vi.spyOn(window, "open").mockReturnValue({ closed: false, focus: vi.fn() } as unknown as Window);
  fireEvent.click(screen.getByTestId("terminal-move-to-window"));
  expect(open).toHaveBeenCalledWith(
    expect.stringContaining("#/terminal-window/main"),
    "takode-terminal-main",
    expect.anything(),
  );
});
