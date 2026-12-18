// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { summarizeTodoItems } from "../../shared/todo-link.js";
import type { TodoItem, TodoItemSummaries, TodoMutationProvenance, TodoState } from "../../shared/todo-types.js";
import { useStore } from "../store.js";
import { fingerTap } from "../test-fixtures/finger-tap.js";
import { TODO_STATE_UPDATED_EVENT } from "../todo-events.js";
import { MarkdownContent } from "./MarkdownContent.js";
import { type TodoLinkSource, TodoLinkSourceContext } from "./TodoInlineLink.js";

const celebrate = vi.hoisted(() => vi.fn());
vi.mock("./completion-celebration.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./completion-celebration.js")>()),
  playCompletionCelebration: celebrate,
}));

const SYSTEM = { actor: { kind: "system" as const }, authorization: { kind: "bootstrap" as const }, at: 1 };
const BRIEFING = { kind: "session" as const, sessionId: "session-2978", label: "2978" };

/** td-2 was created by approving proposal tp-36, before proposals were retired. */
const FROM_PROPOSAL: TodoMutationProvenance = {
  actor: BRIEFING,
  authorization: { kind: "proposal_approval", proposalId: "tp-36" },
  at: Date.now() - 2 * 3_600_000,
};

function todoState(revision = 5): TodoState {
  return {
    schemaVersion: 3,
    revision,
    updatedAt: 1,
    nextItemId: 3,
    nextCategoryId: 2,
    categories: [
      { id: "cat-inbox", name: "Inbox", createdAt: 1, updatedAt: 1, createdBy: SYSTEM, lastModifiedBy: SYSTEM },
      { id: "cat-work", name: "Work", createdAt: 1, updatedAt: 1, createdBy: SYSTEM, lastModifiedBy: SYSTEM },
    ],
    items: [
      {
        id: "td-1",
        markdown: "Reply to Alice\nOld detail",
        rank: 1024,
        categoryId: "cat-inbox",
        status: "todo",
        createdAt: 1,
        updatedAt: 1,
        statusChangedAt: 1,
        createdBy: SYSTEM,
        lastModifiedBy: SYSTEM,
      },
      {
        id: "td-2",
        markdown: "Review Mira's PR 98888\nMixture-weight change; may only need the stamp.",
        rank: 1024,
        categoryId: "cat-work",
        status: "todo",
        createdAt: FROM_PROPOSAL.at,
        updatedAt: FROM_PROPOSAL.at,
        statusChangedAt: FROM_PROPOSAL.at,
        createdBy: FROM_PROPOSAL,
        lastModifiedBy: FROM_PROPOSAL,
      },
    ],
  };
}

/** The list with its first to-do (td-1, "Reply to Alice") changed by `overrides`. */
function withItem(overrides: Partial<TodoItem>, revision = 5): TodoState {
  const state = todoState(revision);
  state.items[0] = { ...state.items[0]!, ...overrides };
  return state;
}

/** The status marker at the start of the link named `name`. */
const markerOf = (name: string) =>
  screen.getByRole("link", { name }).querySelector<SVGElement>('[data-testid="todo-link-marker"]')!;

const statusButton = (name: string) =>
  within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name });
/** The check circle beside the to-do's title, tapped to complete it or take it back. */
const checkCircle = () => screen.getByTestId("todo-preview-check");
/**
 * Waits until the preview's running action has settled. The sheet shows the server's new state a
 * moment before the action stops counting as running, and until then other controls stay disabled
 * and a second tap is ignored, which a busy CI runner exposed. The Todo status button is disabled
 * exactly while another control's action runs.
 */
const actionSettled = () => waitFor(() => expect(statusButton("Todo").hasAttribute("disabled")).toBe(false));

// Each test supplies only the to-do changes it exercises. Link markers read the default list unless
// a test supplies its own summaries.
type PreviewSource = Pick<TodoLinkSource, "loadState"> & Partial<TodoLinkSource>;

