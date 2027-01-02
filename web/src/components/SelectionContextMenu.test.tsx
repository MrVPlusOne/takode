// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api.js", () => ({ api: {} }));
// Whether the passage's session is a leader (only leaders have threads).
const topicsOn = vi.hoisted(() => ({ value: false }));
vi.mock("../utils/top-bar-slots.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/top-bar-slots.js")>()),
  useLeaderNavigation: () => topicsOn.value,
}));
const startReadAloud = vi.hoisted(() => vi.fn());
vi.mock("../read-aloud-player.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../read-aloud-player.js")>()),
  startReadAloud,
}));

import { useStore } from "../store.js";
import { newSideChatDraftKey, useSideColumnStore } from "../utils/side-column.js";
import { markLeaderThreadDisplayed } from "../utils/thread-viewport.js";
import { showMainView } from "../utils/side-column.js";
import { SelectionContextMenu } from "./SelectionContextMenu.js";
import { ComposerTargetContext } from "./composer-target.js";
import { fingerTap } from "../test-fixtures/finger-tap.js";

const written: Array<Record<string, string>> = [];
const originalClipboardItem = globalThis.ClipboardItem;

beforeEach(() => {
  written.length = 0;
  (globalThis as any).ClipboardItem = class {
    constructor(public items: Record<string, Blob>) {}
  };
  Object.assign(navigator, {
    clipboard: {
      writeText: vi.fn(),
      write: vi.fn(async ([item]: Array<{ items: Record<string, Blob> }>) => {
        const out: Record<string, string> = {};
        for (const [type, blob] of Object.entries(item!.items)) out[type] = await blob.text();
        written.push(out);
      }),
    },
  });
});

afterEach(() => {
  (globalThis as any).ClipboardItem = originalClipboardItem;
  topicsOn.value = false;
});

