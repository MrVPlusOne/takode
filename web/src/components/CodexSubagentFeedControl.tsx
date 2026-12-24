import { useStore } from "../store.js";

function subagentCountLabel(total: number, coverage: "complete" | "partial"): string {
  if (coverage === "partial") return total > 0 ? `${total}+` : "?";
  return String(total);
}

export function CodexSubagentFeedControl({ sessionId }: { sessionId: string }) {
  const session = useStore((state) => state.sessions.get(sessionId));
  const inspectorOpen = useStore((state) => state.codexSubagentInspector?.sessionId === sessionId);
  const openInspector = useStore((state) => state.openCodexSubagentInspector);
  const closeInspector = useStore((state) => state.closeCodexSubagentInspector);

  if (session?.backend_type !== "codex") return null;

  const snapshot = session.codex_native_subagents;
  // Coverage without a public child row is not an inspector destination. In
  // particular, restored/leader sessions can legitimately carry a partial
  // zero snapshot; rendering that as an unknown chip creates permanent noise.
  if (!snapshot || snapshot.children.length === 0) return null;

  const count = subagentCountLabel(snapshot.session.total, snapshot.coverage);
  const status =
    snapshot.session.activeCount > 0
      ? `${snapshot.session.activeCount} active`
      : snapshot.session.unresolvedCount > 0
        ? `${snapshot.session.unresolvedCount} unresolved`
        : "History";
  const coverage = `${snapshot.coverage} coverage`;

  return (
    <button
      type="button"
      onClick={() => (inspectorOpen ? closeInspector() : openInspector(sessionId))}
      className={`inline-flex h-5 shrink-0 cursor-pointer items-center gap-0.5 rounded-full border px-1.5 text-[10px] tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cc-primary/70 ${
        inspectorOpen
          ? "border-cc-primary/30 bg-cc-active text-cc-primary"
          : "border-cc-border/55 bg-cc-hover/20 text-cc-fg hover:bg-cc-hover"
      }`}
      title={`${count} Codex sub-agents: ${status.toLowerCase()}`}
      aria-label={`Codex subagents: ${count}. ${status}. ${coverage}. ${inspectorOpen ? "Close" : "Open"} inspector.`}
      aria-expanded={inspectorOpen}
      data-testid="feed-codex-subagents"
    >
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        className={`h-3 w-3 shrink-0 ${
          snapshot.session.activeCount
            ? "text-cc-success"
            : snapshot.session.unresolvedCount
              ? "text-cc-warning"
              : "text-cc-muted"
        }`}
        aria-hidden="true"
      >
        <circle cx="4" cy="4" r="1.5" />
        <circle cx="12" cy="8" r="1.5" />
        <circle cx="12" cy="13" r="1.5" />
        <path d="M5.5 4h1A2.5 2.5 0 019 6.5v4A2.5 2.5 0 0011.5 13M9 8h1.5" />
      </svg>
      {count}
    </button>
  );
}
