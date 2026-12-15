import type { TodoItem } from "./todo-types.js";

/**
 * Due dates are wall-clock values, `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM` (the `<input type="date">` and
 * `datetime-local` formats), read in the viewer's local time zone. "Due Oct 20" stays Oct 20 wherever
 * the list is read, instead of shifting with the zone of whoever set it.
 */
const DUE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/;

/** Whether `value` is a well-formed due date with real calendar values. */
export function isValidTodoDue(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = DUE_PATTERN.exec(value);
  if (!match) return false;
  const [, year, month, day, hour, minute] = match.map(Number) as number[];
  const date = new Date(year!, month! - 1, day!);
  if (date.getFullYear() !== year || date.getMonth() !== month! - 1 || date.getDate() !== day) return false;
  return match[4] === undefined || (hour! <= 23 && minute! <= 59);
}

/**
 * The moment a to-do with this due date becomes overdue, in local time: the due time when it has one,
 * otherwise the start of the day after the due date (a to-do due today is not overdue until tomorrow).
 */
export function todoDueDeadline(due: string): number {
  const [datePart, timePart] = due.split("T");
  if (!timePart) return dueDay(datePart!, 1);
  const [hour, minute] = timePart.split(":").map(Number);
  return dueDay(datePart!, 0, hour, minute);
}

/**
 * How pressing a current Todo or Doing item's due date is: `overdue` once its deadline passes, `today`
 * from the start of its due day until then (a to-do due at 5 PM counts from the morning), otherwise
 * null. Done and archived items have none.
 */
export function todoDueUrgency(
  item: Pick<TodoItem, "due" | "status" | "archivedAt">,
  now = Date.now(),
): "overdue" | "today" | null {
  if (!item.due || item.status === "done" || item.archivedAt) return null;
  if (now >= todoDueDeadline(item.due)) return "overdue";
  return now >= dueDay(item.due.split("T")[0]!) ? "today" : null;
}

/** Only current Todo and Doing items can be overdue; Done and archived items never are. */
export function isTodoOverdue(item: Pick<TodoItem, "due" | "status" | "archivedAt">, now = Date.now()): boolean {
  return todoDueUrgency(item, now) === "overdue";
}

/** A local time on a `YYYY-MM-DD` date, `addDays` later; `Date` rolls month and year ends over. */
function dueDay(datePart: string, addDays = 0, hour = 0, minute = 0): number {
  const [year, month, day] = datePart.split("-").map(Number);
  return new Date(year!, month! - 1, day! + addDays, hour, minute).getTime();
}
