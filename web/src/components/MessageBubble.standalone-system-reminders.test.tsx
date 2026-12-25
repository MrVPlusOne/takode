// @vitest-environment jsdom
import type { ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ChatMessage } from "../types.js";
import { useStore } from "../store.js";
import { DISK_SPACE_MESSAGE_SOURCE } from "../../shared/disk-space.js";
import { STOPPED_BACKGROUND_TASKS_SOURCE } from "../../shared/injected-event-message.js";
import { stoppedBackgroundTasksNotice } from "../../shared/stopped-background-tasks.js";
import {
  antigravityStalledRequestNotice,
  CLAUDE_REQUEST_CUT_SOURCE,
  claudeRequestCutNotice,
} from "../../shared/claude-request-cut.js";
import { CLAUDE_SLOW_UPLOAD_NOTICE, CLAUDE_SLOW_UPLOAD_SOURCE } from "../../shared/claude-slow-upload.js";
import { CLAUDE_SAFEGUARD_SOURCE, claudeSafeguardNotice } from "../../shared/claude-safeguard-fallback.js";
import { formatSlackUpdatesNotice, SLACK_UPDATES_SOURCE } from "../../shared/slack-updates.js";
import { COMMAND_OVERRUN_MESSAGE_SOURCE, commandOverrunMessage } from "../../shared/command-overrun.js";
import { COMMAND_STOPPED_MESSAGE_SOURCE, commandStoppedMessage } from "../../shared/command-stopped.js";
import { BATCH_MESSAGE_SOURCE } from "../../shared/batches.js";
import { COUNCIL_MESSAGE_SOURCE, COUNCIL_MESSAGE_TAG } from "../../shared/council.js";
import { formatWaitingCheck, THREAD_WAIT_CHECK_SOURCE } from "../../shared/thread-wait-check.js";
import {
  formatMemoryCorrectionNotice,
  formatMemoryLockBrokenNotice,
  MEMORY_CORRECTION_MESSAGE_SOURCE,
  MEMORY_LOCK_MESSAGE_SOURCE,
} from "../../shared/memory-correction.js";
import { formatReplyLanguageReminder, REPLY_LANGUAGE_REMINDER_SOURCE } from "../../shared/reply-language-reminder.js";

const revertToMessageMock = vi.hoisted(() => vi.fn(async () => ({})));
const markNotificationDoneMock = vi.hoisted(() => vi.fn(async () => ({})));

vi.mock("../api.js", () => ({
  api: {
    revertToMessage: revertToMessageMock,
    markNotificationDone: markNotificationDoneMock,
  },
}));

vi.mock("react-markdown", () => ({
  default: ({
    children,
    components,
  }: {
    children: string;
    components?: { p?: (props: { children: string }) => ReactNode };
  }) => {
    if (components?.p) {
      return <div data-testid="markdown">{components.p({ children })}</div>;
    }
    return <div data-testid="markdown">{children}</div>;
  },
}));

vi.mock("remark-gfm", () => ({
  default: {},
}));

const checkPop = vi.hoisted(() => vi.fn());
vi.mock("./completion-celebration.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./completion-celebration.js")>()),
  playCheckPop: checkPop,
}));

import { _resetArrivalsForTest } from "./completion-celebration.js";
import { MessageBubble } from "./MessageBubble.js";

function makeMessage(overrides: Partial<ChatMessage>): ChatMessage {
  return {
    id: "standalone-system-reminder",
    role: "user",
    content: "",
    timestamp: Date.now(),
    ...overrides,
  };
}

