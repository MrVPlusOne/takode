// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { WaitingMessage } from "../../shared/session-drafts.js";
import type { PendingCodexInput, PendingUserUpload } from "../types.js";

const mockSendToSession = vi.hoisted(() => vi.fn(() => true));
vi.mock("../ws.js", () => ({ sendToSession: mockSendToSession }));

vi.mock("../api.js", () => ({
  api: {
    markNotificationDone: vi.fn(async () => ({})),
    revertToMessage: vi.fn(async () => ({})),
    starMessage: vi.fn(async () => ({})),
    unstarMessage: vi.fn(async () => ({})),
  },
}));

vi.mock("react-markdown", () => ({
  default: ({ children }: { children: string; components?: Record<string, (props: unknown) => ReactNode> }) => (
    <div data-testid="markdown">{children}</div>
  ),
}));

vi.mock("remark-gfm", () => ({ default: {} }));

import { PendingMessages } from "./PendingMessages.js";
import { useFileUploads } from "../file-uploads.js";
import { useStore } from "../store.js";
import { waitingMessageAsPending } from "../waiting-messages.js";

const SID = "pending-session";

beforeEach(() => {
  mockSendToSession.mockClear();
  useStore.setState({
    quests: [],
    questDetails: new Map(),
    questDetailEtags: new Map(),
    sessions: new Map(),
    messages: new Map(),
    pendingUserUploads: new Map(),
    pendingUserUploadRestorations: new Map(),
    composerDrafts: new Map(),
    connectionStatus: new Map([[SID, "connected"]]),
  });
});

function codexInput(overrides: Partial<PendingCodexInput>): PendingCodexInput {
  return { id: "codex-1", content: "Queued request", timestamp: 10, cancelable: true, ...overrides };
}

function upload(overrides: Partial<PendingUserUpload>): PendingUserUpload {
  return { id: "upload-1", content: "Local send", timestamp: 5, stage: "delivering", images: [], ...overrides };
}

function itemFor(text: string): HTMLElement {
  return screen.getByText(text).closest("[data-pending-status]") as HTMLElement;
}

