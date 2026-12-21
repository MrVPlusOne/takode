// @vitest-environment jsdom
/**
 * The sessions panel's status button (beside "+ New") and its per-space breakdown. In the Threads
 * view it leaves out unread counts: they count sessions while that view's list counts threads, so a
 * leader with five unread threads showed "1" (Jiayi, Nov 23).
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({
  createTreeGroup: vi.fn(async (name: string) => ({ ok: true, group: { id: "new", name } })),
  renameTreeGroup: vi.fn(async () => ({ ok: true })),
  deleteTreeGroup: vi.fn(async () => ({ ok: true })),
  updateTreeGroups: vi.fn(async () => ({ ok: true })),
  getTreeGroups: vi.fn(async () => ({ groups: [], assignments: {}, nodeOrder: {} })),
}));
vi.mock("../api.js", () => ({ api }));
import { useStore } from "../store.js";
import type { TreeViewGroupData } from "../utils/tree-grouping.js";
import { RecentSpacesStatus } from "./RecentSessionList.js";

beforeEach(() => {
  // The menu lists the spaces in their saved order, as the store holds them.
  useStore.setState({
    treeGroups: [
      { id: "default", name: "Default" },
      { id: "takode", name: "TAKODE" },
      { id: "acme", name: "ACME" },
    ],
    treeAssignments: new Map([["s1", "acme"]]),
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function space(id: string, counts: { running: number; permission: number; unread: number }): TreeViewGroupData {
  return {
    id,
    name: id.toUpperCase(),
    nodes: [],
    runningCount: counts.running,
    permCount: counts.permission,
    unreadCount: counts.unread,
  };
}

const SPACES = [
  space("takode", { running: 1, permission: 0, unread: 2 }),
  space("acme", { running: 0, permission: 1, unread: 1 }),
];

/** A tap, as on a phone: the button toggles the breakdown on touch. */
function tap(element: HTMLElement) {
  fireEvent.pointerDown(element, { pointerType: "touch" });
  fireEvent.click(element);
}

describe("RecentSpacesStatus", () => {
  it("shows every status total and per-space count by default (Recent view)", () => {
    render(<RecentSpacesStatus spaces={SPACES} />);
    const status = screen.getByTestId("recent-spaces-status");
    expect(within(status).getByTestId("status-count-unread").textContent).toBe("3");
    tap(status);
    const breakdown = screen.getByTestId("recent-spaces-status-breakdown");
    expect(
      within(breakdown)
        .getAllByTestId("status-count-unread")
        .map((count) => count.textContent),
    ).toEqual(["2", "1"]);
  });

  it("leaves out unread counts but keeps running and questions when hideUnread is set (Threads view)", () => {
    render(<RecentSpacesStatus spaces={SPACES} hideUnread />);
    const status = screen.getByTestId("recent-spaces-status");
    expect(within(status).queryByTestId("status-count-unread")).toBeNull();
    expect(within(status).getByTestId("status-count-running").textContent).toBe("1");
    expect(within(status).getByTestId("status-count-permission").textContent).toBe("1");
    tap(status);
    const breakdown = screen.getByTestId("recent-spaces-status-breakdown");
    expect(within(breakdown).queryByTestId("status-count-unread")).toBeNull();
    expect(within(breakdown).getByTestId("status-count-permission").textContent).toBe("1");
  });
});

describe("Session Spaces menu", () => {
  // Jiayi (Dec 20) retired the Spaces view, which held the only controls for spaces; they moved to
  // this menu's Edit, since spaces still decide each session's memory space.
  function openEditor() {
    render(<RecentSpacesStatus spaces={SPACES} />);
    tap(screen.getByTestId("recent-spaces-status"));
    fireEvent.click(screen.getByTestId("session-spaces-edit"));
  }

  it("renames, reorders and, asked twice, deletes a space; Default keeps its name and stays", () => {
    openEditor();
    // Default has no name field and no delete; the others have both.
    expect(screen.getAllByTestId("session-spaces-name")).toHaveLength(2);
    expect(screen.getAllByTestId("session-spaces-delete")).toHaveLength(2);

    const takode = screen.getAllByTestId("session-spaces-name")[0]!;
    fireEvent.change(takode, { target: { value: "Takode work" } });
    fireEvent.blur(takode);
    expect(api.renameTreeGroup).toHaveBeenCalledWith("takode", "Takode work");

    // ACME moves above TAKODE, the assignments sent along unchanged.
    fireEvent.click(screen.getAllByTestId("session-spaces-up")[2]!);
    expect(api.updateTreeGroups).toHaveBeenCalledWith({
      groups: [
        { id: "default", name: "Default" },
        { id: "acme", name: "ACME" },
        { id: "takode", name: "TAKODE" },
      ],
      assignments: { s1: "acme" },
    });
    // The first can't move up, the last can't move down.
    expect((screen.getAllByTestId("session-spaces-up")[0] as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getAllByTestId("session-spaces-down")[2] as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getAllByTestId("session-spaces-delete")[1]!);
    expect(api.deleteTreeGroup).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("session-spaces-delete-confirm"));
    expect(api.deleteTreeGroup).toHaveBeenCalledWith("acme");
  });

  it("creates a space with the next free name and opens it for naming", async () => {
    useStore.setState({
      treeGroups: [
        { id: "default", name: "Default" },
        { id: "one", name: "Session Space 1" },
      ],
    });
    render(<RecentSpacesStatus spaces={SPACES} />);
    tap(screen.getByTestId("recent-spaces-status"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("session-spaces-new"));
    });
    expect(api.createTreeGroup).toHaveBeenCalledWith("Session Space 2");
    expect(screen.getByTestId("session-spaces-edit").textContent).toBe("Done");
  });

  it("stays open for a mouse once clicked, so the pointer can reach the menu", () => {
    render(<RecentSpacesStatus spaces={SPACES} />);
    const status = screen.getByTestId("recent-spaces-status");
    fireEvent.pointerEnter(status, { pointerType: "mouse" });
    fireEvent.pointerDown(status, { pointerType: "mouse" });
    fireEvent.click(status);
    fireEvent.pointerLeave(status, { pointerType: "mouse" });
    expect(screen.getByTestId("recent-spaces-status-breakdown")).toBeTruthy();
  });
});