describe("selection Copy menu", () => {
  it("copies a selection for Slack with its formatting in Slack's terms", async () => {
    // A selection inside a message gets the same Slack-friendly copy as the whole message.
    const message = document.createElement("div");
    message.innerHTML = '<h2 class="text-lg">Title</h2><p>Run is <strong class="font-semibold">healthy</strong>.</p>';
    document.body.appendChild(message);
    const range = document.createRange();
    range.selectNodeContents(message);
    const onClose = vi.fn();
    render(
      <SelectionContextMenu
        sessionId="s1"
        onClose={onClose}
        selection={{
          isActive: true,
          plainText: "Title Run is healthy.",
          range,
          position: { x: 10, y: 10 },
          clear: vi.fn(),
          dismiss: vi.fn(),
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    fireEvent.click(screen.getByRole("button", { name: "For Slack" }));

    await waitFor(() => expect(written).toHaveLength(1));
    expect(written[0]!["text/html"]).toBe("<p><b>Title</b></p><p>Run is <b>healthy</b>.</p>");
    expect(onClose).toHaveBeenCalled();
    message.remove();
  });
  it("shows the copy formats in the menu when Copy is tapped", async () => {
    // On a phone, tapping Copy expands the formats inside the menu, then a tap
    // on one copies it and closes the menu.
    const message = document.createElement("p");
    message.textContent = "Plain words";
    document.body.appendChild(message);
    const range = document.createRange();
    range.selectNodeContents(message);
    const onClose = vi.fn();
    render(
      <SelectionContextMenu
        sessionId="s1"
        onClose={onClose}
        selection={{
          isActive: true,
          plainText: "Plain words",
          range,
          position: { x: 10, y: 10 },
          clear: vi.fn(),
          dismiss: vi.fn(),
        }}
      />,
    );

    fingerTap(screen.getByRole("button", { name: "Copy" }));
    expect(onClose).not.toHaveBeenCalled();
    expect(
      screen.getByTestId("context-submenu-inline").contains(screen.getByRole("button", { name: "Plain text" })),
    ).toBe(true);
    fingerTap(screen.getByRole("button", { name: "Plain text" }));

    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("Plain words");
    expect(onClose).toHaveBeenCalled();
    message.remove();
  });
});

describe("Ask in new thread", () => {
  it("opens a new side chat about the thread on screen, with the passage in its message box", () => {
    // Only leaders with topics on have side chats.
    topicsOn.value = true;
    const shown = markLeaderThreadDisplayed("s1", "q-7");
    const mainView = showMainView("s1", "q-7");
    const message = document.createElement("p");
    message.textContent = "A passage";
    document.body.appendChild(message);
    const range = document.createRange();
    range.selectNodeContents(message);
    const clear = vi.fn();
    const onClose = vi.fn();
    try {
      render(
        <SelectionContextMenu
          sessionId="s1"
          onClose={onClose}
          selection={{
            isActive: true,
            plainText: "A passage",
            range,
            position: { x: 10, y: 10 },
            clear,
            dismiss: vi.fn(),
          }}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: "Ask in new thread" }));

      const [item] = useSideColumnStore.getState().items;
      expect(item).toEqual(expect.objectContaining({ kind: "new-chat", startedFrom: "q-7" }));
      const draft = useStore.getState().composerDrafts.get(newSideChatDraftKey("s1"));
      expect(draft?.annotations).toEqual([expect.objectContaining({ selectedText: "A passage", comment: "" })]);
      // The main message box is left as it was.
      expect(useStore.getState().composerDrafts.get("s1")).toBeUndefined();
      expect(clear).toHaveBeenCalled();
      expect(onClose).toHaveBeenCalled();
    } finally {
      shown();
      mainView();
      message.remove();
      useSideColumnStore.setState({ items: [], focus: undefined, focusAt: undefined });
      localStorage.clear();
    }
  });
});

describe("Ask in side chat from another leader's chat", () => {
  it("opens the new chat in the column on screen, with the passage's leader", () => {
    // A passage in another leader's side chat, shown in this leader's column: the new chat is with
    // that other leader, and it opens where the user is, not in a column they can't see.
    topicsOn.value = true;
    useStore.setState({ currentSessionId: "a1" } as never);
    const shown = markLeaderThreadDisplayed("a1", "main");
    const mainView = showMainView("a1", "main");
    const message = document.createElement("p");
    message.textContent = "A passage";
    document.body.appendChild(message);
    const range = document.createRange();
    range.selectNodeContents(message);
    try {
      render(
        <SelectionContextMenu
          sessionId="s2"
          onClose={vi.fn()}
          selection={{
            isActive: true,
            plainText: "A passage",
            range,
            position: { x: 10, y: 10 },
            clear: vi.fn(),
            dismiss: vi.fn(),
          }}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: "Ask in new thread" }));
      expect(useSideColumnStore.getState().items).toEqual([
        expect.objectContaining({ kind: "new-chat", startedFrom: null, leaderId: "s2" }),
      ]);
      const draft = useStore.getState().composerDrafts.get(newSideChatDraftKey("s2"));
      expect(draft?.annotations).toEqual([expect.objectContaining({ selectedText: "A passage" })]);
    } finally {
      shown();
      mainView();
      message.remove();
      useStore.setState({ currentSessionId: null } as never);
      useSideColumnStore.setState({ items: [], focus: undefined, focusAt: undefined });
      localStorage.clear();
    }
  });
});

describe("Comment", () => {
  it("opens the editor for the composer of the conversation the passage is in", () => {
    // A passage in a side chat's feed comments into the side chat's composer; one in the main feed
    // (no provider) into the session's main composer.
    const message = document.createElement("p");
    message.textContent = "A passage";
    document.body.appendChild(message);
    const range = document.createRange();
    range.selectNodeContents(message);
    const selection = {
      isActive: true,
      plainText: "A passage",
      range,
      position: { x: 10, y: 10 },
      clear: vi.fn(),
      dismiss: vi.fn(),
    };
    try {
      const view = render(<SelectionContextMenu sessionId="s1" onClose={vi.fn()} selection={selection} />);
      fireEvent.click(screen.getByRole("button", { name: "Comment" }));
      expect(useStore.getState().annotationEditor).toEqual(
        expect.objectContaining({ sessionId: "s1", draftKey: "s1" }),
      );
      view.unmount();

      render(
        <ComposerTargetContext.Provider value="s1#side:topic:aaaa0001">
          <SelectionContextMenu sessionId="s1" onClose={vi.fn()} selection={selection} />
        </ComposerTargetContext.Provider>,
      );
      fireEvent.click(screen.getByRole("button", { name: "Comment" }));
      expect(useStore.getState().annotationEditor?.draftKey).toBe("s1#side:topic:aaaa0001");
    } finally {
      message.remove();
      useStore.getState().setAnnotationEditor(null);
    }
  });
});