function renderLink(source: PreviewSource, text = "Ready to [reply to Alice](todo:td-1)?") {
  const full: TodoLinkSource = {
    itemSummaries: { load: async () => summarizeTodoItems(todoState()) },
    setItemStatus: vi.fn(),
    editItem: vi.fn(),
    setItemDue: vi.fn(),
    undoCompletion: vi.fn(),
    moveItem: vi.fn(),
    setItemArchived: vi.fn(),
    undoStaleFix: vi.fn(),
    ...source,
  };
  return render(
    <TodoLinkSourceContext.Provider value={full}>
      <MarkdownContent text={text} />
    </TodoLinkSourceContext.Provider>,
  );
}

describe("to-do links", () => {
  beforeEach(() => {
    useStore.getState().reset();
    useStore.setState((state) => ({
      ...state,
      sdkSessions: [
        {
          sessionId: "session-2978",
          state: "connected",
          cwd: "/repo",
          createdAt: 1,
          sessionNum: 2978,
          name: "Briefing Worker",
        },
      ],
    }));
  });

  it("refreshes when the list changes elsewhere and ignores older snapshots", async () => {
    // A to-do changed in another tab or by an agent must not show its old state in an open preview.
    const loadState = vi
      .fn<() => Promise<TodoState>>()
      .mockResolvedValueOnce(withItem({}, 5))
      .mockResolvedValueOnce(withItem({ status: "doing" }, 6))
      .mockResolvedValueOnce(withItem({}, 4));
    renderLink({ loadState });

    fireEvent.click(screen.getByRole("link", { name: "reply to Alice" }));
    await screen.findByText("Reply to Alice");
    await act(async () => window.dispatchEvent(new CustomEvent(TODO_STATE_UPDATED_EVENT)));
    await waitFor(() => expect(statusButton("Doing").getAttribute("aria-pressed")).toBe("true"));
    await act(async () => window.dispatchEvent(new CustomEvent(TODO_STATE_UPDATED_EVENT)));
    expect(loadState).toHaveBeenCalledTimes(3);
    expect(statusButton("Doing").getAttribute("aria-pressed")).toBe("true");
  });

  it("previews an existing to-do with its status, category and linked quests", async () => {
    // Item links let agents name a to-do the user should look at, e.g. when describing a change for approval.
    renderLink({ loadState: async () => withItem({ status: "doing", questIds: ["q-7"] }) });

    fingerTap(screen.getByRole("link", { name: "reply to Alice" }));
    const dialog = await screen.findByRole("dialog", { name: "To-do" });
    await screen.findByText("Reply to Alice");
    expect(dialog.textContent).toContain("Old detail");
    expect(within(dialog).getByLabelText<HTMLSelectElement>("Category").value).toBe("cat-inbox");
    expect(screen.getByRole("link", { name: "q-7" }).getAttribute("href")).toContain("q-7");
    // The status control and the check circle show the status; there is no separate status chip.
    expect(statusButton("Doing").getAttribute("aria-pressed")).toBe("true");
    expect(statusButton("Todo").getAttribute("aria-pressed")).toBe("false");
    expect(within(dialog).getByRole("button", { name: "Complete Reply to Alice" })).toBe(checkCircle());
    expect(checkCircle().getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByTestId("todo-preview-status")).toBeNull();
    // The user made this to-do, so there is no provenance line.
    expect(screen.queryByTestId("todo-provenance")).toBeNull();
    expect(screen.getByRole("link", { name: "Open to-dos" }).getAttribute("href")).toBe("#/scheduled");
  });

  it("lays the preview out for the screen: one column on a phone, text beside a side panel of controls on desktop", async () => {
    const width = vi.spyOn(window, "innerWidth", "get");
    const open = async () => {
      const view = renderLink({ loadState: async () => withItem({ questIds: ["q-7"] }) });
      fingerTap(screen.getByRole("link", { name: "reply to Alice" }));
      const dialog = await screen.findByRole("dialog", { name: "To-do" });
      await within(dialog).findByText("Reply to Alice");
      return { dialog, unmount: view.unmount };
    };

    // A phone keeps its one-column sheet, with Edit and the status control at the bottom, under the thumb.
    width.mockReturnValue(430);
    const phone = await open();
    expect(within(phone.dialog).queryByRole("complementary")).toBeNull();
    const edit = within(phone.dialog).getByRole("button", { name: "Edit" });
    const status = within(phone.dialog).getByRole("group", { name: "Status" });
    expect(edit.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(phone.dialog).getByText("Reply to Alice").compareDocumentPosition(edit)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    // The check circle sits before the title, as on the To-dos page.
    expect(
      checkCircle().compareDocumentPosition(within(phone.dialog).getByText("Reply to Alice")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    phone.unmount();

    // Desktop: the text and Edit on the left, every control in the side panel on the right.
    width.mockReturnValue(1440);
    const desktop = await open();
    const panel = within(desktop.dialog).getByRole("complementary");
    expect(within(panel).getByRole("group", { name: "Status" })).toBeTruthy();
    expect(within(panel).getByLabelText("Category")).toBeTruthy();
    expect(within(panel).getByRole("group", { name: "Due date shortcuts" })).toBeTruthy();
    expect(within(panel).getByRole("link", { name: "q-7" })).toBeTruthy();
    expect(within(panel).getByRole("link", { name: "Open to-dos" })).toBeTruthy();
    expect(within(panel).queryByText("Reply to Alice")).toBeNull();
    expect(within(panel).queryByRole("button", { name: "Edit" })).toBeNull();

    // Editing happens in place, with Save and Cancel right under the editor.
    fireEvent.click(within(desktop.dialog).getByRole("button", { name: "Edit" }));
    const editor = within(desktop.dialog).getByLabelText("To-do text");
    expect(editor.compareDocumentPosition(within(desktop.dialog).getByTestId("todo-preview-save"))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(within(panel).queryByTestId("todo-preview-save")).toBeNull();
    width.mockRestore();
  });

  it("shows who added a to-do, from where, and the standing approval behind an agent's last change", async () => {
    // Agents add to-dos on their own and may change them under a standing approval the user wrote,
    // so the preview says which agent, where the to-do came from, and which approval it cited.
    const added: TodoMutationProvenance = {
      actor: BRIEFING,
      authorization: { kind: "agent_direct" },
      at: Date.now() - 5 * 3_600_000,
      source: "Slack group chat with Mira, Oct 4",
    };
    const completed: TodoMutationProvenance = {
      actor: BRIEFING,
      authorization: { kind: "standing_approval", standingApproval: "daily-briefing skill, To-do hygiene" },
      at: Date.now() - 3_600_000,
    };
    renderLink({
      loadState: async () =>
        withItem({ status: "done", completedAt: completed.at, createdBy: added, lastModifiedBy: completed }),
    });
    fingerTap(screen.getByRole("link", { name: "reply to Alice" }));

    const provenance = await screen.findByTestId("todo-provenance");
    expect(provenance.textContent).toContain(
      "Added by #2978 Briefing Worker 5h ago · from Slack group chat with Mira, Oct 4",
    );
    expect(provenance.textContent).toContain(
      "Changed by #2978 Briefing Worker 1h ago · standing approval: daily-briefing skill, To-do hygiene",
    );
    expect(within(provenance).getAllByRole("link", { name: "#2978 Briefing Worker" })).toHaveLength(2);
  });

  it("lists an agent's stale fixes with their reasons and lets the user undo one the to-do still shows", async () => {
    // An agent may reword, re-date, complete or archive a stale to-do without asking, so the sheet
    // shows each such fix and its reason, with an Undo while the to-do still shows the fix's result.
    const fix = (hours: number, reason: string): TodoMutationProvenance => ({
      actor: BRIEFING,
      authorization: { kind: "stale_fix", reason },
      at: Date.now() - hours * 3_600_000,
    });
    const reworded = fix(3, "the plan moved to v3");
    const redated = fix(2, "Mira moved the readout");
    const fixedState = (revision: number, staleFixes: TodoItem["staleFixes"]) =>
      withItem(
        { markdown: "Reply to Alice about v3", due: "2026-12-21", lastModifiedBy: redated, staleFixes },
        revision,
      );
    const undoStaleFix = vi.fn(async () => ({
      state: fixedState(6, [
        { change: { kind: "edit" as const, before: "Reply to Alice", after: "Reply to Alice about v3" }, by: reworded },
      ]),
    }));
    renderLink({
      loadState: async () =>
        fixedState(5, [
          {
            change: { kind: "edit", before: "Reply to Alice", after: "Reply to Alice about v3" },
            by: reworded,
          },
          // Someone changed the due date again after this fix, so undoing it would lose that change.
          { change: { kind: "due", before: "2026-12-18", after: "2026-12-20" }, by: redated },
        ]),
      undoStaleFix,
    });
    fingerTap(screen.getByRole("link", { name: "reply to Alice" }));

    const lines = await screen.findAllByTestId("todo-stale-fix");
    expect(lines.map((line) => line.textContent)).toEqual([
      "#2978 Briefing Worker moved its due date from 2026-12-18 to 2026-12-20 2h ago: Mira moved the readout",
      '#2978 Briefing Worker reworded it (was "Reply to Alice") 3h ago: the plan moved to v3 · Undo',
    ]);
    // The latest change is a stale fix, already listed, so there is no separate "Changed by" line.
    expect(screen.getByTestId("todo-provenance").textContent).not.toContain("Changed by");

    fireEvent.click(within(lines[1]!).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(undoStaleFix).toHaveBeenCalledWith("td-1", 0, reworded.at));
  });

  it("opens a link to a retired proposal as the to-do it created, or says it was never added", async () => {
    // Older messages still hold proposal links. An approved proposal's link stands for the to-do its
    // approval created, marker included; one that never created a to-do is marked as not found.
    renderLink(
      { loadState: async () => todoState() },
      "The [PR 98888 review](todo:tp-36) may only need the stamp; [the expense report](todo:tp-35) was rejected.",
    );
    await waitFor(() => expect(markerOf("PR 98888 review").dataset.status).toBe("todo"));
    expect(markerOf("the expense report").dataset.status).toBe("missing");

    fingerTap(screen.getByRole("link", { name: "PR 98888 review" }));
    const dialog = await screen.findByRole("dialog", { name: "To-do" });
    await screen.findByText("Review Mira's PR 98888");
    expect(within(dialog).getByLabelText<HTMLSelectElement>("Category").value).toBe("cat-work");
    expect(screen.getByTestId("todo-provenance").textContent).toContain("you approved its proposal");
    fireEvent.keyDown(document, { key: "Escape" });

    fingerTap(screen.getByRole("link", { name: "the expense report" }));
    await screen.findByText(/a feature Takode no longer has\. It wasn't added to your list\./);
    expect(screen.queryByRole("group", { name: "Status" })).toBeNull();
  });

  it("shows each to-do's current status on its link, invisible until the statuses load", async () => {
    // The marker follows the To-dos page: Todo, Doing and Done, red once overdue, plus archived and
    // missing to-dos. Until the statuses load it keeps its place but stays invisible, so it never
    // shows a wrong state and nothing shifts when they arrive.
    let finishLoad!: (summaries: TodoItemSummaries) => void;
    const load = vi.fn(() => new Promise<TodoItemSummaries>((resolve) => (finishLoad = resolve)));
    renderLink(
      { loadState: vi.fn(), itemSummaries: { load } },
      "[open](todo:td-1), [started](todo:td-2), [finished](todo:td-3), [parked](todo:td-4), [late](todo:td-5), " +
        "[late and started](todo:td-6), [due later](todo:td-7), [old done](todo:td-8), [proposed](todo:tp-36), " +
        "[gone](todo:td-9), [never added](todo:tp-35)",
    );
    const open = markerOf("open");
    expect(open.dataset.status).toBe("loading");
    expect(open.getAttribute("class")).toContain("invisible");
    expect(screen.getByRole("link", { name: "open" }).getAttribute("title")).toBe("Preview to-do");
    // Every link shares one load.
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));

    await act(async () =>
      finishLoad({
        items: {
          "td-1": { status: "todo" },
          "td-2": { status: "doing" },
          "td-3": { status: "done" },
          "td-4": { status: "todo", archivedAt: 1 },
          "td-5": { status: "todo", due: "2020-01-02" },
          "td-6": { status: "doing", due: "2020-01-02T09:00" },
          "td-7": { status: "todo", due: "2999-01-01" },
          // A Done or archived to-do is never overdue.
          "td-8": { status: "done", due: "2020-01-02" },
          "td-10": { status: "doing" },
        },
        proposalItems: { "tp-36": "td-10" },
        revision: 3,
      }),
    );
    // The same element changes state in place rather than being replaced.
    expect(markerOf("open")).toBe(open);
    expect(open.dataset.status).toBe("todo");
    expect(open.getAttribute("class")).not.toContain("invisible");
    const statuses = Object.fromEntries(
      ["started", "finished", "parked", "late", "late and started", "due later", "old done", "proposed", "gone"].map(
        (name) => [name, markerOf(name).dataset.status],
      ),
    );
    expect(statuses).toEqual({
      started: "doing",
      finished: "done",
      parked: "archived",
      late: "overdue-todo",
      "late and started": "overdue-doing",
      "due later": "todo",
      "old done": "done",
      proposed: "doing",
      gone: "missing",
    });
    expect(markerOf("never added").dataset.status).toBe("missing");
    // The marker is hidden from screen readers; hovering the link names the status.
    expect(screen.getByRole("link", { name: "late and started" }).getAttribute("title")).toBe(
      "Preview to-do · Doing, overdue",
    );
  });

  it("gives links shown later their status at once and keeps statuses current", async () => {
    // Scrolling or switching threads remounts links; they must render their final marker from the
    // shared statuses, not load and change in front of the user.
    const load = vi
      .fn<() => Promise<TodoItemSummaries>>()
      .mockResolvedValueOnce(summarizeTodoItems(withItem({ status: "doing" }, 5)))
      .mockResolvedValueOnce(summarizeTodoItems(withItem({ status: "todo" }, 8)))
      .mockResolvedValueOnce(summarizeTodoItems(withItem({ status: "doing" }, 7)));
    const setItemStatus = vi.fn(async () => ({ state: withItem({ status: "done", completedAt: Date.now() }, 6) }));
    const source = { itemSummaries: { load }, loadState: async () => withItem({ status: "doing" }, 5), setItemStatus };
    const first = renderLink(source);
    await waitFor(() => expect(markerOf("reply to Alice").dataset.status).toBe("doing"));
    first.unmount();

    renderLink(source);
    expect(markerOf("reply to Alice").dataset.status).toBe("doing");

    // Marking it done in the preview updates the link right away, before any reload.
    fingerTap(screen.getByRole("link", { name: "reply to Alice" }));
    fireEvent.click(await screen.findByRole("button", { name: "Complete Reply to Alice" }));
    await waitFor(() => expect(markerOf("reply to Alice").dataset.status).toBe("done"));

    // A change elsewhere reloads the statuses; an answer older than what the page has is ignored.
    await act(async () => window.dispatchEvent(new CustomEvent(TODO_STATE_UPDATED_EVENT)));
    await waitFor(() => expect(markerOf("reply to Alice").dataset.status).toBe("todo"));
    await act(async () => window.dispatchEvent(new CustomEvent(TODO_STATE_UPDATED_EVENT)));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(3));
    expect(markerOf("reply to Alice").dataset.status).toBe("todo");
  });

  it("completes a to-do from the status control or the check circle, celebrating and offering Undo", async () => {
    // Crossing a to-do off is the main reason to act on it from a link. Done in the status control
    // and the circle beside the title do the same thing. The server's short-lived completion
    // receipt gives the same Undo as the To-dos page, restoring the exact earlier status, both from
    // the Undo link and from tapping the checked circle again.
    let revision = 5;
    const setItemStatus = vi.fn(async (_itemId: string, status: TodoItem["status"]) => ({
      state: withItem(status === "done" ? { status, completedAt: Date.now() } : { status }, ++revision),
      ...(status === "done"
        ? { completionUndo: { itemId: "td-1", token: "undo-token", expiresAt: Date.now() + 30_000 } }
        : {}),
    }));
    const undoCompletion = vi.fn(async () => ({ state: withItem({ status: "doing" }, ++revision) }));
    renderLink(
      { loadState: async () => withItem({ status: "doing" }), setItemStatus, undoCompletion },
      "[reply to Alice](todo:td-1)",
    );
    fingerTap(screen.getByRole("link", { name: "reply to Alice" }));
    await screen.findByText("Reply to Alice");

    celebrate.mockClear();
    fingerTap(statusButton("Done"));
    await waitFor(() => expect(statusButton("Done").getAttribute("aria-pressed")).toBe("true"));
    await actionSettled();
    expect(setItemStatus).toHaveBeenCalledWith("td-1", "done");
    // Done checks the circle beside the title and celebrates, once the server confirms it.
    expect(checkCircle().getAttribute("aria-pressed")).toBe("true");
    expect(checkCircle().getAttribute("aria-label")).toBe("Reopen Reply to Alice");
    expect(celebrate).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("todo-preview-footer-status").textContent).toContain("Moved to Done");
    // A Done to-do keeps its due date shortcuts on screen, disabled, so the sheet keeps its height
    // and the title does not jump when it is completed.
    const dueShortcuts = within(screen.getByRole("group", { name: "Due date shortcuts" })).getAllByRole("button");
    expect(dueShortcuts.length).toBe(4);
    expect(dueShortcuts.every((button) => (button as HTMLButtonElement).disabled)).toBe(true);

    // The Undo link restores Doing.
    fingerTap(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(statusButton("Doing").getAttribute("aria-pressed")).toBe("true"));
    await actionSettled();
    expect(undoCompletion).toHaveBeenCalledWith("td-1", "undo-token");
    expect(checkCircle().getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Today" }).disabled).toBe(false);
    expect(screen.getByTestId("todo-preview-footer-status").textContent).toContain("Updated");

    // The circle completes it the same way, and a second tap while the receipt lasts undoes it.
    fingerTap(checkCircle());
    await waitFor(() => expect(statusButton("Done").getAttribute("aria-pressed")).toBe("true"));
    await actionSettled();
    expect(celebrate).toHaveBeenCalledTimes(2);
    fingerTap(checkCircle());
    await waitFor(() => expect(statusButton("Doing").getAttribute("aria-pressed")).toBe("true"));
    expect(undoCompletion).toHaveBeenCalledTimes(2);
    expect(celebrate).toHaveBeenCalledTimes(2);
  });

  it("reopens a to-do completed earlier as Todo from its check circle", async () => {
    // Without a fresh completion receipt there is no earlier status to restore, as on the To-dos page.
    const setItemStatus = vi.fn(async () => ({ state: withItem({ status: "todo" }, 6) }));
    const undoCompletion = vi.fn();
    renderLink(
      {
        loadState: async () => withItem({ status: "done", completedAt: Date.now() - 86_400_000 }),
        setItemStatus,
        undoCompletion,
      },
      "[reply to Alice](todo:td-1)",
    );
    fingerTap(screen.getByRole("link", { name: "reply to Alice" }));
    await screen.findByText("Reply to Alice");

    celebrate.mockClear();
    fingerTap(screen.getByRole("button", { name: "Reopen Reply to Alice" }));
    await waitFor(() => expect(statusButton("Todo").getAttribute("aria-pressed")).toBe("true"));
    expect(setItemStatus).toHaveBeenCalledWith("td-1", "todo");
    expect(undoCompletion).not.toHaveBeenCalled();
    expect(celebrate).not.toHaveBeenCalled();
  });

  it("shows a failed change next to the controls and keeps the to-do as it was", async () => {
    const setItemStatus = vi.fn(async () => {
      throw new Error("Server unreachable");
    });
    renderLink({ loadState: async () => withItem({}), setItemStatus }, "[reply to Alice](todo:td-1)");
    fingerTap(screen.getByRole("link", { name: "reply to Alice" }));
    await screen.findByText("Reply to Alice");

    fingerTap(statusButton("Doing"));
    expect((await screen.findByRole("alert")).textContent).toBe("Could not update the to-do. Server unreachable");
    expect(statusButton("Todo").getAttribute("aria-pressed")).toBe("true");
    expect(checkCircle().getAttribute("aria-pressed")).toBe("false");
  });

  it("edits the to-do text in the preview without losing the draft to a stray tap", async () => {
    // Editing uses the To-dos page's rules: one Markdown body whose first line must stay non-empty.
    const editItem = vi.fn(async (_itemId: string, markdown: string) => ({ state: withItem({ markdown }, 6) }));
    renderLink({ loadState: async () => withItem({}), editItem }, "[reply to Alice](todo:td-1)");
    fingerTap(screen.getByRole("link", { name: "reply to Alice" }));
    await screen.findByText("Reply to Alice");

    fingerTap(screen.getByRole("button", { name: "Edit" }));
    const editor = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "To-do text" });
    expect(editor.value).toBe("Reply to Alice\nOld detail");
    fireEvent.change(editor, { target: { value: "Reply to Alice\nNew detail" } });
    // A backdrop tap while editing keeps the preview, and the draft, open.
    fireEvent.click(screen.getByTestId("todo-preview-backdrop"));
    expect(screen.getByRole("textbox", { name: "To-do text" })).toBe(editor);
    // Escape leaves the editor without closing the preview or saving.
    fireEvent.keyDown(editor, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "To-do text" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "To-do" }).textContent).toContain("Old detail");
    expect(editItem).not.toHaveBeenCalled();

    fingerTap(screen.getByRole("button", { name: "Edit" }));
    const second = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "To-do text" });
    fireEvent.change(second, { target: { value: "\n" } });
    expect(screen.getByTestId("todo-preview-save").hasAttribute("disabled")).toBe(true);
    fireEvent.change(second, { target: { value: "Reply to Alice\nNew detail" } });
    fingerTap(screen.getByTestId("todo-preview-save"));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "To-do text" })).toBeNull());
    expect(editItem).toHaveBeenCalledWith("td-1", "Reply to Alice\nNew detail");
    expect(screen.getByRole("dialog", { name: "To-do" }).textContent).toContain("New detail");
  });

  it("saves edits with the send key from Settings", async () => {
    // The editor follows the composer's send-key setting: with Enter sending, Enter saves and Shift+Enter is a
    // new line; with Cmd+Enter sending, Enter is a new line and Cmd/Ctrl+Enter saves.
    const editItem = vi.fn(async (_itemId: string, markdown: string) => ({ state: withItem({ markdown }, 6) }));
    renderLink({ loadState: async () => withItem({}), editItem }, "[reply to Alice](todo:td-1)");
    fingerTap(screen.getByRole("link", { name: "reply to Alice" }));
    await screen.findByText("Reply to Alice");

    useStore.setState({ sendKeyScheme: "enter" });
    fingerTap(screen.getByRole("button", { name: "Edit" }));
    let editor = screen.getByRole("textbox", { name: "To-do text" });
    fireEvent.change(editor, { target: { value: "Reply to Alice\nFirst" } });
    fireEvent.keyDown(editor, { key: "Enter", shiftKey: true });
    expect(editItem).not.toHaveBeenCalled();
    fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(editItem).toHaveBeenCalledWith("td-1", "Reply to Alice\nFirst"));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "To-do text" })).toBeNull());

    useStore.setState({ sendKeyScheme: "mod-enter" });
    fingerTap(screen.getByRole("button", { name: "Edit" }));
    editor = screen.getByRole("textbox", { name: "To-do text" });
    fireEvent.change(editor, { target: { value: "Reply to Alice\nSecond" } });
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(editItem).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(editor, { key: "Enter", metaKey: true });
    await waitFor(() => expect(editItem).toHaveBeenLastCalledWith("td-1", "Reply to Alice\nSecond"));
  });

  it("shows the due date, orange on its day and flagged once overdue, and sets or clears it from the preview", async () => {
    const setItemDue = vi.fn(async (_itemId: string, due: string | null) => ({
      state: withItem(due ? { due } : {}, setItemDue.mock.calls.length + 5),
    }));
    renderLink({ loadState: async () => withItem({ due: "2020-01-02" }), setItemDue }, "[reply to Alice](todo:td-1)");
    fingerTap(screen.getByRole("link", { name: "reply to Alice" }));
    const due = await screen.findByTestId("todo-preview-due");
    expect(due.textContent).toMatch(/^Overdue /);
    expect(due.className).toContain("text-cc-error");

    // Date… opens the same date and time inputs as the To-dos page; Set saves and closes them.
    fingerTap(screen.getByRole("button", { name: "Date…" }));
    expect(screen.getByLabelText<HTMLInputElement>("Due date").value).toBe("2020-01-02");
    fireEvent.change(screen.getByLabelText("Due date"), { target: { value: "2099-05-01" } });
    fingerTap(screen.getByRole("button", { name: "Set" }));
    await waitFor(() => expect(screen.getByTestId("todo-preview-due").textContent).toMatch(/^Due /));
    expect(setItemDue).toHaveBeenLastCalledWith("td-1", "2099-05-01");
    expect(screen.getByTestId("todo-preview-due").className).not.toContain("text-cc-error");
    expect(screen.getByTestId("todo-preview-due").className).not.toContain("text-cc-due-today");
    expect(screen.queryByLabelText("Due date")).toBeNull();

    // One tap for the common days; a to-do due today reads orange. Clear removes the date.
    fingerTap(screen.getByRole("button", { name: "Today" }));
    await waitFor(() => expect(screen.getByTestId("todo-preview-due").textContent).toBe("Due Today"));
    expect(screen.getByTestId("todo-preview-due").className).toContain("text-cc-due-today");
    fingerTap(screen.getByRole("button", { name: "Tomorrow" }));
    await waitFor(() => expect(setItemDue).toHaveBeenCalledTimes(3));
    expect(setItemDue.mock.calls[2]![1]).toMatch(/^\d{4}-\d\d-\d\d$/);
    fingerTap(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(screen.queryByTestId("todo-preview-due")).toBeNull());
    expect(setItemDue).toHaveBeenLastCalledWith("td-1", null);
  });

  it("reports a missing to-do and closes on Escape or the backdrop", async () => {
    renderLink({ loadState: async () => todoState() }, "[an old to-do](todo:td-9)");
    const link = screen.getByRole("link", { name: "an old to-do" });

    fireEvent.click(link);
    await screen.findByText("To-do td-9 was not found.");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(link);
    fireEvent.click(await screen.findByTestId("todo-preview-backdrop"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
