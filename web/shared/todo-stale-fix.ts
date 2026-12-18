import { deriveTodoMarkdown } from "./todo-markdown.js";
import type { TodoItem, TodoStaleFix } from "./todo-types.js";

/**
 * Whether undoing a stale fix would restore what it replaced: the to-do still shows the fix's
 * result. Once someone changed that part again, undoing would overwrite their change instead.
 */
export function canUndoTodoStaleFix(
  item: Pick<TodoItem, "markdown" | "due" | "status" | "archivedAt">,
  fix: TodoStaleFix,
): boolean {
  const change = fix.change;
  switch (change.kind) {
    case "edit":
      return item.markdown === change.after;
    case "due":
      return item.due === change.after;
    case "done":
      return item.status === "done";
    case "archive":
      return !!item.archivedAt;
  }
}

/** What a stale fix did, as a phrase after who made it: `reworded it (was "Send the DM")`. */
export function describeTodoStaleFix(fix: TodoStaleFix): string {
  const change = fix.change;
  switch (change.kind) {
    case "edit": {
      const before = deriveTodoMarkdown(change.before).titleMarkdown;
      return before === deriveTodoMarkdown(change.after).titleMarkdown
        ? "edited its details"
        : `reworded it (was "${before}")`;
    }
    case "due":
      if (!change.after) return `cleared its due date (was ${dueText(change.before)})`;
      if (!change.before) return `set its due date to ${dueText(change.after)}`;
      return `moved its due date from ${dueText(change.before)} to ${dueText(change.after)}`;
    case "done":
      return "marked it Done";
    case "archive":
      return "archived it";
  }
}

function dueText(due: string | undefined): string {
  return due?.replace("T", " ") ?? "none";
}
