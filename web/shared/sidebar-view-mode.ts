/** The sessions panel's view: sessions by recency (labelled Sessions), or every leader's threads. */
export type SidebarViewMode = "recent" | "threads";

export function isSidebarViewMode(value: unknown): value is SidebarViewMode {
  return value === "recent" || value === "threads";
}

/**
 * A saved view as the panel shows it now. The retired Topics view (topic rows; topics became tags)
 * reads as Threads, which took its place; the retired Spaces view (Jiayi, Dec 20: hardly used) and
 * anything unknown read as the Sessions view.
 */
export function normalizeSidebarViewMode(value: unknown): SidebarViewMode {
  if (value === "topics") return "threads";
  return isSidebarViewMode(value) ? value : "recent";
}
