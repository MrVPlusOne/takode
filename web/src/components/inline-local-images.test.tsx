// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api.js", () => ({ api: {} }));
// Each picture asks the server for its file's version. By default that fails, as when the server
// cannot say, and the page's refresh key stands in; tests that need versions set them here.
const resolveFileLinkAction = vi.hoisted(() => vi.fn());
vi.mock("../api/file-link-actions.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/file-link-actions.js")>()),
  resolveFileLinkAction,
}));
beforeEach(() => {
  resolveFileLinkAction.mockReset();
  resolveFileLinkAction.mockRejectedValue(new Error("unavailable"));
});
// The real viewer downloads the image before showing it; these tests only check which image it opens.
vi.mock("./Lightbox.js", () => ({
  Lightbox: ({ src, alt }: { src: string; alt?: string }) => <img data-testid="viewer" src={src} alt={alt} />,
}));

import { MarkdownContent } from "./MarkdownContent.js";
import { InlineLocalImage, InlineLocalImagesContext, MessageSentAtContext } from "./inline-local-images.js";

/**
 * Topic pages show Markdown images with local paths inline, as chat shows them as thumbnails; the
 * image is read through the page's session (for a remote host's files), and its URL carries a
 * refresh key so a plot rewritten in place shows its current version. Elsewhere such an image
 * stays a link.
 */
