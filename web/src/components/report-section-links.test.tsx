// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api.js", () => ({ api: {} }));

import type { ArtifactDetail } from "../../shared/artifact-library.js";
import { MarkdownContent } from "./MarkdownContent.js";
import { ArtifactViewer } from "./library/ArtifactViewer.js";
import { requestReportSection, useReportSectionRequest } from "../utils/report-section-request.js";
import { useLibraryNav } from "../utils/library-nav.js";

/**
 * Section links (`artifact:<id>#<heading>`) to a report the conversation doesn't show: hovering or
 * tapping previews the section, and the Library viewer the link opens lands on it.
 */

const NOW = Date.now();
const MARKDOWN = [
  "# Codex Persistent mode",
  "",
  "Keeps one turn open for up to a day.",
  "",
  "## How it works",
  "",
  "The model alternates working stretches with sleeps against a clock.",
  "",
  "## Should Takode sessions use it?",
  "",
  "Not by default, and never for leaders.",
].join("\n");

const source = { sessionId: "s1", messageId: "m1", threadKey: "q-1", at: NOW };
const version = { n: 1, at: NOW, bytes: MARKDOWN.length, kept: true, source };
const ARTIFACT: ArtifactDetail = {
  id: "c0dec0de-1111",
  kind: "report",
  title: "Codex Persistent mode",
  space: "Takode",
  sessionId: "s1",
  threadKey: "q-1",
  createdAt: NOW,
  updatedAt: NOW,
  starred: false,
  versionCount: 1,
  latest: version,
  preview: "",
  versions: [version],
};

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (/^\/api\/artifacts\/c0dec0de[^/]*$/.test(url)) return new Response(JSON.stringify(ARTIFACT));
      if (url.startsWith("/api/artifacts/c0dec0de"))
        return new Response(JSON.stringify({ kind: "report", markdown: MARKDOWN }));
      return new Response(JSON.stringify({ topics: [], map: {} }));
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useReportSectionRequest.setState({ request: null });
});

describe("section links", () => {
  // The reader's place stays put: a section link previews its section where the reader is, and
  // only opening the report moves anywhere.
  it("preview the linked section on hover, with its text rendered", async () => {
    render(<MarkdownContent text={"[how it works](<artifact:c0dec0de#How it works>)"} />);
    fireEvent.pointerEnter(screen.getByRole("link", { name: /how it works/ }), { pointerType: "mouse" });
    const preview = await screen.findByTestId("report-section-preview");
    await waitFor(() =>
      expect(preview).toHaveTextContent("The model alternates working stretches with sleeps against a clock."),
    );
    expect(preview).toHaveTextContent("How it works");
    expect(preview).toHaveTextContent("Codex Persistent mode");
    expect(preview).not.toHaveTextContent("Not by default");
  });

  it("toggle the preview on a tap instead of leaving the reader's place, and open the report from it", async () => {
    render(<MarkdownContent text={"[should we](<artifact:c0dec0de#Should Takode sessions use it?>)"} />);
    const link = screen.getByRole("link", { name: /should we/ });
    // A tap: the press comes first, then the click (a touch sends no mouse hover).
    fireEvent.pointerDown(link, { pointerType: "touch" });
    fireEvent.click(link);
    const preview = await screen.findByTestId("report-section-preview");
    await waitFor(() => expect(preview).toHaveTextContent("Not by default, and never for leaders."));
    expect(useLibraryNav.getState().artifactId).toBeNull();

    fireEvent.pointerDown(link, { pointerType: "touch" });
    fireEvent.click(link);
    expect(screen.queryByTestId("report-section-preview")).toBeNull();

    fireEvent.pointerDown(link, { pointerType: "touch" });
    fireEvent.click(link);
    fireEvent.click(await screen.findByTestId("report-section-preview-open"));
    expect(useLibraryNav.getState().artifactId).toBe("c0dec0de");
    expect(useReportSectionRequest.getState().request).toMatchObject({ section: "Should Takode sessions use it?" });
    useLibraryNav.setState({ artifactId: null, version: null });
  });

  it("say so when the report has no such section", async () => {
    render(<MarkdownContent text={"[appendix](<artifact:c0dec0de#Appendix>)"} />);
    fireEvent.pointerEnter(screen.getByRole("link", { name: /appendix/ }), { pointerType: "mouse" });
    const preview = await screen.findByTestId("report-section-preview");
    await waitFor(() => expect(preview).toHaveTextContent("no section with that name"));
  });

  it("land the Library viewer on the requested section once the report is shown, then forget the request", async () => {
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    requestReportSection("c0dec0de", "should takode sessions use it?");
    render(<ArtifactViewer id="c0dec0de-1111" />);
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
    expect((scrollIntoView.mock.instances[0] as unknown as HTMLElement).textContent).toBe(
      "Should Takode sessions use it?",
    );
    expect(useReportSectionRequest.getState().request).toBeNull();
  });
});