describe("PendingMessages", () => {
  it("draws a queued message as the user bubble it becomes, with a Cancel action", () => {
    // The pending message uses the delivered-message bubble so nothing changes shape when it lands.
    render(<PendingMessages sessionId={SID} uploads={[]} codexInputs={[codexInput({})]} />);

    const item = itemFor("Queued request");
    expect(item.getAttribute("data-pending-status")).toBe("queued");
    expect(within(item).getByTestId("user-message-bubble")).toBeTruthy();
    expect(within(item).getByText("Queued")).toBeTruthy();

    fireEvent.click(within(item).getByRole("button", { name: "Cancel" }));
    expect(mockSendToSession).toHaveBeenCalledWith(SID, { type: "cancel_pending_codex_input", id: "codex-1" });
  });

  it("orders local sends and server-queued messages by time", () => {
    render(
      <PendingMessages
        sessionId={SID}
        uploads={[upload({ content: "Sent second", timestamp: 20 })]}
        codexInputs={[codexInput({ content: "Sent first", timestamp: 10 })]}
      />,
    );

    const items = Array.from(document.querySelectorAll("[data-pending-status]"));
    expect(items.map((item) => item.getAttribute("data-pending-status"))).toEqual(["queued", "sending"]);
    expect(within(items[1] as HTMLElement).getByText("Sending…")).toBeTruthy();
    // A local send waiting for the server's acknowledgement has nothing to cancel yet.
    expect(within(items[1] as HTMLElement).queryByRole("button")).toBeNull();
  });

  it("says a local send waits for the connection while disconnected, with Cancel back to the composer", () => {
    // It goes out by itself once the connection is back; meanwhile the user can take the text back.
    useStore.setState({ connectionStatus: new Map([[SID, "disconnected"]]) });
    const waiting = upload({ prepared: { deliveryContent: "Local send", imageRefs: [] } });
    useStore.getState().addPendingUserUpload(SID, waiting);
    render(<PendingMessages sessionId={SID} uploads={[waiting]} codexInputs={[]} />);

    const item = itemFor("Local send");
    expect(item.getAttribute("data-pending-status")).toBe("offline");
    expect(within(item).getByText("Waiting for connection")).toBeTruthy();
    expect(within(item).queryByRole("button", { name: "Retry" })).toBeNull();
    fireEvent.click(within(item).getByRole("button", { name: "Cancel" }));
    expect(useStore.getState().composerDrafts.get(SID)?.text).toBe("Local send");
    expect(useStore.getState().pendingUserUploads.get(SID)).toBeUndefined();
  });

  it("offers Retry and Edit for a failed local send and puts Edit's text back in the composer", () => {
    const failed = upload({
      stage: "failed",
      error: "The server couldn't accept this message",
      prepared: { deliveryContent: "Local send", imageRefs: [] },
    });
    useStore.getState().addPendingUserUpload(SID, failed);
    render(<PendingMessages sessionId={SID} uploads={[failed]} codexInputs={[]} />);

    const item = itemFor("Local send");
    expect(within(item).getByText("The server couldn't accept this message")).toBeTruthy();
    fireEvent.click(within(item).getByRole("button", { name: "Retry" }));
    expect(mockSendToSession).toHaveBeenCalledWith(
      SID,
      expect.objectContaining({ type: "user_message", client_msg_id: "upload-1", content: "Local send" }),
    );

    fireEvent.click(within(item).getByRole("button", { name: "Edit" }));
    expect(useStore.getState().composerDrafts.get(SID)?.text).toBe("Local send");
    expect(useStore.getState().pendingUserUploads.get(SID)).toBeUndefined();
  });

  it("puts Edit's text back in the side chat's composer it was sent from", () => {
    // Sent from a side chat in the side column: Edit returns it there, not to the main composer.
    const sideKey = `${SID}#side:topic:aaaa0001`;
    const failed = upload({ stage: "failed", error: "The server couldn't accept this message", draftKey: sideKey });
    useStore.getState().addPendingUserUpload(SID, failed);
    render(<PendingMessages sessionId={SID} uploads={[failed]} codexInputs={[]} />);
    fireEvent.click(within(itemFor("Local send")).getByRole("button", { name: "Edit" }));
    expect(useStore.getState().composerDrafts.get(sideKey)?.text).toBe("Local send");
    expect(useStore.getState().composerDrafts.get(SID)).toBeUndefined();
  });

  it("labels a failed server input Edit only in the browser that keeps its draft", () => {
    const failed = codexInput({
      clientMsgId: "client-1",
      deliveryState: "failed",
      failureMessage: "Codex rejected this input before delivery.",
    });
    const view = render(<PendingMessages sessionId={SID} uploads={[]} codexInputs={[failed]} />);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    view.unmount();

    useStore.setState({
      pendingUserUploadRestorations: new Map([[SID, new Map([["client-1", upload({ id: "client-1" })]])]]),
    });
    render(<PendingMessages sessionId={SID} uploads={[]} codexInputs={[failed]} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(mockSendToSession).toHaveBeenCalledWith(SID, { type: "cancel_pending_codex_input", id: "codex-1" });
  });

  it("puts the status under the icon for left-side event cards and offers no action for server-owned input", () => {
    render(
      <PendingMessages
        sessionId={SID}
        uploads={[]}
        codexInputs={[
          codexInput({
            content: "Background event",
            cancelable: false,
            agentSource: { sessionId: "herd-events", sessionLabel: "Herd Events" },
          }),
        ]}
      />,
    );

    const status = screen.getByTestId("pending-input-status");
    expect(status.className).toContain("left-9");
    expect(screen.getByText("Delivering…")).toBeTruthy();
    expect(within(status).queryByRole("button")).toBeNull();
  });
  // A pending message must already look like the delivered one, so nothing moves or reshapes when
  // it lands; these cover the differences that once made it change on delivery.
  describe("keeps the shape it will have once delivered", () => {
    it("keeps your bubble's backing and mutes only what is inside it", () => {
      // A faded bubble let the scenic painting show through it; the backing must stay as delivered.
      render(<PendingMessages sessionId={SID} uploads={[]} codexInputs={[codexInput({})]} />);
      const fade = within(itemFor("Queued request")).getByTestId("user-message-bubble").closest("[class*=opacity]");
      expect(fade?.className).not.toMatch(/(?:^|\s)opacity-/);
      expect(fade?.className).toContain("[&_[data-testid=user-message-bubble]>*]:opacity-55");
    });

    it("names its thread only when that is not the thread on screen, as a delivered message does", () => {
      const inThread = codexInput({ content: "Thread request", threadKey: "q-7" });
      const { rerender } = render(
        <PendingMessages sessionId={SID} uploads={[]} codexInputs={[inThread]} currentThreadKey="q-7" />,
      );
      expect(screen.queryByTestId("thread-source-badge")).toBeNull();

      rerender(<PendingMessages sessionId={SID} uploads={[]} codexInputs={[inThread]} currentThreadKey="q-8" />);
      expect(screen.getByTestId("thread-source-badge").textContent).toBe("thread:q-7");
    });

    it("shows the day divider a message opening a new day will get", () => {
      const evening = new Date(2026, 10, 10, 23, 50).getTime();
      const nextMorning = new Date(2026, 10, 11, 0, 10).getTime();
      const { rerender } = render(
        <PendingMessages
          sessionId={SID}
          uploads={[]}
          codexInputs={[codexInput({ timestamp: nextMorning })]}
          previousTimestamp={evening}
        />,
      );
      expect(screen.getByTestId("minute-boundary-timestamp").getAttribute("data-feed-time")).toBe(String(nextMorning));

      // Same day as the newest message above: no divider, as for the delivered message.
      rerender(
        <PendingMessages
          sessionId={SID}
          uploads={[]}
          codexInputs={[codexInput({ timestamp: nextMorning })]}
          previousTimestamp={nextMorning - 60_000}
        />,
      );
      expect(screen.queryByTestId("minute-boundary-timestamp")).toBeNull();
    });
  });

  describe("a message sent before its files were uploaded", () => {
    const film = { id: "film-0001", name: "IMG_0042.MOV", size: 200 * 2 ** 20 };
    const waiting: WaitingMessage = {
      id: "waiting-1",
      draft: { text: "Cut this", files: [film] },
      received: { [film.id]: 50 * 2 ** 20 },
      createdAt: 5,
      draftKey: "side-box",
    };
    const show = () =>
      render(<PendingMessages sessionId={SID} uploads={[waitingMessageAsPending(waiting)]} codexInputs={[]} />);
    const pill = () => screen.getByTestId("waiting-message-status");

    beforeEach(() => useFileUploads.setState({ uploads: {} }));

    it("says how far this tab's upload is, and what the server has when another device has the file", () => {
      useFileUploads.setState({
        uploads: {
          [film.id]: { status: "uploading", sentBytes: 100 * 2 ** 20, size: film.size, bytesPerSecond: 2 ** 20 },
        },
      });
      show();
      expect(pill().textContent).toContain("Uploading 50% of 200 MB · 2 min left");
      expect(within(pill()).queryByRole("button", { name: "Continue" })).toBeNull();

      act(() => useFileUploads.setState({ uploads: {} }));
      expect(pill().textContent).toContain("25% of 200 MB uploaded");
      expect(within(pill()).getByRole("button", { name: "Continue" })).toBeTruthy();
    });

    it("goes back to the composer it came from, before what was written there since", async () => {
      useStore.getState().setComposerDraft("side-box", { text: "And another thing", images: [] });
      const fetchMock = vi.fn(async () => Response.json({ message: waiting }));
      vi.stubGlobal("fetch", fetchMock);
      show();
      fireEvent.click(within(pill()).getByRole("button", { name: "Cancel" }));
      await waitFor(() =>
        expect(useStore.getState().composerDrafts.get("side-box")).toMatchObject({
          text: "Cut this\n\nAnd another thing",
          files: [film],
        }),
      );
      expect(fetchMock).toHaveBeenCalledWith(`/api/sessions/${SID}/waiting-messages/waiting-1`, { method: "DELETE" });
      vi.unstubAllGlobals();
    });
  });
});
