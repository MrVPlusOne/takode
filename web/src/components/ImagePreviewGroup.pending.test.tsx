// @vitest-environment jsdom

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Profiler, useLayoutEffect, useState } from "react";
import "@testing-library/jest-dom";
import { ImagePreviewGroup } from "./ImagePreviewGroup.js";
import type { ImagePreviewItem } from "./image-preview-utils.js";

/** The server's answer when asked why an image failed: its file isn't there. */
const fileGone = () =>
  vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => Response.json({ error: "File not found" }, { status: 404 }));

function makeImage(
  id: string,
  options: { expectedAttachment?: boolean; thumbnailUrl?: string; fullUrl?: string } = {},
): ImagePreviewItem {
  return {
    id,
    filename: `${id}.png`,
    thumbnailUrl: options.thumbnailUrl ?? `/thumb/${id}.png`,
    fullUrl: options.fullUrl ?? `/full/${id}.png`,
    ...(options.expectedAttachment === undefined ? { expectedAttachment: true } : options),
  };
}

function previewIds(group: HTMLElement): string[] {
  return Array.from(group.querySelectorAll<HTMLElement>("[data-image-preview-id]")).map(
    (element) => element.dataset.imagePreviewId ?? "",
  );
}

function thumbnailFor(group: HTMLElement, id: string): HTMLElement {
  const slot = group.querySelector<HTMLElement>(`[data-image-preview-id="${id}"]`);
  if (!slot) throw new Error(`Missing image preview slot for ${id}`);
  return within(slot).getByTestId("image-preview-thumbnail-image");
}