describe("selection Read aloud", () => {
  /** Opens the menu on a range inside `message`, which is put on the page, and returns its onClose. */
  function openMenu(message: HTMLElement, select: (range: Range) => void) {
    document.body.appendChild(message);
    const range = document.createRange();
    select(range);
    const onClose = vi.fn();
    render(
      <SelectionContextMenu
        sessionId="s1"
        onClose={onClose}
        selection={{
          isActive: true,
          plainText: range.toString(),
          range,
          position: { x: 10, y: 10 },
          clear: vi.fn(),
          dismiss: vi.fn(),
        }}
      />,
    );
    return onClose;
  }

  function messageHolding(html: string): HTMLElement {
    const message = document.createElement("div");
    message.dataset.messageId = "m1";
    message.innerHTML = html;
    return message;
  }

  beforeEach(() => startReadAloud.mockClear());
  afterEach(() =>
    document.querySelectorAll("[data-message-id], [data-annotation-artifact]").forEach((e) => e.remove()),
  );

  it("reads only the selected part of a list, with its numbers", () => {
    // The selection starts inside item 2. The read must be started by the tap itself: iOS only
    // lets audio play that a tap asked for.
    const message = messageHolding("<p>Intro</p><ol><li>Pack tents</li><li>Buy maps</li><li>Call Ann</li></ol>");
    const items = message.querySelectorAll("li");
    const onClose = openMenu(message, (range) => {
      range.setStart(items[1]!.firstChild!, 4);
      range.setEnd(items[2]!.firstChild!, 8);
    });
    fireEvent.click(screen.getByTestId("selection-read-aloud"));
    expect(startReadAloud).toHaveBeenCalledWith({
      sessionId: "s1",
      messageId: "m1",
      text: "2. maps\n3. Call Ann",
      part: "passage",
    });
    expect(onClose).toHaveBeenCalled();
  });

  it("keeps selected table rows a table, and leaves out controls, folded details and picture addresses", () => {
    const message = messageHolding(
      "<table><tbody><tr><td>Oslo</td><td>3 days</td></tr><tr><td>Bergen</td><td>2 days</td></tr></tbody></table>" +
        '<button data-copy-exclude="true">Copy table</button>' +
        "<details><summary>Costs</summary><p>Hidden sums</p></details>" +
        '<p><img src="/files/map.png" alt="Route map"></p>',
    );
    openMenu(message, (range) => range.selectNodeContents(message));
    fireEvent.click(screen.getByTestId("selection-read-aloud"));
    const { text } = startReadAloud.mock.calls[0]![0] as { text: string };
    expect(text).toContain("| Oslo | 3 days |");
    expect(text).toContain("| Bergen | 2 days |");
    expect(text).toContain("Costs");
    expect(text).toContain("Route map");
    expect(text).not.toMatch(/Copy table|Hidden sums|map\.png/);
  });

  it("names a Library artifact's read by the artifact, whose page shows the player", () => {
    const page = document.createElement("div");
    page.dataset.annotationArtifact = JSON.stringify({ id: "a1", version: 2, title: "Trip plan" });
    page.innerHTML = "<p>Leave on Monday.</p>";
    openMenu(page, (range) => range.selectNodeContents(page.firstChild!));
    fireEvent.click(screen.getByTestId("selection-read-aloud"));
    expect(startReadAloud).toHaveBeenCalledWith(expect.objectContaining({ messageId: "a1", text: "Leave on Monday." }));
  });
});
