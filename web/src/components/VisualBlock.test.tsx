// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { visualSourceHash } from "../../shared/visual-block.js";
import { messageCopyForSlack } from "../utils/slack-copy.js";
import { clearVisualStillsForTest, keepVisualStill } from "../utils/visual-still-cache.js";
import { planVisual, VisualBlock } from "./VisualBlock.js";
import { ArtifactMarkersContext } from "./artifact-card-menu.js";

// The isolation probe needs a real browser; tests choose the answer.
let isolation: "isolated" | "shared" = "shared";
vi.mock("../utils/visual-isolation.js", () => ({
  detectVisualIsolation: () => Promise.resolve(isolation),
  visualModeOverride: () => null,
}));
// The page link's own encoding is tested in visual-page.test.ts.
vi.mock("../utils/visual-page.js", () => ({
  visualPageUrl: () => Promise.resolve("https://t.example/visual-page#encoded"),
}));

const KIT_VISUAL =
  'title: Two stages\nalt: Bake, then filter.\n---\n<div class="tk-flow"><div class="tk-box">Bake</div><div class="tk-box">Filter</div></div>';
const CHART_VISUAL =
  'title: Gains\nalt: T7 leads.\n---\n<script type="application/json" class="tk-chart">{"mark":"point"}</script>';

describe("planVisual", () => {
  it("runs scripted visuals live only where frames have their own process", () => {
    // Desktop Chrome isolates frames, so scripted visuals run live straight away.
    expect(planVisual({ isolation: "isolated", usesScripts: true, stopped: false, forced: false })).toBe("live");
    // iPhone: a visual's code would run in Takode's own process, where a hang freezes Takode, so
    // it never runs inside Takode; the server's still picture shows and Open runs it in its own tab.
    expect(planVisual({ isolation: "shared", usesScripts: true, stopped: false, forced: false })).toBe("still");
    // A visual that runs no code looks the same either way.
    expect(planVisual({ isolation: "shared", usesScripts: false, stopped: false, forced: false })).toBe("still");
  });

  it("shows a still picture once a visual was stopped on this device, until the user taps Run", () => {
    expect(planVisual({ isolation: "shared", usesScripts: true, stopped: true, forced: false })).toBe("still");
    expect(planVisual({ isolation: "isolated", usesScripts: true, stopped: true, forced: false })).toBe("still");
    expect(planVisual({ isolation: "shared", usesScripts: true, stopped: true, forced: true })).toBe("live");
  });
});