describe("ImagePreviewGroup pending attachments", () => {
  afterEach(() => vi.restoreAllMocks());

  it("shows one accessible placeholder per expected attachment and preserves source order through out-of-order loads", () => {
    // Producer-known attachment refs may reserve visible slots before their browser previews finish loading.
    const images = [makeImage("first"), makeImage("second"), makeImage("third")];
    render(<ImagePreviewGroup images={images} testId="pending-images" />);

    const group = screen.getByTestId("pending-images");
    expect(previewIds(group)).toEqual(["first", "second", "third"]);
    expect(within(group).getAllByTestId("image-preview-loading-placeholder")).toHaveLength(3);

    for (const image of images) {
      const placeholder = within(group).getByRole("button", { name: `Loading image ${image.filename}` });
      expect(placeholder).toBeDisabled();
      expect(placeholder).toHaveAttribute("aria-busy", "true");
      expect(placeholder).toHaveTextContent("Loading image");
    }

    fireEvent.load(thumbnailFor(group, "third"));
    expect(previewIds(group)).toEqual(["first", "second", "third"]);
    expect(within(group).getByRole("button", { name: "Open image third.png" })).toBeEnabled();
    expect(within(group).getAllByTestId("image-preview-loading-placeholder")).toHaveLength(2);

    fireEvent.load(thumbnailFor(group, "first"));
    expect(previewIds(group)).toEqual(["first", "second", "third"]);
    expect(within(group).getByRole("button", { name: "Open image first.png" })).toBeEnabled();
    expect(within(group).getByRole("button", { name: "Loading image second.png" })).toBeDisabled();
  });

  it("replaces a successful placeholder in the same slot without duplicate preload or thumbnail elements", () => {
    const image = makeImage("only");
    render(<ImagePreviewGroup images={[image]} testId="pending-images" />);

    const group = screen.getByTestId("pending-images");
    const pendingSlot = within(group).getByRole("button", { name: "Loading image only.png" });
    const thumbnail = thumbnailFor(group, "only");

    expect(screen.queryByTestId("image-preview-preload")).toBeNull();
    expect(within(group).getAllByTestId("image-preview-thumbnail-image")).toHaveLength(1);

    fireEvent.load(thumbnail);

    const readySlot = within(group).getByRole("button", { name: "Open image only.png" });
    expect(readySlot).toBe(pendingSlot);
    expect(readySlot).not.toHaveAttribute("aria-busy");
    expect(within(group).queryByTestId("image-preview-loading-placeholder")).toBeNull();
    expect(within(group).getAllByTestId("image-preview-thumbnail-image")).toHaveLength(1);
    expect(screen.queryByTestId("image-preview-preload")).toBeNull();
  });

  it("removes only a failed attachment slot and removes the group after every attachment fails", async () => {
    fileGone();
    const images = [makeImage("first"), makeImage("second"), makeImage("third")];
    render(<ImagePreviewGroup images={images} testId="pending-images" />);

    const group = screen.getByTestId("pending-images");
    const firstThumbnail = thumbnailFor(group, "first");
    const secondThumbnail = thumbnailFor(group, "second");
    const thirdThumbnail = thumbnailFor(group, "third");

    fireEvent.error(secondThumbnail);
    await waitFor(() => expect(previewIds(group)).toEqual(["first", "third"]));
    expect(within(group).queryByRole("button", { name: "Loading image second.png" })).toBeNull();
    expect(within(group).getAllByTestId("image-preview-loading-placeholder")).toHaveLength(2);

    fireEvent.error(firstThumbnail);
    await waitFor(() => expect(previewIds(group)).toEqual(["third"]));

    fireEvent.error(thirdThumbnail);
    await waitFor(() => expect(screen.queryByTestId("pending-images")).toBeNull());
    expect(screen.queryByTestId("image-preview-loading-placeholder")).toBeNull();
  });

  it("preserves loaded state for equivalent items and resets only an item whose thumbnail URL changes", () => {
    const first = makeImage("first");
    const second = makeImage("second");
    const { rerender } = render(<ImagePreviewGroup images={[first, second]} testId="pending-images" />);

    let group = screen.getByTestId("pending-images");
    fireEvent.load(thumbnailFor(group, "first"));
    fireEvent.load(thumbnailFor(group, "second"));
    expect(within(group).queryByTestId("image-preview-loading-placeholder")).toBeNull();

    rerender(<ImagePreviewGroup images={[{ ...first }, { ...second }]} testId="pending-images" />);
    group = screen.getByTestId("pending-images");
    expect(within(group).getByRole("button", { name: "Open image first.png" })).toBeEnabled();
    expect(within(group).getByRole("button", { name: "Open image second.png" })).toBeEnabled();
    expect(within(group).queryByTestId("image-preview-loading-placeholder")).toBeNull();

    const changedSecond = makeImage("second", { thumbnailUrl: "/thumb/second-v2.png" });
    rerender(<ImagePreviewGroup images={[{ ...first }, changedSecond]} testId="pending-images" />);
    group = screen.getByTestId("pending-images");

    expect(previewIds(group)).toEqual(["first", "second"]);
    expect(within(group).getByRole("button", { name: "Open image first.png" })).toBeEnabled();
    expect(within(group).getByRole("button", { name: "Loading image second.png" })).toBeDisabled();
    expect(within(group).getAllByTestId("image-preview-loading-placeholder")).toHaveLength(1);

    fireEvent.load(thumbnailFor(group, "second"));
    expect(within(group).getByRole("button", { name: "Open image second.png" })).toBeEnabled();
    expect(within(group).queryByTestId("image-preview-loading-placeholder")).toBeNull();
  });

  it("keeps speculative references hidden until load and silently omits failures", () => {
    // Text-discovered paths are speculative, so they must retain q-1289's silent missing-image behavior.
    const loadable = makeImage("loadable", { expectedAttachment: false });
    const missing = makeImage("missing", { expectedAttachment: false });
    render(<ImagePreviewGroup images={[loadable, missing]} testId="speculative-images" />);

    expect(screen.queryByTestId("speculative-images")).toBeNull();
    expect(screen.queryByTestId("image-preview-loading-placeholder")).toBeNull();
    expect(screen.queryByRole("button", { name: /Loading image/ })).toBeNull();

    const preloads = screen.getAllByTestId("image-preview-preload");
    expect(preloads).toHaveLength(2);
    fireEvent.error(preloads[1]!);
    expect(screen.queryByTestId("speculative-images")).toBeNull();

    fireEvent.load(preloads[0]!);
    const group = screen.getByTestId("speculative-images");
    expect(previewIds(group)).toEqual(["loadable"]);
    expect(within(group).getByRole("button", { name: "Open image loadable.png" })).toBeEnabled();
    expect(within(group).queryByText("missing.png")).toBeNull();
    expect(screen.queryByTestId("image-preview-loading-placeholder")).toBeNull();
  });

  it("loads an image by itself after a moment without connection, instead of calling it missing", async () => {
    // The reported case (Dec 23): the connection to the server dropped for a second just as the
    // thread opened, and the picture stayed "Image missing" although its file was there.
    vi.useFakeTimers();
    try {
      const connection = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
      render(<ImagePreviewGroup images={[{ ...makeImage("shot"), showWhenMissing: true }]} testId="shot-images" />);
      const group = screen.getByTestId("shot-images");
      const failed = thumbnailFor(group, "shot");
      fireEvent.error(failed);
      await vi.advanceTimersByTimeAsync(500);
      expect(within(group).getByRole("button", { name: "Loading image shot.png" })).toHaveAttribute(
        "aria-busy",
        "true",
      );

      connection.mockImplementation(async () => new Response("picture"));
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      const again = thumbnailFor(group, "shot");
      expect(again).not.toBe(failed);
      fireEvent.load(again);
      expect(within(group).getByRole("button", { name: "Open image shot.png" })).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("says what is wrong when the file is there but the server cannot show it", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({ error: "file is not a supported image type" }, { status: 400 }),
    );
    render(<ImagePreviewGroup images={[{ ...makeImage("odd"), showWhenMissing: true }]} testId="odd-images" />);
    fireEvent.error(thumbnailFor(screen.getByTestId("odd-images"), "odd"));
    const tile = await screen.findByRole("button", { name: "Image odd.png could not be loaded" });
    expect(tile).toHaveTextContent("Could not load");
    expect(tile).toHaveAttribute("title", "Could not load odd.png: file is not a supported image type");
  });

  it("keeps an image shown with Markdown image syntax as a missing tile when it cannot load", async () => {
    fileGone();
    // The author deliberately showed this image, so a file that cannot be fetched stays
    // visible as missing instead of vanishing, and cannot be opened.
    const intended = { ...makeImage("intended"), showWhenMissing: true };
    const other = makeImage("other");
    render(<ImagePreviewGroup images={[intended, other]} testId="intended-images" />);
    const group = screen.getByTestId("intended-images");
    expect(within(group).getByRole("button", { name: "Loading image intended.png" })).toBeDisabled();

    fireEvent.error(thumbnailFor(group, "intended"));
    fireEvent.error(thumbnailFor(group, "other"));

    await waitFor(() => expect(previewIds(group)).toEqual(["intended"]));
    const missing = within(group).getByRole("button", { name: "Missing image intended.png" });
    expect(missing).toBeDisabled();
    expect(missing).not.toHaveAttribute("aria-busy");
    expect(missing).toHaveAttribute("title", "Image not found: intended.png");
    expect(within(missing).getByTestId("image-preview-missing-placeholder")).toHaveTextContent("Image missing");
    expect(within(missing).queryByTestId("image-preview-thumbnail-image")).toBeNull();
  });

  it("shows a speculative image this browser already loaded at once when its group remounts", () => {
    // Opening a thread remounts its preview groups. Hiding an image that loaded
    // before until it reloads made the strip appear about a second late and
    // push every message below it down.
    const loadable = makeImage("loadable", { expectedAttachment: false });
    const first = render(<ImagePreviewGroup images={[loadable]} testId="speculative-images" />);
    fireEvent.load(screen.getByTestId("image-preview-preload"));
    first.unmount();

    const second = render(<ImagePreviewGroup images={[loadable]} testId="speculative-images" />);
    const group = screen.getByTestId("speculative-images");
    expect(previewIds(group)).toEqual(["loadable"]);
    expect(within(group).getByRole("button", { name: "Open image loadable.png" })).toBeEnabled();
    expect(screen.queryByTestId("image-preview-preload")).toBeNull();
    // It is cached, so it loads eagerly and decodes with the strip: a lazy,
    // async remount showed a blank tile on the iPhone until the image caught up.
    expect(thumbnailFor(group, "loadable")).toHaveAttribute("loading", "eager");
    expect(thumbnailFor(group, "loadable")).toHaveAttribute("decoding", "sync");

    // A remembered image that now fails is forgotten, so the next mount goes
    // back to the silent preload instead of reserving a strip for it.
    fireEvent.error(thumbnailFor(group, "loadable"));
    expect(screen.queryByTestId("speculative-images")).toBeNull();
    second.unmount();
    render(<ImagePreviewGroup images={[loadable]} testId="speculative-images" />);
    expect(screen.queryByTestId("speculative-images")).toBeNull();
    expect(screen.getByTestId("image-preview-preload")).toBeInTheDocument();
  });

  it("shows an origin-local preview immediately and falls back to the backend after a local error", () => {
    const onImageError = vi.fn();
    const image = makeImage("origin", {
      thumbnailUrl: "blob:origin",
      fullUrl: "blob:origin",
    });
    image.immediatelyAvailable = true;
    image.localImageId = "image-origin";
    image.fallback = { thumbnailUrl: "/thumb/origin.png", fullUrl: "/full/origin.png" };
    render(<ImagePreviewGroup images={[image]} testId="origin-image" onImageError={onImageError} />);

    const group = screen.getByTestId("origin-image");
    expect(within(group).getByRole("button", { name: "Open image origin.png" })).toBeEnabled();
    expect(within(group).queryByTestId("image-preview-loading-placeholder")).toBeNull();
    const localThumbnail = thumbnailFor(group, "origin");
    expect(localThumbnail).toHaveAttribute("src", "blob:origin");

    fireEvent.error(localThumbnail);

    expect(onImageError).toHaveBeenCalledWith(image);
    expect(within(group).getByRole("button", { name: "Loading image origin.png" })).toBeDisabled();
    expect(thumbnailFor(group, "origin")).toHaveAttribute("src", "/thumb/origin.png");
    fireEvent.load(thumbnailFor(group, "origin"));
    expect(within(group).getByRole("button", { name: "Open image origin.png" })).toBeEnabled();
  });

  it("keeps an opened local modal visible while its backend fallback loads", async () => {
    const image = makeImage("origin-modal", {
      thumbnailUrl: "blob:origin-modal",
      fullUrl: "blob:origin-modal",
    });
    image.immediatelyAvailable = true;
    image.localImageId = "image-origin-modal";
    image.fallback = { thumbnailUrl: "/thumb/origin-modal.png", fullUrl: "/full/origin-modal.png" };
    render(<ImagePreviewGroup images={[image]} testId="origin-modal-images" />);

    const group = screen.getByTestId("origin-modal-images");
    fireEvent.click(within(group).getByRole("button", { name: "Open image origin-modal.png" }));
    expect(screen.getByTestId("image-preview-modal-image")).toHaveAttribute("src", "blob:origin-modal");

    fireEvent.error(thumbnailFor(group, "origin-modal"));

    expect(screen.getByRole("dialog", { name: "Image preview: origin-modal.png" })).toBeVisible();
    await waitFor(() =>
      expect(screen.getByTestId("image-preview-modal-image")).toHaveAttribute("src", "/full/origin-modal.png"),
    );
    expect(within(group).getByRole("button", { name: "Loading image origin-modal.png" })).toBeDisabled();

    fireEvent.load(thumbnailFor(group, "origin-modal"));
    expect(screen.getByRole("dialog", { name: "Image preview: origin-modal.png" })).toBeVisible();
  });

  it("keeps pending and failed attachments out of modal navigation", async () => {
    fileGone();
    const images = [makeImage("ready-one"), makeImage("pending"), makeImage("failed"), makeImage("ready-two")];
    render(<ImagePreviewGroup images={images} testId="pending-images" />);

    const group = screen.getByTestId("pending-images");
    fireEvent.load(thumbnailFor(group, "ready-one"));
    fireEvent.error(thumbnailFor(group, "failed"));
    fireEvent.load(thumbnailFor(group, "ready-two"));
    await waitFor(() => expect(within(group).queryByRole("button", { name: /failed\.png/ })).toBeNull());

    fireEvent.click(within(group).getByRole("button", { name: "Open image ready-one.png" }));

    expect(screen.getByRole("dialog", { name: "Image preview: ready-one.png" })).toBeVisible();
    expect(screen.getByTestId("image-preview-modal-index")).toHaveTextContent("1 of 2");
    expect(within(group).getByRole("button", { name: "Loading image pending.png" })).toBeDisabled();
    expect(within(group).queryByRole("button", { name: /failed\.png/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Next image" }));
    expect(screen.getByRole("dialog", { name: "Image preview: ready-two.png" })).toBeVisible();
    expect(screen.getByTestId("image-preview-modal-index")).toHaveTextContent("2 of 2");
  });
  it("does not add a nested update when empty images rerender during layout work", () => {
    // The parent contributes the two expected commits. Reconciliation for an empty image list
    // must not dispatch a third, semantically empty state update into the same render chain.
    let commits = 0;

    function OneLayoutUpdate() {
      const [updated, setUpdated] = useState(false);
      useLayoutEffect(() => {
        if (!updated) setUpdated(true);
      }, [updated]);
      return <ImagePreviewGroup images={[]} testId="empty-images" />;
    }

    render(
      <Profiler id="empty-preview" onRender={() => commits++}>
        <OneLayoutUpdate />
      </Profiler>,
    );

    expect(commits).toBe(2);
  });

  it("does not add a nested update when an equivalent settled local image remains active", () => {
    const image = makeImage("settled-origin", {
      thumbnailUrl: "blob:settled-origin",
      fullUrl: "blob:settled-origin",
    });
    image.immediatelyAvailable = true;
    image.localImageId = "image-settled-origin";
    image.fallback = {
      thumbnailUrl: "/thumb/settled-origin.png",
      fullUrl: "/full/settled-origin.png",
    };
    let commits = 0;

    function OneLayoutUpdate({ armed, currentImage }: { armed: boolean; currentImage: ImagePreviewItem }) {
      const [updated, setUpdated] = useState(false);
      useLayoutEffect(() => {
        if (armed && !updated) setUpdated(true);
      }, [armed, updated]);
      return <ImagePreviewGroup images={[currentImage]} testId="settled-origin-image" />;
    }

    const view = render(
      <Profiler id="settled-preview" onRender={() => commits++}>
        <OneLayoutUpdate armed={false} currentImage={image} />
      </Profiler>,
    );
    fireEvent.load(thumbnailFor(screen.getByTestId("settled-origin-image"), image.id));

    commits = 0;
    view.rerender(
      <Profiler id="settled-preview" onRender={() => commits++}>
        <OneLayoutUpdate armed currentImage={{ ...image }} />
      </Profiler>,
    );

    expect(commits).toBe(2);
  });
});
