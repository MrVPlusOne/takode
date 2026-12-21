import { useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import { refreshTreeGroups } from "../session-list-hydration.js";
import { useStore } from "../store.js";
import type { TreeViewGroupData } from "../utils/tree-grouping.js";
import { StatusCountDots } from "./SessionItem.js";

/**
 * The Session Spaces menu's body: each space with its status and session count, and Edit, which
 * makes the list the place to manage them: rename, move up or down, delete (its sessions move to
 * Default), and New space. The Spaces view, which used to hold these, was retired (Jiayi, Dec 20:
 * hardly used); spaces still decide a session's memory space, so they stay manageable here. A single
 * session moves between spaces from its own menu (Move to).
 */
export function SessionSpacesEditor({
  spaces,
  statusOf,
}: {
  /** The panel's spaces with their sessions, for the counts. */
  spaces: readonly TreeViewGroupData[];
  statusOf: (space: TreeViewGroupData) => { running: number; permission: number; unread: number };
}) {
  const groups = useStore((state) => state.treeGroups);
  const assignments = useStore((state) => state.treeAssignments);
  const [editing, setEditing] = useState(false);
  const [focusId, setFocusId] = useState<string | null>(null);
  const byId = new Map(spaces.map((space) => [space.id, space]));
  const sessionCount = (space: TreeViewGroupData | undefined) =>
    space ? space.nodes.reduce((sum, node) => sum + 1 + node.workers.length, 0) : 0;

  const move = (index: number, by: -1 | 1) => {
    const next = [...groups];
    const [moved] = next.splice(index, 1);
    next.splice(index + by, 0, moved!);
    api
      .updateTreeGroups({
        groups: next.map(({ id, name }) => ({ id, name })),
        assignments: Object.fromEntries(assignments),
      })
      .catch((error) => console.warn("[session-spaces] failed to reorder:", error));
  };
  const create = async () => {
    const names = new Set(groups.map((group) => group.name));
    let n = 1;
    while (names.has(`Session Space ${n}`)) n++;
    try {
      const created = await api.createTreeGroup(`Session Space ${n}`);
      await refreshTreeGroups();
      setEditing(true);
      setFocusId(created.group.id);
    } catch (error) {
      console.warn("[session-spaces] failed to create a space:", error);
    }
  };

  return (
    <div className="w-60 py-1" data-testid="recent-spaces-status-breakdown" data-ui-list="session-spaces">
      <div className="flex items-center gap-2 px-2.5 pb-1 text-[10px] font-medium text-cc-muted">
        <span className="min-w-0 flex-1">Session Spaces</span>
        <button
          type="button"
          onClick={() => setEditing((on) => !on)}
          aria-pressed={editing}
          className="rounded px-1.5 py-0.5 text-[10px] text-cc-primary hover:bg-cc-hover cursor-pointer"
          data-testid="session-spaces-edit"
        >
          {editing ? "Done" : "Edit"}
        </button>
      </div>
      {groups.map((group, index) => {
        const space = byId.get(group.id);
        return editing ? (
          <EditableSpaceRow
            key={group.id}
            id={group.id}
            name={group.name}
            first={index === 0}
            last={index === groups.length - 1}
            autoFocus={focusId === group.id}
            onMove={(by) => move(index, by)}
          />
        ) : (
          <div
            key={group.id}
            className="px-2.5 py-1 flex items-center gap-2 text-[11px] text-cc-fg"
            data-ui-item={group.id}
          >
            <span className="min-w-0 flex-1 truncate">{group.name}</span>
            {space && <StatusCountDots counts={statusOf(space)} />}
            <span className="text-[10px] text-cc-muted/60 shrink-0">{sessionCount(space)}</span>
          </div>
        );
      })}
      <button
        type="button"
        onClick={() => void create()}
        className="mt-1 w-full border-t border-cc-border/60 px-2.5 pt-1.5 pb-1 flex items-center gap-1.5 text-left text-[11px] text-cc-muted hover:text-cc-fg cursor-pointer"
        data-testid="session-spaces-new"
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-3 w-3">
          <path d="M8 3.5v9M3.5 8h9" strokeLinecap="round" />
        </svg>
        New space
      </button>
    </div>
  );
}

/**
 * A space while editing: its name to rename (Default keeps its name and can't be deleted), up and
 * down, and delete, which asks once more because the space's sessions move to Default.
 */
function EditableSpaceRow({
  id,
  name,
  first,
  last,
  autoFocus,
  onMove,
}: {
  id: string;
  name: string;
  first: boolean;
  last: boolean;
  autoFocus: boolean;
  onMove: (by: -1 | 1) => void;
}) {
  const [draft, setDraft] = useState(name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const fixed = id === "default";
  useEffect(() => setDraft(name), [name]);
  useEffect(() => {
    if (!autoFocus) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [autoFocus]);
  const rename = () => {
    const trimmed = draft.trim();
    if (!trimmed || trimmed === name) return setDraft(name);
    api.renameTreeGroup(id, trimmed).catch((error) => console.warn("[session-spaces] failed to rename:", error));
  };
  const iconButton =
    "h-7 w-7 shrink-0 inline-flex items-center justify-center rounded-md text-cc-muted hover:bg-cc-hover hover:text-cc-fg disabled:opacity-30 disabled:hover:bg-transparent cursor-pointer disabled:cursor-default";
  return (
    <div className="px-1.5 py-0.5 flex items-center gap-1" data-ui-item={id}>
      {fixed ? (
        <span className="min-w-0 flex-1 truncate px-1 text-[11px] text-cc-fg">{name}</span>
      ) : (
        <input
          ref={inputRef}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={rename}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") {
              setDraft(name);
              event.currentTarget.blur();
            }
          }}
          maxLength={60}
          aria-label={`Name of ${name}`}
          className="min-w-0 flex-1 rounded border border-cc-border bg-cc-input-bg px-1.5 py-0.5 text-[11px] text-cc-fg outline-none focus:border-cc-primary/60"
          data-testid="session-spaces-name"
        />
      )}
      <button
        type="button"
        disabled={first}
        onClick={() => onMove(-1)}
        aria-label={`Move ${name} up`}
        className={iconButton}
        data-testid="session-spaces-up"
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" className="h-3.5 w-3.5">
          <path d="M4 10l4-4 4 4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <button
        type="button"
        disabled={last}
        onClick={() => onMove(1)}
        aria-label={`Move ${name} down`}
        className={iconButton}
        data-testid="session-spaces-down"
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" className="h-3.5 w-3.5">
          <path d="M4 6l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {!fixed &&
        (confirmDelete ? (
          <button
            type="button"
            onClick={() =>
              api.deleteTreeGroup(id).catch((error) => console.warn("[session-spaces] failed to delete:", error))
            }
            onBlur={() => setConfirmDelete(false)}
            title="Its sessions move to Default"
            className="h-7 shrink-0 rounded-md px-2 text-[11px] text-red-500 hover:bg-cc-hover cursor-pointer"
            data-testid="session-spaces-delete-confirm"
          >
            Delete?
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            aria-label={`Delete ${name}`}
            className={iconButton}
            data-testid="session-spaces-delete"
          >
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" className="h-3.5 w-3.5">
              <path d="M3 4.5h10M6.5 4.5V3h3v1.5M5 4.5l.5 8.5h5l.5-8.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        ))}
    </div>
  );
}