describe("inline local images", () => {
  it("shows a local Markdown image inline on surfaces that ask for it", async () => {
    render(
      <InlineLocalImagesContext.Provider value={{ sessionId: "leader-1", refreshKey: "42" }}>
        <MarkdownContent text="![evals](/data/t7/evals.png)" />
      </InlineLocalImagesContext.Provider>,
    );
    const image = (await screen.findByTestId("viewable-image")).querySelector("img")!;
    const url = new URL(image.getAttribute("src")!, "http://x");
    expect(url.pathname).toBe("/api/fs/file-link/image");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      path: "/data/t7/evals.png",
      variant: "thumbnail",
      sessionId: "leader-1",
      v: "42",
    });
  });

  it("says when a picture was last redrawn, when the page knows", async () => {
    // A topic page passes each picture's modification time, so a plot rewritten in place says how
    // current it is.
    render(
      <InlineLocalImagesContext.Provider
        value={{
          sessionId: "leader-1",
          refreshKey: "42",
          modifiedAt: { "/data/t7/evals.png": Date.UTC(2026, 9, 30, 19, 20) },
        }}
      >
        <MarkdownContent text="![evals](/data/t7/evals.png) ![other](/data/t7/other.png)" />
      </InlineLocalImagesContext.Provider>,
    );
    const labels = await screen.findAllByTestId("inline-image-modified");
    expect(labels).toHaveLength(1);
    expect(labels[0]!.textContent).toMatch(/^Redrawn Oct 30/);
  });

  it("refreshes plots a Scribe embeds as server image URLs, like local paths", async () => {
    // Scribes write plots as the server's image URL for a local file. On a topic page that URL
    // must get the same thumbnail, session and refresh key as a local path, or a monitor's
    // rewritten plot shows only after a reload.
    const src = "/api/fs/file-link/image?path=%2Fdata%2Ft7%2Fevals.png&isRelative=0&variant=full";
    render(
      <InlineLocalImagesContext.Provider value={{ sessionId: "leader-1", refreshKey: "42" }}>
        <MarkdownContent text={`![evals](${src})`} />
      </InlineLocalImagesContext.Provider>,
    );
    // The page keeps the size the Scribe asked for (full keeps plots legible).
    const image = (await screen.findByTestId("viewable-image")).querySelector("img")!;
    expect(Object.fromEntries(new URL(image.getAttribute("src")!, "http://x").searchParams)).toMatchObject({
      path: "/data/t7/evals.png",
      isRelative: "0",
      variant: "full",
      sessionId: "leader-1",
      v: "42",
    });
    fireEvent.click(screen.getByTestId("viewable-image"));
    const full = new URL(screen.getByTestId("viewer").getAttribute("src")!, "http://x").searchParams;
    expect(Object.fromEntries(full)).toMatchObject({ path: "/data/t7/evals.png", variant: "full", v: "42" });
  });

  it("reads a server image URL through the session it names", async () => {
    const src = "/api/fs/file-link/image?path=plots%2Fa.png&isRelative=1&sessionId=worker-7&variant=full";
    render(
      <InlineLocalImagesContext.Provider value={{ sessionId: "leader-1", refreshKey: "42" }}>
        <MarkdownContent text={`![a](${src})`} />
      </InlineLocalImagesContext.Provider>,
    );
    const image = (await screen.findByTestId("viewable-image")).querySelector("img")!;
    expect(Object.fromEntries(new URL(image.getAttribute("src")!, "http://x").searchParams)).toMatchObject({
      path: "plots/a.png",
      isRelative: "1",
      sessionId: "worker-7",
    });
  });

  it("keeps it a link elsewhere", () => {
    render(<MarkdownContent text="![evals](/data/t7/evals.png)" />);
    expect(screen.queryByTestId("viewable-image")).toBeNull();
  });

  it("shows a Markdown file's local images at full size, relative ones beside the file", async () => {
    // Reports and slide decks are Markdown files (`fileBasePath`): their photos and plots are part
    // of the document, so they show as pictures read through the report's session, as in any
    // Markdown viewer, instead of as file links. A relative path names a file next to the report.
    render(
      <MarkdownContent
        text={"![print](/data/prints/benchy.jpg)\n\n![plot](plots/temps.png)\n\n[notes](notes.txt)"}
        sessionId="worker-3"
        fileBasePath="/data/reports/print-report.md"
        markdownFile
      />,
    );
    const sources = (await screen.findAllByTestId("viewable-image")).map((button) =>
      Object.fromEntries(new URL(button.querySelector("img")!.src, "http://x").searchParams),
    );
    expect(sources).toEqual([
      expect.objectContaining({
        path: "/data/prints/benchy.jpg",
        isRelative: "0",
        variant: "full",
        sessionId: "worker-3",
      }),
      expect.objectContaining({ path: "/data/reports/plots/temps.png", isRelative: "0", variant: "full" }),
    ]);
    // Only images change: a relative link to another file stays a link.
    expect(screen.getByText("notes")).toBeTruthy();
  });

  it("opens a local image full size in the image viewer on click", async () => {
    render(
      <InlineLocalImagesContext.Provider value={{ sessionId: "leader-1", refreshKey: "42" }}>
        <MarkdownContent text="![evals](/data/t7/evals.png)" />
      </InlineLocalImagesContext.Provider>,
    );
    fireEvent.click(await screen.findByTestId("viewable-image"));
    const full = screen.getByTestId("viewer");
    expect(new URL(full.getAttribute("src")!, "http://x").searchParams.get("variant")).toBe("full");
  });
});

/**
 * A browser keeps showing the picture it first loaded for a URL as long as the page is open, so a
 * figure an agent regenerates at the same path (a draft's attachment) showed its old content until
 * a reload. Local image URLs therefore name the file's version, asked for when the picture shows.
 */
