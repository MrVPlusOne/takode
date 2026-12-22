import { create } from "zustand";
import { headingMatchesSection } from "../../shared/report-sections.js";
import { noteUiScroll } from "./ui-log-sink.js";

/**
 * A section link's request to show one section of a report (`artifact:<id>#<heading>`). The link
 * opens a surface showing the report (its reading panel in the conversation, the Library or the side
 * column) and leaves the request here; the surface scrolls to the section once the report is on
 * screen and clears it. Local UI state.
 */
interface ReportSectionRequestState {
  request: { artifactId: string; section: string; at: number } | null;
}

export const useReportSectionRequest = create<ReportSectionRequestState>(() => ({ request: null }));

/** How long an unhandled request stays: the surface it opened has loaded by then, or failed. */
const REQUEST_TTL_MS = 15_000;

export function requestReportSection(artifactId: string, section: string): void {
  useReportSectionRequest.setState({ request: { artifactId: artifactId.toLowerCase(), section, at: Date.now() } });
}

/**
 * The requested section for the report with this artifact ID (links may use a unique prefix of
 * it), or null when the request is for another report or too old.
 */
export function pendingSectionFor(
  request: ReportSectionRequestState["request"],
  artifactId: string | undefined,
): string | null {
  if (!request || !artifactId || Date.now() - request.at > REQUEST_TTL_MS) return null;
  return artifactId.toLowerCase().startsWith(request.artifactId) ? request.section : null;
}

export function clearReportSectionRequest(): void {
  useReportSectionRequest.setState({ request: null });
}

/**
 * Scrolls `container`'s heading named `section` to the top of its scroller. Returns false when the
 * report has no such heading; it then stays where it opened, at the top.
 */
export function scrollToReportSection(container: HTMLElement, section: string): boolean {
  const heading = [...container.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")].find((element) =>
    headingMatchesSection(element.textContent ?? "", section),
  );
  if (!heading) return false;
  const scroller = scrollParent(heading);
  if (scroller) noteUiScroll(scroller, "report-section");
  heading.style.scrollMarginTop = "12px";
  heading.scrollIntoView({ block: "start" });
  return true;
}

function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const { overflowY } = getComputedStyle(parent);
    if ((overflowY === "auto" || overflowY === "scroll") && parent.scrollHeight > parent.clientHeight) return parent;
  }
  return null;
}

/** A report shown in a conversation, which can open its reading panel at a section. */
interface ShownReport {
  artifactId: string;
  version: number;
  element: () => HTMLElement | null;
  openAt: (section: string) => void;
}

const shownReports = new Set<ShownReport>();

/** Called by a report card while it shows a Library report; returns the unregister function. */
export function registerShownReport(report: ShownReport): () => void {
  shownReports.add(report);
  return () => shownReports.delete(report);
}

/**
 * Opens a section link's report at its section in the conversation on screen, when that
 * conversation shows the report (the linked version, if the link names one). Returns false when it
 * doesn't, and the link opens the report elsewhere.
 */
export function openSectionInShownReport(target: { id: string; version?: number; section: string }): boolean {
  const id = target.id.toLowerCase();
  const shown = [...shownReports].filter((report) => {
    const element = report.element();
    return (
      report.artifactId.toLowerCase().startsWith(id) &&
      (target.version === undefined || report.version === target.version) &&
      !!element?.isConnected &&
      element.getClientRects().length > 0
    );
  });
  const report = shown.at(-1);
  if (!report) return false;
  report.openAt(target.section);
  return true;
}