describe("MessageBubble standalone system reminder messages", () => {
  beforeEach(() => {
    revertToMessageMock.mockClear();
    markNotificationDoneMock.mockClear();
  });

  it("renders resource-lease promotions as standalone event chips without source-badge session actions", () => {
    // The collapsed chip shows the lease key and how long the session queued;
    // purpose, the exact acquisition time and the rest move to the detail.
    const msg = makeMessage({
      content: [
        "[Resource lease acquired] You now hold `agent-browser`.",
        "",
        "Slot: 1 of 1",
        "Purpose: Execute browser validation",
        "Acquired: 2026-05-10T03:30:46.717Z",
        "Waited: 3m 12s",
        "Expires: 2026-05-10T04:00:46.717Z",
        "",
        "Heartbeat with `takode lease renew agent-browser`; release with `takode lease release agent-browser` when done.",
      ].join("\n"),
      agentSource: { sessionId: "resource-lease:agent-browser", sessionLabel: "Resource Lease" },
    });

    render(<MessageBubble message={msg} showTimestamp={false} />);

    const chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-kind")).toBe("resource-lease");
    expect(chip.textContent).toContain("Resource lease acquired");
    expect(chip.textContent).toContain("agent-browser");
    // The wait sits outside the truncating summary so a long lease key cannot hide it.
    expect(screen.getByTestId("injected-message-chip-meta").textContent).toBe("waited 3m 12s");
    expect(chip.textContent).toContain("lease");
    expect(chip.textContent).not.toContain("Execute browser validation");
    expect(chip.textContent).not.toContain("expires");
    expect(screen.queryByTestId("agent-source-badge")).toBeNull();
    expect(screen.queryByTitle("Message options")).toBeNull();
    expect(screen.queryByText(/Heartbeat with/)).toBeNull();

    fireEvent.click(chip);

    const facts = screen.getByTestId("system-reminder-detail-facts");
    const factText = (label: string) =>
      Array.from(facts.querySelectorAll("dt")).find((dt) => dt.textContent === label)?.nextElementSibling?.textContent;
    expect(factText("Acquired")).toBe(
      new Date("2026-05-10T03:30:46.717Z").toLocaleString([], {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        second: "2-digit",
      }),
    );
    expect(factText("Waited")).toBe("3m 12s");
    expect(factText("Slot")).toBe("1 of 1");
    expect(factText("Purpose")).toBe("Execute browser validation");
    expect(factText("Expires")).toBeTruthy();
    expect(screen.getByText(/Heartbeat with/)).toBeTruthy();
    // The labeled lines appear once, in the facts list, not again in the message text.
    expect(screen.queryByText(/Purpose:/)).toBeNull();
  });

  it("falls back to the message time for lease messages from servers that did not record the wait", () => {
    const timestamp = Date.parse("2026-05-10T03:30:46.000Z");
    const msg = makeMessage({
      timestamp,
      content: [
        "[Resource lease acquired] You now hold `agent-browser`.",
        "",
        "Purpose: Execute browser validation",
        "Expires: 2026-05-10T04:00:46.717Z",
      ].join("\n"),
      agentSource: { sessionId: "resource-lease:agent-browser", sessionLabel: "Resource Lease" },
    });

    render(<MessageBubble message={msg} showTimestamp={false} />);

    const chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.textContent).toContain("agent-browser");
    expect(chip.textContent).not.toContain("waited");
    expect(screen.queryByTestId("injected-message-chip-meta")).toBeNull();
    expect(chip.textContent).not.toContain("Execute browser validation");

    fireEvent.click(chip);

    const facts = screen.getByTestId("system-reminder-detail-facts");
    const labels = Array.from(facts.querySelectorAll("dt")).map((dt) => dt.textContent);
    expect(labels).toEqual(["Acquired", "Purpose", "Expires"]);
    expect(facts.textContent).toContain(new Date(timestamp).getFullYear().toString());
  });

  it("renders long-sleep guard injections as standalone guard chips", () => {
    const msg = makeMessage({
      content: "Do not use `sleep` longer than 1 minute. Use `takode timer` instead of long sleeps or polling waits.",
      agentSource: { sessionId: "system:long-sleep-guard", sessionLabel: "System" },
    });

    render(<MessageBubble message={msg} showTimestamp={false} />);

    const chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-kind")).toBe("long-sleep-guard");
    expect(chip.textContent).toContain("Long sleep guard");
    expect(chip.textContent).toContain("guard");
    expect(screen.queryByTestId("agent-source-badge")).toBeNull();
    expect(screen.queryByTitle("Message options")).toBeNull();
  });

  it("renders restart continuations as standalone recovery chips with raw text hidden until expanded", () => {
    const msg = makeMessage({
      content: "Continue.",
      agentSource: { sessionId: "system:restart-continuation:prep-1", sessionLabel: "System" },
    });

    render(<MessageBubble message={msg} showTimestamp={false} />);

    const chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-kind")).toBe("restart-continuation");
    expect(chip.textContent).toContain("Restart continuation");
    expect(chip.textContent).toContain("system");
    expect(screen.queryByText("Continue.")).toBeNull();

    fireEvent.click(chip);

    expect(screen.getByText("Continue.")).toBeTruthy();
  });

  it("keeps event-category search highlighting on collapsed standalone system chips", () => {
    const prevSearch = useStore.getState().sessionSearch;
    const msg = makeMessage({
      id: "resource-search-msg",
      content: "[Resource lease acquired] You now hold `agent-browser`.",
      agentSource: { sessionId: "resource-lease:agent-browser", sessionLabel: "Resource Lease" },
    });
    useStore.setState({
      sessionSearch: new Map(prevSearch).set("resource-search-session", {
        query: "Resource",
        mode: "strict",
        isOpen: true,
        category: "event",
        matches: [{ messageId: msg.id }],
        currentMatchIndex: 0,
      }),
    });

    try {
      const { container } = render(
        <MessageBubble message={msg} sessionId="resource-search-session" showTimestamp={false} />,
      );

      const marks = Array.from(container.querySelectorAll("mark")).map((node) => node.textContent);
      expect(marks).toContain("Resource");
    } finally {
      useStore.setState({ sessionSearch: prevSearch });
    }
  });

  it("renders a finished takode exec command as a chip with its outcome", () => {
    // The agent gets the whole message, including the command's last output
    // lines and run time; the chip keeps the command id, machine and outcome.
    const msg = makeMessage({
      content: [
        "[Command finished] x-12 on cobalt-agent-host: exit 2 after 3m 5s.",
        "",
        "```text",
        "$ make images",
        "error: missing base image",
        "```",
        "",
        "All of its output: `takode exec logs x-12`.",
      ].join("\n"),
      agentSource: { sessionId: "host-exec", sessionLabel: "Remote Command" },
    });

    render(<MessageBubble message={msg} showTimestamp={false} />);

    const chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-kind")).toBe("command-finished");
    expect(chip.getAttribute("data-chip-tone")).toBe("attention");
    expect(chip.textContent).toContain("Command");
    expect(chip.textContent).toContain("x-12 on cobalt-agent-host");
    expect(chip.textContent).toContain("exit 2");
    expect(chip.textContent).not.toContain("missing base image");

    fireEvent.click(chip);
    expect(screen.getByText(/missing base image/)).toBeTruthy();
  });

  it("renders a command past its notify-after limit as a chip naming the command", () => {
    // Built by the server's own builder, so the chip keeps parsing what agents
    // receive: a takode exec command is named by its id and machine, one run
    // here by its command line; both show how long it has taken.
    const exec = makeMessage({
      content: commandOverrunMessage({
        command: "python eval.py",
        ranMs: 20 * 60_000,
        notifyAfterMs: 10 * 60_000,
        job: { id: "x-12", host: "laptop" },
      }),
      agentSource: COMMAND_OVERRUN_MESSAGE_SOURCE,
    });
    const { unmount } = render(<MessageBubble message={exec} showTimestamp={false} />);
    let chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-kind")).toBe("command-overrun");
    expect(chip.getAttribute("data-chip-tone")).toBe("attention");
    expect(chip.textContent).toContain("x-12 on laptop");
    expect(chip.textContent).toContain("20m");
    expect(chip.textContent).not.toContain("takode exec kill");
    fireEvent.click(chip);
    expect(screen.getByText(/takode exec kill x-12/)).toBeTruthy();
    unmount();

    const here = makeMessage({
      content: commandOverrunMessage({ command: "make bench", ranMs: 600_000, notifyAfterMs: 600_000 }),
      agentSource: COMMAND_OVERRUN_MESSAGE_SOURCE,
    });
    render(<MessageBubble message={here} showTimestamp={false} />);
    chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.textContent).toContain("make bench");
    expect(chip.textContent).not.toContain("Your command");
  });

  it("renders a batch's message to its owner as a chip, calling for a look only when an item did not finish well", () => {
    // Finished reports are routine news for the owner; a Blocked or failed item, or an item that
    // waits or stalled, needs its look. The reports and commands stay in the detail.
    const finished = makeMessage({
      content:
        "[Batch] figures: 2 items finished. 28 items: 2 done, 8 running, 18 queued, 0 failed.\n\n## a: done (#101, 14m)\nDone: drew a\n\n## b: done (#102, 12m)\nDone: drew b\n",
      agentSource: { ...BATCH_MESSAGE_SOURCE, sessionLabel: "Batch figures" },
    });
    const { unmount } = render(<MessageBubble message={finished} showTimestamp={false} />);
    let chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-kind")).toBe("batch");
    expect(chip.getAttribute("data-chip-tone")).toBe("info");
    expect(chip.textContent).toContain("figures: 2 items finished");
    expect(chip.textContent).not.toContain("Done: drew a");
    unmount();

    const blocked = makeMessage({
      content:
        "[Batch] figures: 1 item finished. 28 items: 1 blocked, 0 failed.\n\n## c: blocked (#103, 3m)\nBlocked: no data\n",
      agentSource: BATCH_MESSAGE_SOURCE,
    });
    render(<MessageBubble message={blocked} showTimestamp={false} />);
    chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-tone")).toBe("attention");
  });

  it("renders an AI council's result as a chip naming the council, and asks for a look when there is no answer", () => {
    // The merged answer itself stays in the detail; it is for the agent to check, not yet for the user.
    const merged = makeMessage({
      content: `${COUNCIL_MESSAGE_TAG} Where next: the merged answer is ready. It is for you to check.\n\n## Merged answer\n\nShip it.`,
      agentSource: COUNCIL_MESSAGE_SOURCE,
    });
    const { unmount } = render(<MessageBubble message={merged} showTimestamp={false} />);
    let chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-kind")).toBe("council");
    expect(chip.textContent).toContain("Where next: the merged answer is ready");
    expect(chip.textContent).not.toContain("Ship it");
    unmount();

    const failed = makeMessage({
      content: `${COUNCIL_MESSAGE_TAG} Where next: no merged answer. Only Claude answered.`,
      agentSource: COUNCIL_MESSAGE_SOURCE,
    });
    render(<MessageBubble message={failed} showTimestamp={false} />);
    chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-tone")).toBe("attention");
  });

  it("renders commands Takode stopped as a chip naming the command or the count", () => {
    // Takode stopped commands whose waiting process ended (a restart). The chip
    // names the one command and its machine, or how many; the explanation and
    // the cancelled timers stay in the detail.
    const one = makeMessage({
      content: commandStoppedMessage({
        commands: [{ id: "x-12", host: "laptop", command: "make build", ranMs: 600_000 }],
        cancelledTimers: [{ id: "t3", title: "build done" }],
        keptTimers: [],
      }),
      agentSource: COMMAND_STOPPED_MESSAGE_SOURCE,
    });
    const { unmount } = render(<MessageBubble message={one} showTimestamp={false} />);
    let chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-kind")).toBe("command-stopped");
    expect(chip.getAttribute("data-chip-tone")).toBe("attention");
    expect(chip.textContent).toContain("x-12 on laptop");
    expect(chip.textContent).not.toContain("t3");
    fireEvent.click(chip);
    expect(screen.getByText(/t3 "build done"/)).toBeTruthy();
    unmount();

    const two = makeMessage({
      content: commandStoppedMessage({
        commands: [
          { id: "x-1", host: "a", command: "one", ranMs: 1 },
          { id: "x-2", host: "a", command: "two", ranMs: 1 },
        ],
        cancelledTimers: [],
        keptTimers: [],
      }),
      agentSource: COMMAND_STOPPED_MESSAGE_SOURCE,
    });
    render(<MessageBubble message={two} showTimestamp={false} />);
    chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.textContent).toContain("2 of your commands");
  });

  it("renders a memory guard kill as a chip naming what was killed", () => {
    // The node killed a session's runaway build to keep the machine (and the
    // Takode server on it) alive. The chip keeps what went and how much memory
    // it held; the explanation and advice stay in the detail.
    const msg = makeMessage({
      content: [
        "[Memory guard] Killed 94 processes of this session on `devbox`, holding 47.3 GB: `lean ×93`, `lake`.",
        "",
        "The machine was nearly out of memory (54.2 of 56.0 GB in use), and these were the largest user among its sessions.",
      ].join("\n"),
      agentSource: { sessionId: "memory-guard", sessionLabel: "Memory guard" },
    });

    render(<MessageBubble message={msg} showTimestamp={false} />);

    const chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-kind")).toBe("memory-guard");
    expect(chip.getAttribute("data-chip-tone")).toBe("attention");
    expect(chip.textContent).toContain("lean ×93, lake");
    expect(chip.textContent).toContain("47.3 GB");
    expect(chip.textContent).not.toContain("[Memory guard]");
    expect(chip.textContent).not.toContain("nearly out of memory");

    fireEvent.click(chip);
    expect(screen.getByText(/nearly out of memory/)).toBeTruthy();
  });

  it("renders a memory correction as a chip naming the corrected notes", () => {
    // Another session corrected notes this session read. The chip names the notes so the
    // reader knows what to re-read; what was corrected and the command stay in the detail.
    const msg = makeMessage({
      content: formatMemoryCorrectionNotice({
        notes: ["port-worktrees/batched-landing-queue.md", "testing/old-gate.md"],
        removed: ["testing/old-gate.md"],
        subject: "Landing runs use the full-suite pool",
        by: "#3901, q-3602",
      }),
      agentSource: MEMORY_CORRECTION_MESSAGE_SOURCE,
    });

    render(<MessageBubble message={msg} showTimestamp={false} />);

    const chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-kind")).toBe("memory-correction");
    expect(chip.getAttribute("data-chip-tone")).toBe("attention");
    expect(chip.textContent).toContain("batched-landing-queue.md, old-gate.md");
    expect(chip.textContent).not.toContain("[Memory correction]");
    expect(chip.textContent).not.toContain("full-suite pool");

    fireEvent.click(chip);
    expect(screen.getByText(/full-suite pool/)).toBeTruthy();
  });

  it("renders a broken memory lock as a chip naming who broke it", () => {
    // Another session ran `memory lock release --force`: the chip says who, and the detail tells
    // this session to acquire the lock again before it writes.
    const msg = makeMessage({
      content: formatMemoryLockBrokenNotice("#4233"),
      agentSource: MEMORY_LOCK_MESSAGE_SOURCE,
    });

    render(<MessageBubble message={msg} showTimestamp={false} />);

    const chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-kind")).toBe("memory-lock");
    expect(chip.textContent).toContain("Memory lock broken");
    expect(chip.textContent).toContain("by #4233");

    fireEvent.click(chip);
    expect(screen.getByText(/memory lock acquire/)).toBeTruthy();
  });

  it("renders a stopped-background-tasks notice as a chip counting what to resume", () => {
    // A worker's process ended with sub-agents and a command running. The chip
    // says how many sub-agents to resume and commands stopped; the agent IDs
    // it needs for SendMessage stay in the detail.
    const msg = makeMessage({
      content: stoppedBackgroundTasksNotice([
        { id: "a783ea05743767263", description: "Formalize C batch c-18", kind: "agent" },
        { id: "acf42518b6dc4af95", description: "VST probe group A", kind: "agent" },
        { id: "b2c51d9e", description: "Run the Lean checks", kind: "shell" },
      ]),
      agentSource: STOPPED_BACKGROUND_TASKS_SOURCE,
    });

    render(<MessageBubble message={msg} showTimestamp={false} />);

    const chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-kind")).toBe("stopped-background-tasks");
    expect(chip.getAttribute("data-chip-tone")).toBe("attention");
    expect(chip.textContent).toContain("2 sub-agents, 1 command");
    expect(chip.textContent).not.toContain("a783ea05743767263");

    fireEvent.click(chip);
    expect(screen.getByText(/Formalize C batch c-18/)).toBeTruthy();
  });

  it("says how many finished results a stopped session missed", () => {
    const missed = stoppedBackgroundTasksNotice([], [{ summary: 'Background command "make" completed' }]);
    const msg = makeMessage({ content: missed, agentSource: STOPPED_BACKGROUND_TASKS_SOURCE });

    render(<MessageBubble message={msg} showTimestamp={false} />);

    const chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.textContent).toContain("1 result to read");
    expect(chip.textContent).not.toContain("command");
  });

  it("renders a disk warning as a chip with the room left on the machine", () => {
    // The leader needs the folders and what to do; the chip only says which machine and how full.
    const msg = makeMessage({
      content: "[Disk space] `devbox`: 190 of 984 GB left (81% full). It is full in about 12 h.\n\nMake room.",
      agentSource: DISK_SPACE_MESSAGE_SOURCE,
    });

    render(<MessageBubble message={msg} showTimestamp={false} />);

    const chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-kind")).toBe("disk-space");
    expect(chip.textContent).toContain("devbox: 190 of 984 GB left");
    expect(chip.textContent).toContain("81% full");
    expect(chip.textContent).not.toContain("12 h");
  });

  it("renders a request-cut notice as a chip naming the lowered effort", () => {
    // Copilot cut a 10-minute request and Takode continued the turn at a lower
    // effort; the chip says so in one line, the full notice stays in the detail.
    const msg = makeMessage({
      content: claudeRequestCutNotice("high", "medium"),
      agentSource: CLAUDE_REQUEST_CUT_SOURCE,
    });

    render(<MessageBubble message={msg} showTimestamp={false} />);

    const chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-kind")).toBe("request-cut");
    expect(chip.textContent).toContain("Request cut off");
    expect(chip.textContent).toContain("effort high → medium for this turn");
    fireEvent.click(chip);
    expect(screen.getByText(/provider cut it off/)).toBeTruthy();
  });

  it("renders the notice of a mid-turn compaction as a chip saying why it happened", () => {
    // The images made requests too slow to upload, so Takode compacted between two steps of the turn.
    const msg = makeMessage({ content: CLAUDE_SLOW_UPLOAD_NOTICE, agentSource: CLAUDE_SLOW_UPLOAD_SOURCE });

    render(<MessageBubble message={msg} showTimestamp={false} />);

    const chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-kind")).toBe("slow-upload");
    expect(chip.textContent).toContain("too slow to upload");
    fireEvent.click(chip);
    expect(screen.getByText(/Continue the work/)).toBeTruthy();
  });

  it("renders a safeguard switch as one calm chip naming the model that goes on and the return", () => {
    // It replaced two red errors per turn; the full notice, which the model reads, stays in the detail.
    const change = { from: "Opus 5.6", to: "Opus 5.5", chosen: "Opus 5.6", turns: 3, category: "frontier_llm" };
    const msg = makeMessage({
      content: claudeSafeguardNotice(change, { continued: false }),
      agentSource: CLAUDE_SAFEGUARD_SOURCE,
    });

    render(<MessageBubble message={msg} showTimestamp={false} />);

    const chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-tone")).toBe("info");
    expect(chip.textContent).toContain("Continuing on Opus 5.5");
    expect(chip.textContent).toContain("Opus 5.6's safeguards stopped it, back to Opus 5.6 in 3 turns");
    fireEvent.click(chip);
    expect(screen.getByText(/frontier AI development/)).toBeTruthy();
  });

  it("renders an Antigravity stall notice at the lowest effort without claiming a lowered effort", () => {
    // Copilot left an Antigravity request silent and Takode continued the turn; at the lowest
    // effort nothing was lowered, so the chip only says the turn continues.
    const msg = makeMessage({
      content: antigravityStalledRequestNotice("low", null),
      agentSource: CLAUDE_REQUEST_CUT_SOURCE,
    });

    render(<MessageBubble message={msg} showTimestamp={false} />);

    const chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.textContent).toContain("Request cut off");
    expect(chip.textContent).toContain("continuing the turn");
    expect(chip.textContent).not.toContain("lower effort");
  });

  it("renders a Waiting check as a chip naming the threads to settle", () => {
    // Takode asks a leader to settle threads still marked Waiting; the chip lists them and the
    // detail keeps each thread's reason and the instructions the leader acts on.
    const msg = makeMessage({
      content: formatWaitingCheck([
        { thread: "q-12", since: Date.now(), summary: "landing", why: "q-12 is done", pendingRequestIds: ["u4"] },
        {
          thread: "t-34",
          since: Date.now(),
          summary: "investigating",
          why: "nothing tied to it",
          pendingRequestIds: [],
        },
      ]),
      agentSource: THREAD_WAIT_CHECK_SOURCE,
    });

    render(<MessageBubble message={msg} showTimestamp={false} />);

    const chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-kind")).toBe("waiting-check");
    expect(chip.textContent).toContain("Waiting check");
    expect(chip.textContent).toContain("q-12, t-34");
    expect(chip.textContent).not.toContain("[Waiting check]");
    fireEvent.click(chip);
    expect(screen.getByText(/Unanswered requests there: u4/)).toBeTruthy();
  });

  it("renders landing-queue messages as collapsed chips with the outcome as a badge", () => {
    // The leader-facing completion message from the screenshot that motivated
    // this: the chip shows only its first sentence; SHAs and the commit-links
    // command stay in the expanded detail, and the agent still gets the full text.
    const msg = makeMessage({
      content: [
        "[Landing queue] q-12 landed on jiayi and Takode completed it with final Memory's results.",
        "Target SHAs in order: e26ee0c65e679d8342964f9dd4484f4c73d99217",
        "Delivery a1b285f5b2ffc1ee6b63adbb3d5bb1c3: `quest commit-links q-12 --delivery a1b285f5b2ffc1ee6b63adbb3d5bb1c3`",
      ].join("\n"),
      agentSource: { sessionId: "landing-queue", sessionLabel: "Landing Queue" },
    });

    render(<MessageBubble message={msg} showTimestamp={false} />);

    const chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-kind")).toBe("landing-queue");
    expect(chip.getAttribute("data-chip-tone")).toBe("success");
    expect(chip.textContent).toContain("Landing queue");
    expect(chip.textContent).toContain("q-12 landed on jiayi and Takode completed it with final Memory's results");
    expect(chip.textContent).toContain("landed");
    expect(chip.textContent).not.toContain("e26ee0c6");
    expect(chip.textContent).not.toContain("[Landing queue]");
    expect(screen.queryByTestId("agent-source-badge")).toBeNull();
    expect(screen.queryByTestId("user-message-bubble")).toBeNull();

    fireEvent.click(chip);
    expect(screen.getByText(/Target SHAs in order: e26ee0c65e679d8342964f9dd4484f4c73d99217/)).toBeTruthy();
  });

  it("pops a check on the landed badge only for a change that just landed", () => {
    _resetArrivalsForTest();
    checkPop.mockClear();
    const landing = (id: string, timestamp: number, first = "[Landing queue] q-12 landed on jiayi.") =>
      makeMessage({
        id,
        timestamp,
        content: first,
        agentSource: { sessionId: "landing-queue", sessionLabel: "Landing Queue" },
      });

    // A landing that arrives while the user watches.
    const { unmount } = render(<MessageBubble message={landing("landed-now", Date.now())} showTimestamp={false} />);
    expect(checkPop).toHaveBeenCalledTimes(1);
    // The feed remounting the row does not replay it.
    unmount();
    render(<MessageBubble message={landing("landed-now", Date.now())} showTimestamp={false} />);
    expect(checkPop).toHaveBeenCalledTimes(1);

    // History and other outcomes stay quiet.
    render(<MessageBubble message={landing("landed-yesterday", Date.now() - 86_400_000)} showTimestamp={false} />);
    render(
      <MessageBubble
        message={landing("bounced-now", Date.now(), "[Landing queue] Your change for q-7 bounced.")}
        showTimestamp={false}
      />,
    );
    expect(checkPop).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      // Worker landed message: the SHAs follow the first sentence on the same line.
      first: "[Landing queue] Your change for q-7 landed on release/1.2. Target SHAs in order: abc,def",
      summary: "Your change for q-7 landed on release/1.2",
      badge: "landed",
      tone: "success",
    },
    {
      // Run and log details in parentheses stay in the expanded text.
      first:
        "[Landing queue] Your change for q-7 bounced from main (run lr-1 on devbox, log /tmp/a.log) and did not land.",
      summary: "Your change for q-7 bounced from main and did not land",
      badge: "bounced",
      tone: "attention",
    },
    {
      first: "[Landing queue] q-7's change bounced and did not land. Reason: tests failed",
      summary: "q-7's change bounced and did not land",
      badge: "bounced",
      tone: "attention",
    },
    {
      first: "[Landing queue] q-7's change was withdrawn and did not land. Reason: none recorded",
      summary: "q-7's change was withdrawn and did not land",
      badge: "withdrawn",
      tone: "attention",
    },
    {
      // A landed change whose recording failed is a problem, not good news.
      first:
        "[Landing queue] q-7's change landed on main (target SHAs abc) but could not be completed: boom. Takode retries every few minutes.",
      summary: "q-7's change landed on main but could not be completed: boom",
      badge: "problem",
      tone: "attention",
    },
  ])("summarizes the landing-queue message $badge", ({ first, summary, badge, tone }) => {
    render(
      <MessageBubble
        message={makeMessage({
          content: `${first}\n\nMore detail.`,
          agentSource: { sessionId: "landing-queue" },
        })}
        showTimestamp={false}
      />,
    );
    const chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-tone")).toBe(tone);
    expect(chip.textContent).toBe(`Landing queue · ${summary}${badge}`);
  });

  it("renders session recovery notices as chips naming what Takode rebuilt", () => {
    const msg = makeMessage({
      content: [
        "Takode had to rebuild part of this session before this launch. What was kept and what was lost:",
        "- Worktree: /old no longer existed, so Takode created /new on your branch b. Kept: the commits on b.",
        "- Conversation: your previous conversation is no longer saved on this session's machine.",
        "Recover your context before acting.",
      ].join("\n\n"),
      agentSource: { sessionId: "system:session-recovery", sessionLabel: "System" },
    });

    render(<MessageBubble message={msg} showTimestamp={false} />);

    const chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-kind")).toBe("session-recovery");
    expect(chip.textContent).toContain("Session rebuilt · new worktree, conversation lost");
    expect(screen.queryByTestId("agent-source-badge")).toBeNull();
    expect(screen.queryByText(/Recover your context/)).toBeNull();

    fireEvent.click(chip);
    expect(screen.getByText(/Recover your context/)).toBeTruthy();
  });

  it("renders skill change notices as chips naming the changed skills", () => {
    // The collapsed line names the skills; the instruction to reload stays in the detail.
    const msg = makeMessage({
      content: [
        "[Skills changed] These skills changed after you loaded them: `quest`, `takode-orchestration`.",
        "Your copies of them are out of date. Load again only the ones you need.",
      ].join("\n"),
      agentSource: {
        sessionId: "system:skill-change-notice",
        sessionLabel: "Skills Changed",
      },
    });

    render(<MessageBubble message={msg} showTimestamp={false} />);

    const chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-kind")).toBe("skills-changed");
    expect(chip.textContent).toBe("Skills changed · quest, takode-orchestrationskills");
    expect(screen.queryByText(/Load again only/)).toBeNull();

    fireEvent.click(chip);
    expect(screen.getByText(/Load again only/)).toBeTruthy();
  });

  it("renders an Antigravity instruction change note as a chip sizing the change", () => {
    // The collapsed line says how much changed; the diff the agent follows stays in the detail.
    const msg = makeMessage({
      content: [
        "[Instructions changed] Takode's instructions for you changed since this conversation began. Follow them as changed here; the rest is as you have it:",
        "```diff",
        "@@ -3,3 +3,3 @@",
        " ## Timers",
        "-Use takode timer.",
        "+Use takode timer; never schedule.",
        "```",
      ].join("\n"),
      agentSource: { sessionId: "system:instruction-change-notice", sessionLabel: "Instructions Changed" },
    });

    render(<MessageBubble message={msg} showTimestamp={false} />);

    const chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-kind")).toBe("instructions-changed");
    expect(chip.textContent).toBe("Instructions changed · 1 line added, 1 removedinstructions");
  });

  it("renders a reply language reminder as a chip naming both languages", () => {
    // Takode reminds a session that wrote English to a user who writes Chinese. The chip
    // names the two languages; the quoted drift and the instruction stay in the detail.
    const msg = makeMessage({
      content: formatReplyLanguageReminder("Chinese", "English", "I've asked the worker to look into this."),
      agentSource: REPLY_LANGUAGE_REMINDER_SOURCE,
    });

    render(<MessageBubble message={msg} showTimestamp={false} />);

    const chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-kind")).toBe("reply-language");
    expect(chip.textContent).toContain("Language · English → Chinese");
    expect(chip.textContent).not.toContain("[Reply language reminder]");

    fireEvent.click(chip);
    expect(screen.getByText(/asked the worker to look into this/)).toBeTruthy();
  });

  it("renders a Slack updates notice as a chip naming who wrote", () => {
    // New Slack messages attached to a session's next input. The chip names the
    // authors and how many messages arrived; the messages and the conversation
    // ID the agent needs to re-read stay in the detail.
    const msg = makeMessage({
      content: formatSlackUpdatesNotice(
        [
          {
            channelId: "C1PICNIC2",
            threadTs: "1700000000.001001",
            label: "picnic plan",
            messages: [
              { ts: "1700000900.123457", author: "Omar Haddad", time: "10:10 PST", text: "Let's do both." },
              { ts: "1700000700.008008", author: "Omar Haddad", time: "10:12 PST", text: "Starting now." },
            ],
            omitted: 1,
            introduce: false,
          },
        ],
        { explain: false },
      ),
      agentSource: SLACK_UPDATES_SOURCE,
    });

    render(<MessageBubble message={msg} showTimestamp={false} />);

    const chip = screen.getByTestId("standalone-system-reminder-chip");
    expect(chip.getAttribute("data-chip-kind")).toBe("slack-updates");
    expect(chip.textContent).toContain("Slack updates · Omar Haddad");
    expect(chip.textContent).not.toContain("Omar Haddad, Omar Haddad");
    expect(chip.textContent).toContain("3 new");
    expect(chip.textContent).not.toContain("C1PICNIC2");

    fireEvent.click(chip);
    expect(screen.getByText(/Let's do both/)).toBeTruthy();
  });

  it("names thread repliers in a Slack updates chip, and authors of notices written before replies were grouped", () => {
    // Replies show as "↳ **Name** 21:12" under their thread; notices already in
    // history put the time in parentheses, "**Name** (10:10 PST)".
    const grouped = formatSlackUpdatesNotice(
      [
        {
          channelId: "C7",
          label: "Group DM",
          messages: [
            { ts: "10.000001", author: "Ada Park", time: "2026-03-07 21:10:00 PST", text: "why?" },
            {
              ts: "20.000001",
              author: "Ben Ortiz",
              time: "2026-03-07 21:12:00 PST",
              text: "no idea",
              threadTs: "10.000001",
            },
          ],
          omitted: 0,
          introduce: false,
        },
      ],
      { explain: false },
    );
    const earlier =
      "[Slack updates] 1 new message in Slack conversations you read.\n\n`C1/1.000001`\n\n**Cleo Ito** (10:10 PST)\n> hi";
    render(
      <>
        <MessageBubble
          message={makeMessage({ id: "grouped", content: grouped, agentSource: SLACK_UPDATES_SOURCE })}
          showTimestamp={false}
        />
        <MessageBubble
          message={makeMessage({ id: "earlier", content: earlier, agentSource: SLACK_UPDATES_SOURCE })}
          showTimestamp={false}
        />
      </>,
    );
    const chips = screen.getAllByTestId("standalone-system-reminder-chip");
    expect(chips[0]!.textContent).toContain("Slack updates · Ada Park, Ben Ortiz");
    expect(chips[1]!.textContent).toContain("Slack updates · Cleo Ito");
  });
});
