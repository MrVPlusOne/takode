// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useStore } from "../store.js";
import type { SessionNotification } from "../types.js";

const mockGetSessionNotifications = vi.fn();

vi.mock("../api.js", () => ({
  api: {
    getSessionNotifications: (...args: unknown[]) => mockGetSessionNotifications(...args),
  },
}));

import { MarkdownContent } from "./MarkdownContent.js";
import { notificationLinkStatusLabel, resetLinkedNotificationsForTest } from "../utils/question-link-state.js";

function notification(overrides: Partial<SessionNotification> = {}): SessionNotification {
  return {
    id: "n-3",
    category: "needs-input",
    summary: "Approve the deploy?",
    timestamp: 1,
    messageId: "msg-anchor",
    threadKey: "q-9",
    questId: "q-9",
    done: false,
    ...overrides,
  };
}

function seedSession(notifications?: SessionNotification[]) {
  useStore.setState((state) => ({
    ...state,
    sdkSessions: [
      {
        sessionId: "session-12",
        state: "connected",
        cwd: "/repo",
        createdAt: 1,
        sessionNum: 12,
        name: "Deploy Worker",
      },
    ],
    sessionNotifications: notifications ? new Map([["session-12", notifications]]) : new Map(),
  }));
}

describe("needs-input notification links", () => {
  beforeEach(() => {
    useStore.getState().reset();
    mockGetSessionNotifications.mockReset();
    mockGetSessionNotifications.mockResolvedValue([]);
    resetLinkedNotificationsForTest();
    window.location.hash = "";
  });

  it("previews a loaded notification and jumps to its card in the owner thread", async () => {
    // The label stays human-readable; the session-scoped ID only lives in the href.
    seedSession([notification()]);
    render(<MarkdownContent text="See [the deploy question](session:12:notification:3)." />);

    const link = screen.getByRole("link", { name: /^the deploy question/ });
    expect(link.textContent).not.toContain("3");
    fireEvent.mouseEnter(link);
    const card = await screen.findByTestId("notification-link-hover-card");
    expect(card.textContent).toContain("Needs input · #12 Deploy Worker");
    expect(card.textContent).toContain("Approve the deploy?");
    expect(card.textContent).toContain("Your turn");
    expect(mockGetSessionNotifications).not.toHaveBeenCalled();

    fireEvent.click(link);
    await waitFor(() => expect(window.location.hash).toContain("/msg/msg-anchor"));
    expect(window.location.hash).toContain("q-9");
  });

  it("fetches notifications for sessions that are not loaded in this browser", async () => {
    // A leader can link a worker's prompt; that worker's notifications are not in the store.
    seedSession();
    mockGetSessionNotifications.mockResolvedValue([
      notification({
        muted: true,
        snoozedUntil: Date.now() + 3_600_000,
        questions: [{ prompt: "Which region?" }],
      }),
    ]);
    render(<MarkdownContent text="[region question](session:12:notification:n-3)" />);

    fireEvent.mouseEnter(screen.getByRole("link", { name: /^region question/ }));
    expect(await screen.findByText("Which region?")).toBeTruthy();
    expect(screen.getByTestId("notification-link-hover-card").textContent).toContain("Later, until");
    expect(mockGetSessionNotifications).toHaveBeenCalledWith("session-12", { ids: ["n-3"] });
  });

  it("falls back to opening the session when the notification no longer exists", async () => {
    seedSession();
    mockGetSessionNotifications.mockResolvedValue([]);
    render(<MarkdownContent text="[old question](session:12:notification:5)" />);

    const link = screen.getByRole("link", { name: /^old question/ });
    fireEvent.mouseEnter(link);
    expect(await screen.findByText("Notification unavailable.")).toBeTruthy();
    fireEvent.click(link);
    await waitFor(() => expect(window.location.hash).toBe("#/session/session-12"));
  });

  it("renders a muted, inert link when the session is unknown", () => {
    seedSession();
    render(<MarkdownContent text="[lost question](session:99:notification:1)" />);

    // No placeholder href: copied into another app, `href="#"` became a link to the Takode server's root.
    const link = screen.getByText("lost question").closest("a")!;
    expect(link.hasAttribute("href")).toBe(false);
    expect(link.getAttribute("title")).toBe("Session #99 not found");
    expect(link.className).toContain("text-cc-muted");
  });

  it("shows beside each question whether it still waits on the user, without a hover", async () => {
    // The user went through a morning list of five links one by one to see which were still open (Dec 22).
    seedSession([
      notification({ id: "n-1" }),
      notification({
        id: "n-2",
        done: true,
        resolutionNotice: { status: "delivered", source: "response", resolvedAt: 1 },
      }),
      notification({ id: "n-3", later: true }),
    ]);
    mockGetSessionNotifications.mockResolvedValue([notification({ id: "n-4", done: true })]);
    render(
      <MarkdownContent
        text={[1, 2, 3, 4, 5].map((n) => `- [question ${n}](session:12:notification:${n})`).join("\n")}
      />,
    );
    const states = () => screen.getAllByTestId("notification-link-state").map((state) => state.textContent);
    expect(states()).toEqual(["Your turn", "Answered", "Later", "", ""]);
    // Closed long ago, so not in what the browser holds: asked for once, together, and only those two.
    await waitFor(() => expect(states()).toEqual(["Your turn", "Answered", "Later", "Answered", "Not found"]));
    expect(mockGetSessionNotifications.mock.calls).toEqual([["session-12", { ids: ["n-4", "n-5"] }]]);
    const markers = screen.getAllByTestId("notification-link-marker").map((marker) => marker.dataset.status);
    expect(markers).toEqual(["waiting", "answered", "later", "answered", "missing"]);
  });

  it("changes when the question is answered, also in a session this browser does not hold", async () => {
    seedSession();
    mockGetSessionNotifications.mockResolvedValue([notification()]);
    render(<MarkdownContent text="[the deploy question](session:12:notification:3)" />);
    await waitFor(() => expect(screen.getByTestId("notification-link-state").textContent).toBe("Your turn"));
    mockGetSessionNotifications.mockResolvedValue([notification({ done: true })]);
    act(() =>
      useStore.setState((state) => ({
        sdkSessions: state.sdkSessions.map((session) => ({ ...session, notificationStatusVersion: 2 })),
      })),
    );
    await waitFor(() => expect(screen.getByTestId("notification-link-state").textContent).toBe("Answered"));
  });

  it("opens the question also when clicked before it loaded", async () => {
    seedSession();
    mockGetSessionNotifications.mockResolvedValue([notification()]);
    render(<MarkdownContent text="[the deploy question](session:12:notification:3)" />);
    fireEvent.click(screen.getByRole("link"));
    await waitFor(() => expect(window.location.hash).toContain("/msg/msg-anchor"));
  });

  it("names every way a question can stand", () => {
    const closed = {
      done: true,
      userDoneAt: 2,
      resolutionNotice: { status: "delivered", source: "manual", resolvedAt: 2 },
    } as const;
    expect(notificationLinkStatusLabel(notification())).toBe("Your turn");
    expect(notificationLinkStatusLabel(notification({ muted: true }))).toBe("Later");
    expect(notificationLinkStatusLabel(notification({ done: true }))).toBe("Answered");
    expect(notificationLinkStatusLabel(notification(closed))).toBe("Dismissed");
    // An agent closes a question the user answered in an ordinary message: answered, not dismissed.
    expect(notificationLinkStatusLabel(notification({ ...closed, userDoneAt: undefined }))).toBe("Answered");
    expect(notificationLinkStatusLabel(notification({ done: true, replacedBy: "n-9" }))).toBe("Replaced");
    expect(notificationLinkStatusLabel(notification({ category: "review", done: true }))).toBe("Read");
  });
});