describe("VisualBlock", () => {
  beforeEach(() => {
    localStorage.clear();
    clearVisualStillsForTest();
    isolation = "shared";
    // jsdom has no layout; the server's drawing is requested for the column's width.
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 400 });
  });

  it("shows the title and a sandboxed frame without access to Takode's origin", async () => {
    render(<VisualBlock source={KIT_VISUAL} />);
    await act(async () => {});
    expect(screen.getByText("Two stages")).toBeTruthy();
    // The title row is select-none for its buttons; the title itself stays selectable for copying.
    expect(screen.getByText("Two stages").classList.contains("select-text")).toBe(true);
    const frame = await screen.findByTestId("visual-block-frame");
    // allow-scripts without allow-same-origin: an opaque origin that can't reach the app.
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("srcdoc")).toContain("tk-flow");
  });

  it("offers its Library entry and star in its More menu inside a message that saved it", async () => {
    // Visual cards in the feed star like the Library's; outside a message (the Library viewer,
    // read-only views) there is no marker and so no Library items.
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const marker = { id: "visual-1", kind: "visual" as const, title: "Two stages", version: 1, versionCount: 1 };
    const { rerender } = render(
      <ArtifactMarkersContext.Provider value={[marker]}>
        <VisualBlock source={KIT_VISUAL} />
      </ArtifactMarkersContext.Provider>,
    );
    await act(async () => {});
    fireEvent.click(screen.getByTestId("card-more-menu"));
    expect(screen.getByRole("button", { name: "Open in Library" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Star" }));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/artifacts/visual-1",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ starred: true }) }),
    );

    // The server refreshes the message with the star on its marker.
    rerender(
      <ArtifactMarkersContext.Provider value={[{ ...marker, starred: true }]}>
        <VisualBlock source={KIT_VISUAL} />
      </ArtifactMarkersContext.Provider>,
    );
    fireEvent.click(screen.getByTestId("card-more-menu"));
    expect(screen.getByRole("button", { name: "Unstar" })).toBeTruthy();

    rerender(<VisualBlock source={KIT_VISUAL} />);
    expect(screen.queryByRole("button", { name: /Star/ })).toBeNull();
    vi.unstubAllGlobals();
  });

  it("copies as its plain-text version, without its controls", async () => {
    const { container } = render(<VisualBlock source={KIT_VISUAL} />);
    await act(async () => {});
    const copy = messageCopyForSlack(container as HTMLElement);
    expect(copy.plain).toBe("Two stages: Bake, then filter.");
  });

  it("shows the caption muted under the visual, as real text that copies with it", async () => {
    const { container } = render(
      <VisualBlock source={KIT_VISUAL.replace("---", "caption: Figure 1. Bake first.\n---")} />,
    );
    await act(async () => {});
    const caption = screen.getByText("Figure 1. Bake first.");
    expect(caption.hasAttribute("data-visual-caption")).toBe(true);
    // Below the picture, not in the title row above it.
    expect(screen.getByTestId("visual-block-body").compareDocumentPosition(caption)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(messageCopyForSlack(container as HTMLElement).plain).toContain("Figure 1. Bake first.");
  });

  it("shows a visual stopped on this device as a still picture with Run, and runs it on Run", async () => {
    const hash = visualSourceHash(CHART_VISUAL);
    localStorage.setItem("takode:visual-failed-v2", JSON.stringify([{ hash, reason: "it slowed Takode down" }]));
    isolation = "isolated";
    const fetchMock = vi.fn(async () =>
      Response.json({ status: "ok", elementCount: 3, snapshotHtml: "<svg data-still></svg>" }),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<VisualBlock source={CHART_VISUAL} />);
    await act(async () => {});
    expect(screen.getByTestId("visual-block-stopped").textContent).toContain(
      "Stopped on this device because it slowed Takode down.",
    );
    // The still picture is the server's drawing, with scripts removed.
    expect((await screen.findByTestId("visual-block-frame")).getAttribute("srcdoc")).toContain("data-still");
    fireEvent.click(screen.getByText("Run"));
    await act(async () => {});
    expect(screen.queryByTestId("visual-block-stopped")).toBeNull();
    expect(localStorage.getItem("takode:visual-failed-v2")).toBe("[]");
    // The live frame loads over the still picture, which stays until the live one has drawn.
    await waitFor(() => expect(document.querySelector("iframe[data-live]")).not.toBeNull());
    expect(document.querySelector("iframe[data-live]")!.getAttribute("srcdoc")).toContain("vega-embed.min.js");
    expect(document.querySelector("iframe[data-still]")!.getAttribute("srcdoc")).toContain("data-still");
    vi.unstubAllGlobals();
  });

  it("shows a kept still at once under the live frame when a visual it already drew remounts", async () => {
    // Scrolling back to a visual (or reopening its message) must not show a blank while the live
    // frame reloads: the still kept from its first drawing shows immediately, without the server.
    isolation = "isolated";
    keepVisualStill(visualSourceHash(CHART_VISUAL), "light", "<svg data-kept-still><script>alert(1)</script></svg>");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<VisualBlock source={CHART_VISUAL} />);
    await act(async () => {});
    const still = document.querySelector("iframe[data-still]")!;
    expect(still.getAttribute("srcdoc")).toContain("data-kept-still");
    // Kept stills never carry scripts, even when the frame that posted one tried to.
    expect(still.getAttribute("srcdoc")).not.toContain("alert(1)");
    expect(document.querySelector("iframe[data-live]")!.getAttribute("srcdoc")).toContain("vega-embed.min.js");
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("shows an interactive visual as the server's still picture with Open where frames share Takode's process", async () => {
    // The iPhone case: the agent's scripts must never run inside Takode, where a tap that starts
    // an endless loop would freeze the app. Open runs the visual in its own tab instead of Run.
    const fetchMock = vi.fn(async () =>
      Response.json({ status: "ok", elementCount: 3, snapshotHtml: "<svg data-server-still></svg>" }),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<VisualBlock source={CHART_VISUAL} />);
    await act(async () => {});
    expect((await screen.findByTestId("visual-block-frame")).getAttribute("srcdoc")).toContain("data-server-still");
    const open = await screen.findByRole("link", { name: "Open" });
    expect(open.getAttribute("href")).toBe("https://t.example/visual-page#encoded");
    // A new tab without a handle back to Takode, so it can run in a process of its own.
    expect(open.getAttribute("target")).toBe("_blank");
    expect(open.getAttribute("rel")).toContain("noopener");
    expect(screen.queryByText("Run")).toBeNull();
    expect(document.querySelector("iframe[data-live]")).toBeNull();
    vi.unstubAllGlobals();
  });

  it("offers its own tab, not Run, when the server's check found a visual never finishes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ status: "timeout", elementCount: 0 })),
    );
    render(<VisualBlock source={CHART_VISUAL} />);
    await act(async () => {});
    const problem = await screen.findByTestId("visual-block-problem");
    expect(problem.textContent).toContain("never finished drawing when Takode checked it");
    // The plain-text version stands in for it; a hang in its own tab can't freeze Takode.
    expect(problem.textContent).toContain("T7 leads.");
    expect((await screen.findByRole("link", { name: "Open in its own tab" })).getAttribute("href")).toBe(
      "https://t.example/visual-page#encoded",
    );
    expect(screen.queryByText("Run anyway")).toBeNull();
    expect(screen.queryByTestId("visual-block-frame")).toBeNull();
    vi.unstubAllGlobals();
  });
});
