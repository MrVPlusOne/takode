/** What looks like a search field and opens Universal Search, which holds the real one. */
export function SearchBoxButton({
  label,
  ariaLabel,
  title,
  tall = false,
  onClick,
  testId,
}: {
  label: string;
  ariaLabel?: string;
  title?: string;
  /** Even with a phone's buttons beside it, an easy row for the thumb. */
  tall?: boolean;
  onClick: () => void;
  testId: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={ariaLabel}
      title={title}
      data-testid={testId}
      className={`flex ${tall ? "h-9" : "h-8"} w-full items-center gap-2 rounded-lg border border-cc-border bg-cc-input-bg px-2.5 text-[12px] text-cc-muted transition-colors hover:border-cc-primary/40 hover:text-cc-fg cursor-pointer`}
    >
      <svg viewBox="0 0 16 16" fill="currentColor" className="h-3.5 w-3.5 shrink-0" aria-hidden="true">
        <path d="M11.742 10.344a6.5 6.5 0 10-1.397 1.398h-.001l3.85 3.85a1 1 0 001.415-1.414l-3.85-3.85-.017.016zm-5.442.156a5 5 0 110-10 5 5 0 010 10z" />
      </svg>
      <span className="truncate">{label}</span>
    </button>
  );
}