describe("local image versions", () => {
  const file = (modifiedAt: number, size = 100) => ({ modifiedAt, size, exists: true, isImage: true });
  const shown = (sentAt?: number) => (
    <MessageSentAtContext.Provider value={sentAt}>
      <InlineLocalImage
        path="/figs/own-abstraction.png"
        isRelative={false}
        alt=""
        sessionId="worker-1"
        refreshKey=""
        fallback="link"
        onOpen={() => {}}
      />
    </MessageSentAtContext.Provider>
  );
  const shownVersion = async () =>
    new URL((await screen.findByTestId("viewable-image")).querySelector("img")!.src).searchParams.get("v");

  it("shows a file rewritten at the same path under a new URL when shown again", async () => {
    resolveFileLinkAction.mockResolvedValue(file(1_000));
    const first = render(shown());
    const before = await shownVersion();
    expect(resolveFileLinkAction).toHaveBeenCalledWith({
      path: "/figs/own-abstraction.png",
      isRelative: false,
      sessionId: "worker-1",
    });
    first.unmount();

    // The agent regenerates the figure; the card is shown again (a thread switch, a revision).
    resolveFileLinkAction.mockResolvedValue(file(2_000, 120));
    render(shown());
    const after = await shownVersion();
    expect(after).not.toBe(before);
  });

  it("shows nothing until the version is known, so the old picture never flashes", async () => {
    let answer!: (value: unknown) => void;
    resolveFileLinkAction.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    render(shown());
    expect(screen.queryByTestId("viewable-image")).toBeNull();
    await act(async () => answer(file(1_000)));
    expect(screen.getByTestId("viewable-image")).toBeTruthy();
  });

  it("says a picture was redrawn when its file changed after the message showing it", async () => {
    // The draft was sent at 1,500; the figure was regenerated at 2,000 without a new draft, so the
    // card shows a picture the draft did not have when it was written.
    resolveFileLinkAction.mockResolvedValue(file(2_000));
    render(shown(1_500));
    expect((await screen.findByTestId("inline-image-modified")).textContent).toMatch(/^Redrawn /);
  });

  it("says nothing when the file is as old as the message", async () => {
    resolveFileLinkAction.mockResolvedValue(file(1_000));
    render(shown(1_500));
    await screen.findByTestId("viewable-image");
    expect(screen.queryByTestId("inline-image-modified")).toBeNull();
  });
});

/**
 * Every image embedded in Markdown opens in the image viewer on click or tap, including URL images
 * such as the server image links Scribes write into topic pages, except an image inside a link,
 * which follows its link.
 */
describe("click-to-view Markdown images", () => {
  it("opens a URL image in the image viewer", () => {
    const src = "/api/fs/file-link/image?path=%2Fdata%2Fplot.png&isRelative=0&variant=full";
    render(<MarkdownContent text={`![T7 evals](${src})`} />);
    fireEvent.click(screen.getByTestId("viewable-image"));
    const full = screen.getByTestId("viewer");
    expect(full.getAttribute("src")).toBe(src);
    expect(full.getAttribute("alt")).toBe("T7 evals");
  });

  it("keeps the viewer open when the Markdown renders again", () => {
    // Markdown's components are recreated on every render, so the viewer must not live inside
    // them: a topic page re-rendered (a new context value) and closed it a moment after opening.
    const page = (refreshKey: string) => (
      <InlineLocalImagesContext.Provider value={{ sessionId: "leader-1", refreshKey }}>
        <MarkdownContent text="![T7 evals](https://example.com/evals.png)" />
      </InlineLocalImagesContext.Provider>
    );
    const { rerender } = render(page("1"));
    fireEvent.click(screen.getByTestId("viewable-image"));
    rerender(page("2"));
    expect(screen.getByTestId("viewer").getAttribute("src")).toBe("https://example.com/evals.png");
  });

  it("does not let the click reach a clickable surface around the Markdown", () => {
    const onSurfaceClick = vi.fn();
    render(
      <div onClick={onSurfaceClick}>
        <MarkdownContent text="![chart](https://example.com/chart.png)" />
      </div>,
    );
    fireEvent.click(screen.getByTestId("viewable-image"));
    expect(onSurfaceClick).not.toHaveBeenCalled();
    expect(screen.getByTestId("viewer")).toBeTruthy();
  });

  it("leaves an image inside a link to the link", () => {
    const { container } = render(
      <MarkdownContent text="[![build](https://example.com/badge.svg)](https://example.com/ci)" />,
    );
    expect(screen.queryByTestId("viewable-image")).toBeNull();
    expect(container.querySelector('a[href="https://example.com/ci"] img')).toBeTruthy();
  });
});
