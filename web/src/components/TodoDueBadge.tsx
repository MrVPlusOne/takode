import { useTodoDueCounts } from "./todo-due-clock.js";

/**
 * How many current to-dos are overdue or due today, as a pill on the To-dos button's corner; nothing
 * when none are. Counting today's to-dos shows them before they slip past their day. The pill is red
 * when any is overdue and orange when they are only due today.
 */
export function TodoDueBadge() {
  const { overdue, today } = useTodoDueCounts();
  const count = overdue + today;
  if (!count) return null;
  const title = [overdue && `${overdue} overdue`, today && `${today} due today`].filter(Boolean).join(", ");
  return (
    <span
      data-testid="todo-due-badge"
      data-urgency={overdue ? "overdue" : "today"}
      title={title}
      className={`pointer-events-none absolute -right-1.5 -top-1.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-1 text-[10px] leading-none tabular-nums text-white ${overdue ? "bg-cc-error" : "bg-cc-due-today"}`}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}
