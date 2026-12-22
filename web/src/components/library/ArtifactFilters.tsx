import { useRef, useState } from "react";
import { useOutsidePress } from "../../hooks/useOutsidePress.js";

/**
 * The gallery's search and filters behind one button at the top right, so they take no room until
 * wanted: search and date. (Starred has its own toggle beside the button.) The button looks pressed while any filter is on, and a
 * line under the kind tabs says what is filtered.
 */

export const DATE_RANGES = [
  { value: "any", label: "Any time" },
  { value: "day", label: "Today" },
  { value: "week", label: "7 days" },
  { value: "month", label: "30 days" },
] as const;
export type DateRange = (typeof DATE_RANGES)[number]["value"];

export interface ArtifactFilters {
  query: string;
  dateRange: DateRange;
  starred: boolean;
}

export const EMPTY_FILTERS: ArtifactFilters = { query: "", dateRange: "any", starred: false };

export function filtersActive(filters: ArtifactFilters): boolean {
  return !!filters.query.trim() || filters.dateRange !== "any" || filters.starred;
}

export function sinceFor(range: DateRange): number | undefined {
  if (range === "any") return undefined;
  if (range === "day") {
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    return midnight.getTime();
  }
  return Date.now() - (range === "week" ? 7 : 30) * 24 * 3600_000;
}

export function ArtifactFilterButton({
  filters,
  onChange,
}: {
  filters: ArtifactFilters;
  onChange: (filters: ArtifactFilters) => void;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useOutsidePress([menuRef, buttonRef], () => setOpen(false), open);

  // Starred has its own toggle beside this button; the menu holds the rest.
  const active = filtersActive({ ...filters, starred: false });
  const update = (patch: Partial<ArtifactFilters>) => onChange({ ...filters, ...patch });
  return (
    <div className="relative shrink-0">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label="Search and filter"
        title="Search and filter"
        className={`flex h-[34px] items-center gap-1.5 rounded-lg border px-2.5 text-[13px] ${
          active || open
            ? "border-cc-primary/50 bg-cc-primary/10 text-cc-fg"
            : "border-cc-border bg-cc-card text-cc-muted hover:text-cc-fg"
        }`}
        data-testid="library-filter-button"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          className="h-4 w-4"
          aria-hidden="true"
        >
          <circle cx="11" cy="11" r="6.5" />
          <path d="M16 16l4.5 4.5" strokeLinecap="round" />
        </svg>
        <span className="hidden sm:inline">Filter</span>
      </button>
      {open && (
        <div
          ref={menuRef}
          className="absolute right-0 top-full z-30 mt-1.5 w-[min(340px,calc(100vw-1.5rem))] space-y-3 rounded-xl border border-cc-border bg-cc-card p-3 shadow-xl"
          data-testid="library-filter-menu"
        >
          <input
            type="text"
            inputMode="search"
            value={filters.query}
            onChange={(event) => update({ query: event.target.value })}
            onKeyDown={(event) => event.key === "Enter" && setOpen(false)}
            placeholder="Search titles and text"
            aria-label="Search artifacts"
            className="w-full rounded-lg border border-cc-border bg-cc-bg px-3 py-2 text-base text-cc-fg outline-none placeholder:text-cc-muted focus:border-cc-primary/60 md:text-sm"
          />
          <div>
            <div className="mb-1 text-[11px] uppercase tracking-wide text-cc-muted">Changed</div>
            <div className="grid grid-cols-4 overflow-hidden rounded-lg border border-cc-border text-[12.5px]">
              {DATE_RANGES.map((range) => (
                <button
                  key={range.value}
                  type="button"
                  aria-pressed={filters.dateRange === range.value}
                  onClick={() => update({ dateRange: range.value })}
                  className={`py-1.5 ${filters.dateRange === range.value ? "bg-cc-active text-cc-fg" : "text-cc-muted hover:text-cc-fg"}`}
                >
                  {range.label}
                </button>
              ))}
            </div>
          </div>
          {active && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => onChange({ ...EMPTY_FILTERS, starred: filters.starred })}
                className="text-[13px] text-cc-primary hover:underline"
              >
                Clear all
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
