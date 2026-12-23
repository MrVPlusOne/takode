import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, Ref } from "react";
import { createPortal } from "./conversation-portal.js";
import { SECONDARY_VIEWER_LAYER_CLASS, useSecondaryViewTarget } from "../utils/secondary-view.js";
import { isLocalImagePreviewUrlRevoked, retainLocalImagePreviewUrls } from "../local-image-previews.js";
import type { ImagePreviewItem } from "./image-preview-utils.js";
import { RetryingImage } from "./RetryingImage.js";
import { ZoomableImage } from "./ZoomableImage.js";
import type { ImageProblem } from "../utils/image-recovery.js";
import { canWriteClipboardImage, writeClipboardText } from "../utils/copy-utils.js";
import { CopyImageButton } from "./CopyImageButton.js";
import { SaveFileButton } from "./SaveFileButton.js";
import type { SaveableFile } from "../api/file-link-actions.js";
import { formatImageDownload, useImageDownload } from "../hooks/use-image-download.js";
import { StarIcon } from "./ArtifactInline.js";
import { useFigureMarker } from "./artifact-card-menu.js";
import { artifactApi } from "../api/artifacts.js";
import type { ArtifactMessageMarker } from "../../shared/artifact-library.js";
import {
  forgetThumbnailLoaded,
  rememberThumbnailLoaded,
  wasThumbnailLoaded,
} from "../utils/image-thumbnail-load-memory.js";

export interface ImagePreviewGroupHandle {
  /** Opens the image with this preview ID; false when the group cannot show it (absent or failed). */
  openImage: (id: string) => boolean;
}

interface ImagePreviewGroupProps {
  ref?: Ref<ImagePreviewGroupHandle>;
  images: ImagePreviewItem[];
  className?: string;
  testId?: string;
  onOpenImage?: (image: ImagePreviewItem) => void;
  onImageSettled?: (image: ImagePreviewItem) => void;
  onImageError?: (image: ImagePreviewItem) => void;
  localPreviewSessionId?: string;
  onLocalPreviewReleased?: (previewUrls: string[]) => void;
  size?: "standard" | "small" | "message";
}

export function ImagePreviewGroup({
  ref,
  images,
  className = "",
  testId = "image-preview-group",
  onOpenImage,
  onImageSettled,
  onImageError,
  localPreviewSessionId,
  onLocalPreviewReleased,
  size = "standard",
}: ImagePreviewGroupProps) {
  const [loadedUrls, setLoadedUrls] = useState<Map<string, string>>(() => new Map());
  const [failures, setFailures] = useState<Map<string, ImageProblem & { url: string }>>(() => new Map());
  const [fallbackFromUrls, setFallbackFromUrls] = useState<Map<string, string>>(() => new Map());
  const [settledLocalImages, setSettledLocalImages] = useState<Map<string, ImagePreviewItem>>(() => new Map());
  const settledLocalUrlsRef = useRef<Set<string>>(new Set());
  const retainedLocalPreviewOwnerRef = useRef<ReturnType<typeof retainLocalImagePreviewUrls> | null>(null);
  const onImageSettledRef = useRef(onImageSettled);
  const onLocalPreviewReleasedRef = useRef(onLocalPreviewReleased);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  onImageSettledRef.current = onImageSettled;
  onLocalPreviewReleasedRef.current = onLocalPreviewReleased;

  useEffect(() => {
    if (settledLocalImages.size === 0) return;
    const activeImagesById = new Map(images.map((image) => [image.id, image]));
    const isStillActive = (id: string, image: ImagePreviewItem) => {
      const active = activeImagesById.get(id);
      return (
        active !== undefined &&
        (!active.localImageId ||
          active.thumbnailUrl === image.thumbnailUrl ||
          active.thumbnailUrl === image.fallback?.thumbnailUrl)
      );
    };
    if ([...settledLocalImages].every(([id, image]) => isStillActive(id, image))) return;

    setSettledLocalImages((current) => {
      let changed = false;
      const next = new Map(current);
      for (const [id, image] of current) {
        if (isStillActive(id, image)) continue;
        changed = true;
        next.delete(id);
        settledLocalUrlsRef.current.delete(image.thumbnailUrl);
      }
      return changed ? next : current;
    });
  }, [images, settledLocalImages]);

  const activeImages = useMemo(
    () =>
      images.map((image) => {
        const settled = settledLocalImages.get(image.id);
        if (settled && (!image.localImageId || image.thumbnailUrl === settled.fallback?.thumbnailUrl)) {
          return settled;
        }
        if (!image.fallback || fallbackFromUrls.get(image.id) !== image.thumbnailUrl) return image;
        return serverCopyOf(image, image.fallback);
      }),
    [fallbackFromUrls, images, settledLocalImages],
  );
  const retainedLocalPreviews = useMemo(() => {
    const byUrl = new Map<string, ImagePreviewItem>();
    // Settled insertion order keeps the retained key stable as shared local descriptors retire.
    for (const image of [...settledLocalImages.values(), ...images]) {
      if (image.localImageId && image.thumbnailUrl.startsWith("blob:")) byUrl.set(image.thumbnailUrl, image);
    }
    return { byUrl, urls: [...byUrl.keys()] };
  }, [images, settledLocalImages]);
  const retainedLocalPreviewKey = retainedLocalPreviews.urls.join("\u0000");

  useLayoutEffect(() => {
    if (!localPreviewSessionId || retainedLocalPreviews.urls.length === 0) return;
    const retainedImagesByUrl = retainedLocalPreviews.byUrl;
    const owner = retainLocalImagePreviewUrls(localPreviewSessionId, retainedLocalPreviews.urls, {
      onAllSettled: (settledUrls) => {
        for (const url of settledUrls) {
          const image = retainedImagesByUrl.get(url);
          if (image) onImageSettledRef.current?.(image);
        }
      },
      onUnused: (unusedUrls) => onLocalPreviewReleasedRef.current?.(unusedUrls),
    });
    retainedLocalPreviewOwnerRef.current = owner;
    for (const url of retainedLocalPreviews.urls) {
      if (settledLocalUrlsRef.current.has(url)) owner.markSettled(url);
    }
    return () => {
      if (retainedLocalPreviewOwnerRef.current === owner) retainedLocalPreviewOwnerRef.current = null;
      owner.release();
    };
  }, [localPreviewSessionId, retainedLocalPreviewKey]);

  const problemOf = (image: ImagePreviewItem): ImageProblem | null => {
    const failure = failures.get(image.id);
    return failure?.url === image.thumbnailUrl ? failure : null;
  };
  const isFailed = (image: ImagePreviewItem) => problemOf(image) !== null;
  // An image this browser loaded before shows at once, so reopening a thread
  // does not hide it and then push the messages below it down.
  const isLoaded = (image: ImagePreviewItem) =>
    image.immediatelyAvailable === true ||
    loadedUrls.get(image.id) === image.thumbnailUrl ||
    (!isFailed(image) && wasThumbnailLoaded(image.thumbnailUrl));

  const markLoaded = (image: ImagePreviewItem, originalImage: ImagePreviewItem = image) => {
    rememberThumbnailLoaded(image.thumbnailUrl);
    setLoadedUrls((current) => {
      if (current.get(image.id) === image.thumbnailUrl) return current;
      const next = new Map(current);
      next.set(image.id, image.thumbnailUrl);
      return next;
    });
    setFailures((current) => {
      if (current.get(image.id)?.url !== image.thumbnailUrl) return current;
      const next = new Map(current);
      next.delete(image.id);
      return next;
    });

    if (originalImage.localImageId && originalImage.fallback && image.thumbnailUrl === originalImage.thumbnailUrl) {
      const wasSettled = settledLocalUrlsRef.current.has(originalImage.thumbnailUrl);
      if (!wasSettled) {
        settledLocalUrlsRef.current.add(originalImage.thumbnailUrl);
        setSettledLocalImages((current) => new Map(current).set(originalImage.id, originalImage));
      }
      if (originalImage.thumbnailUrl.startsWith("blob:")) {
        retainedLocalPreviewOwnerRef.current?.markSettled(originalImage.thumbnailUrl);
      } else if (!wasSettled) {
        onImageSettledRef.current?.(originalImage);
      }
    }
  };

  const markNotLoaded = (image: ImagePreviewItem) => {
    forgetThumbnailLoaded(image.thumbnailUrl);
    // Always a new map: an image shown because this browser remembered it has no entry here.
    setLoadedUrls((current) => {
      const next = new Map(current);
      if (next.get(image.id) === image.thumbnailUrl) next.delete(image.id);
      return next;
    });
  };

  const markFailed = (image: ImagePreviewItem, problem: ImageProblem, originalImage: ImagePreviewItem = image) => {
    forgetThumbnailLoaded(image.thumbnailUrl);
    const localImage = originalImage.localImageId && originalImage.fallback ? originalImage : image;
    if (localImage.localImageId && localImage.fallback && image.thumbnailUrl === localImage.thumbnailUrl) {
      settledLocalUrlsRef.current.delete(localImage.thumbnailUrl);
      setSettledLocalImages((current) => {
        if (!current.has(localImage.id)) return current;
        const next = new Map(current);
        next.delete(localImage.id);
        return next;
      });
      setFallbackFromUrls((current) => {
        if (current.get(localImage.id) === localImage.thumbnailUrl) return current;
        const next = new Map(current);
        next.set(localImage.id, localImage.thumbnailUrl);
        return next;
      });
      setLoadedUrls((current) => {
        if (!current.has(localImage.id)) return current;
        const next = new Map(current);
        next.delete(localImage.id);
        return next;
      });
      setFailures((current) => {
        if (!current.has(localImage.id)) return current;
        const next = new Map(current);
        next.delete(localImage.id);
        return next;
      });
      onImageError?.(localImage);
      return;
    }
    setFailures((current) => new Map(current).set(image.id, { ...problem, url: image.thumbnailUrl }));
    markNotLoaded(image);
    onImageError?.(originalImage);
  };

  // An image the author asked to show stays visible with what is wrong; any other failure leaves.
  const renderedImages = activeImages.filter(
    (image) =>
      (!isFailed(image) || image.showWhenMissing === true) && (isLoaded(image) || image.expectedAttachment === true),
  );
  const selectedImage = selectedId
    ? (activeImages.find((image) => image.id === selectedId && !isFailed(image)) ?? null)
    : null;
  // A thumbnail keeps showing its decoded local preview after the preview's URL is revoked
  // (a kept chat that was hidden), but a viewer would load that URL afresh and show it broken.
  const viewable = (image: ImagePreviewItem) =>
    image.fallback && isLocalImagePreviewUrlRevoked(image.fullUrl) ? serverCopyOf(image, image.fallback) : image;
  const modalImages = selectedImage
    ? activeImages.filter((image) => image.id === selectedId || (isLoaded(image) && !isFailed(image))).map(viewable)
    : [];
  const selectedIndex = selectedImage ? modalImages.findIndex((image) => image.id === selectedImage.id) : -1;

  useEffect(() => {
    if (selectedId && !selectedImage) setSelectedId(null);
  }, [selectedId, selectedImage]);

  const openImage = (image: ImagePreviewItem) => {
    if (onOpenImage) onOpenImage(viewable(image));
    else setSelectedId(image.id);
  };

  useImperativeHandle(ref, () => ({
    openImage: (id) => {
      const image = activeImages.find((candidate) => candidate.id === id);
      if (!image || isFailed(image)) return false;
      openImage(image);
      return true;
    },
  }));

  if (images.length === 0) return null;
  const slotSizeClassName =
    size === "small" ? "h-12 w-12" : size === "message" ? "h-24 w-24 sm:h-28 sm:w-28" : "h-16 w-24";
  const imageFitClassName = size === "message" ? "object-contain" : "object-cover";

  return (
    <>
      <div className="hidden" aria-hidden="true">
        {activeImages
          .filter((image) => image.thumbnailUrl && !image.expectedAttachment && !isFailed(image) && !isLoaded(image))
          .map((image) => (
            <RetryingImage
              key={`${image.id}:${image.thumbnailUrl}`}
              src={image.thumbnailUrl}
              alt=""
              onLoad={() => markLoaded(image)}
              onError={(problem) => markFailed(image, problem)}
              data-testid="image-preview-preload"
            />
          ))}
      </div>
      {renderedImages.length > 0 && (
        <div
          className={`mt-2 flex max-w-full gap-2 overflow-x-auto overflow-y-hidden pb-1 ${className}`}
          data-testid={testId}
        >
          {renderedImages.map((image) => {
            const problem = problemOf(image);
            const loaded = !problem && isLoaded(image);
            const originalImage = images.find((candidate) => candidate.id === image.id) ?? image;
            const label = problem
              ? problem.missing
                ? `Missing image ${image.filename}`
                : `Image ${image.filename} could not be loaded`
              : loaded
                ? `Open image ${image.filename}`
                : `Loading image ${image.filename}`;
            return (
              <button
                key={image.id}
                type="button"
                className={`group relative ${slotSizeClassName} shrink-0 overflow-hidden rounded-md border border-cc-border bg-cc-code-bg/50 transition-colors enabled:hover:border-cc-primary/60 enabled:hover:bg-cc-hover enabled:focus:outline-none enabled:focus:ring-2 enabled:focus:ring-cc-primary/40 disabled:cursor-default`}
                onClick={() => openImage(image)}
                title={problemTitle(problem, image.title ?? image.filename)}
                aria-label={label}
                aria-busy={loaded || problem ? undefined : true}
                disabled={!loaded}
                data-image-preview-id={image.id}
              >
                {image.thumbnailUrl && !problem ? (
                  <RetryingImage
                    src={image.thumbnailUrl}
                    alt=""
                    className={`h-full w-full ${imageFitClassName} transition-opacity ${
                      loaded ? "opacity-100 group-hover:opacity-90" : "opacity-0"
                    }`}
                    draggable={false}
                    // A thumbnail this browser already loaded is in its cache, so a
                    // remounted strip (a turn collapsing on Ready, a thread reopening)
                    // paints it with the surrounding content instead of a blank tile.
                    loading={loaded ? "eager" : "lazy"}
                    decoding={loaded ? "sync" : "async"}
                    onLoad={() => markLoaded(image, originalImage)}
                    onRetry={() => markNotLoaded(image)}
                    onError={(failure) => markFailed(image, failure, originalImage)}
                    data-testid="image-preview-thumbnail-image"
                  />
                ) : null}
                {problem ? (
                  <ImageProblemPlaceholder missing={problem.missing} compact={size === "small"} />
                ) : (
                  !loaded && <ImageLoadingPlaceholder compact={size === "small"} />
                )}
              </button>
            );
          })}
        </div>
      )}
      {selectedImage && !onOpenImage && (
        <ImagePreviewModal
          images={modalImages}
          selectedIndex={selectedIndex}
          onSelect={(image) => setSelectedId(image.id)}
          onClose={() => setSelectedId(null)}
        />
      )}
    </>
  );
}

/** The attachment as the server holds it, for a local preview that failed or is gone. */
function serverCopyOf(image: ImagePreviewItem, fallback: NonNullable<ImagePreviewItem["fallback"]>): ImagePreviewItem {
  return {
    ...image,
    thumbnailUrl: fallback.thumbnailUrl,
    fullUrl: fallback.fullUrl,
    immediatelyAvailable: false,
    fallback: undefined,
  };
}

function ImageLoadingPlaceholder({ compact }: { compact: boolean }) {
  return (
    <span
      className={`absolute inset-0 flex flex-col items-center justify-center bg-cc-code-bg/80 px-1 text-center leading-tight text-cc-muted ${
        compact ? "gap-0.5 text-[8px]" : "gap-1 text-[10px]"
      }`}
      data-testid="image-preview-loading-placeholder"
    >
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        className={compact ? "h-3 w-3" : "h-4 w-4"}
        aria-hidden="true"
      >
        <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="1.75" />
        <circle cx="5.25" cy="6" r="1" />
        <path d="M3.75 11l2.75-2.75 2 2 1.5-1.5 2.25 2.25" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span>{compact ? "Loading" : "Loading image"}</span>
    </span>
  );
}

function problemTitle(problem: ImageProblem | null, name: string): string {
  if (!problem) return name;
  return problem.missing ? `Image not found: ${name}` : `Could not load ${name}: ${problem.reason}`;
}

function ImageProblemPlaceholder({ missing, compact }: { missing: boolean; compact: boolean }) {
  return (
    <span
      className={`absolute inset-0 flex flex-col items-center justify-center bg-cc-code-bg/80 px-1 text-center leading-tight text-cc-muted ${
        compact ? "gap-0.5 text-[8px]" : "gap-1 text-[10px]"
      }`}
      data-testid="image-preview-missing-placeholder"
    >
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        className={compact ? "h-3 w-3" : "h-4 w-4"}
        aria-hidden="true"
      >
        <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="1.75" />
        <circle cx="5.25" cy="6" r="1" />
        <path d="M3.75 11l2.75-2.75 2 2" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M2 14L14 2" strokeLinecap="round" />
      </svg>
      <span>{missing ? (compact ? "Missing" : "Image missing") : compact ? "Failed" : "Could not load"}</span>
    </span>
  );
}

function ImagePreviewModal({
  images,
  selectedIndex,
  onSelect,
  onClose,
}: {
  images: ImagePreviewItem[];
  selectedIndex: number;
  onSelect: (image: ImagePreviewItem) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const image = images[selectedIndex];
  // Wide screens show the image in the secondary view, over the app's right side.
  const dockTarget = useSecondaryViewTarget(true, onClose, "media");
  const docked = dockTarget !== null;
  const canNavigate = images.length > 1;
  const download = useImageDownload(image?.fullUrl ?? "");
  const sizeLabel = formatImageDownload(download);
  // An image the message saved to the Library as a figure can be starred here, as in the Library.
  const figure = useFigureMarker(image?.sourcePath);

  const selectOffset = useCallback(
    (offset: number) => {
      if (!canNavigate) return;
      const nextIndex = (selectedIndex + offset + images.length) % images.length;
      const nextImage = images[nextIndex];
      if (nextImage) onSelect(nextImage);
    },
    [canNavigate, images, onSelect, selectedIndex],
  );

  useEffect(() => {
    dialogRef.current?.focus();
    if (docked) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [docked]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" && event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (event.key === "Escape") {
        onClose();
        return;
      }
      if (event.key === "ArrowLeft") selectOffset(-1);
      if (event.key === "ArrowRight") selectOffset(1);
    };
    document.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => {
      document.removeEventListener("keydown", handleKeyDown, { capture: true });
    };
  }, [onClose, selectOffset]);

  if (!image) return null;

  return createPortal(
    <div
      ref={dialogRef}
      className={
        docked
          ? `${SECONDARY_VIEWER_LAYER_CLASS} text-cc-fg`
          : "fixed inset-0 z-50 flex flex-col bg-cc-bg/95 text-cc-fg"
      }
      role="dialog"
      aria-modal={docked ? undefined : "true"}
      aria-label={`Image preview: ${image.filename}`}
      tabIndex={-1}
      data-testid="image-preview-modal"
    >
      <div className="flex min-h-0 flex-1 flex-col">
        <div
          className="grid min-h-[3.25rem] shrink-0 grid-cols-[minmax(max-content,1fr)_minmax(0,42rem)_minmax(max-content,1fr)] items-center gap-2 border-b border-cc-border bg-cc-card px-3 py-2 sm:px-4"
          data-testid="image-preview-modal-header"
        >
          <ModalHeaderControlFootprint selectedIndex={selectedIndex} count={images.length} />
          <div
            className="pointer-events-none col-start-2 min-w-0 max-w-full justify-self-stretch overflow-hidden text-center"
            data-testid="image-preview-modal-title"
          >
            <span
              className="block min-w-0 w-full truncate font-mono-code text-sm text-cc-fg"
              data-testid="image-preview-modal-filename"
            >
              {image.filename}
            </span>
            {/* The line is always there so the filename does not move when the size arrives. */}
            <span
              className="block min-w-0 w-full truncate font-mono-code text-[11px] leading-tight tabular-nums text-cc-muted"
              data-testid="image-preview-modal-size"
            >
              {sizeLabel ?? "\u00a0"}
            </span>
          </div>
          <div
            className="col-start-3 flex shrink-0 items-center gap-1.5 justify-self-end"
            data-testid="image-preview-modal-controls"
          >
            <IconButton label="Previous image" disabled={!canNavigate} onClick={() => selectOffset(-1)}>
              <path d="M10.5 3.5L6 8l4.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
            </IconButton>
            <IconButton label="Next image" disabled={!canNavigate} onClick={() => selectOffset(1)}>
              <path d="M5.5 3.5L10 8l-4.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
            </IconButton>
            <span className="shrink-0 font-mono-code text-xs text-cc-muted" data-testid="image-preview-modal-index">
              {selectedIndex + 1} of {images.length}
            </span>
            <IconButton label="Close image preview" onClick={onClose}>
              <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
            </IconButton>
          </div>
        </div>
        <ModalCopyRow
          key={image.id}
          path={image.sourcePath}
          imageSrc={download.displaySrc}
          file={image.download}
          figure={figure}
        />
        <ZoomableImage
          src={download.displaySrc}
          alt={image.filename}
          className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden px-3 py-3 sm:px-4 sm:py-4"
          imageClassName="max-h-full max-w-full object-contain"
          imageTestId="image-preview-modal-image"
          onSwipe={canNavigate ? (direction) => selectOffset(direction === "next" ? 1 : -1) : undefined}
        />
      </div>
    </div>,
    dockTarget ?? document.body,
  );
}

const MODAL_COPY_BUTTON_CLASS =
  "shrink-0 rounded-md border border-cc-border px-2 py-1 text-xs text-cc-muted transition-colors hover:bg-cc-hover hover:text-cc-fg focus:outline-none focus:ring-2 focus:ring-cc-primary/40 disabled:cursor-not-allowed disabled:opacity-40";

/**
 * The row under the header: the image's full path when it has one, its Library star when the
 * message saved it as a figure, Copy path, Copy image, and Download (the original file). These sit
 * here rather than in the header, where one more button leaves a phone no room for the file name.
 */
function ModalCopyRow({
  path,
  imageSrc,
  file,
  figure,
}: {
  path: string | undefined;
  imageSrc: string | null;
  file: SaveableFile | undefined;
  figure: ArtifactMessageMarker | undefined;
}) {
  const [pathCopied, setPathCopied] = useState(false);
  useEffect(() => {
    if (!pathCopied) return;
    const timer = setTimeout(() => setPathCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [pathCopied]);

  if (!path && !file && !canWriteClipboardImage()) return null;

  return (
    <div
      className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-cc-border bg-cc-card px-3 py-1.5 sm:flex-nowrap sm:px-4"
      data-testid="image-preview-modal-path"
    >
      {/* On a phone the path takes its own line, so the buttons below don't squeeze it to a sliver. */}
      <span
        className={`min-w-0 select-text break-all font-mono-code text-xs text-cc-muted ${path ? "basis-full sm:basis-0 sm:flex-1" : "flex-1"}`}
      >
        {path}
      </span>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        {figure && <FigureStarButton figure={figure} />}
        {path && (
          <button
            type="button"
            className={MODAL_COPY_BUTTON_CLASS}
            onClick={(event) => {
              event.stopPropagation();
              writeClipboardText(path)
                .then(() => setPathCopied(true))
                .catch(console.error);
            }}
            aria-label="Copy image path"
          >
            {pathCopied ? "Copied" : "Copy path"}
          </button>
        )}
        <CopyImageButton src={imageSrc} className={MODAL_COPY_BUTTON_CLASS} />
        {file && <SaveFileButton file={file} className={MODAL_COPY_BUTTON_CLASS} />}
      </div>
    </div>
  );
}

function ModalHeaderControlFootprint({ selectedIndex, count }: { selectedIndex: number; count: number }) {
  return (
    <div
      className="invisible col-start-1 flex shrink-0 items-center gap-1.5 justify-self-start"
      aria-hidden="true"
      data-testid="image-preview-modal-control-footprint"
    >
      <span className="h-8 w-8 shrink-0 rounded-md border border-transparent" />
      <span className="h-8 w-8 shrink-0 rounded-md border border-transparent" />
      <span className="shrink-0 font-mono-code text-xs">
        {selectedIndex + 1} of {count}
      </span>
      <span className="h-8 w-8 shrink-0 rounded-md border border-transparent" />
    </div>
  );
}

/** The figure's Library star. It reads as starred once the server refreshes the conversation. */
function FigureStarButton({ figure }: { figure: ArtifactMessageMarker }) {
  const starred = figure.starred === true;
  return (
    <button
      type="button"
      className={`${MODAL_COPY_BUTTON_CLASS} ${starred ? "!text-[var(--color-cc-phase-accent-amber)]" : ""}`}
      onClick={(event) => {
        event.stopPropagation();
        void artifactApi.setStarred(figure.id, !starred).catch(console.error);
      }}
      aria-pressed={starred}
      aria-label={starred ? "Unstar image" : "Star image"}
      data-testid="image-preview-modal-star"
    >
      <StarIcon filled={starred} className="h-4 w-4" />
    </button>
  );
}

function IconButton({
  label,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-cc-border text-cc-muted transition-colors hover:bg-cc-hover hover:text-cc-fg focus:outline-none focus:ring-2 focus:ring-cc-primary/40 disabled:cursor-not-allowed disabled:opacity-40"
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      disabled={disabled}
      aria-label={label}
    >
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" className="h-4 w-4">
        {children}
      </svg>
    </button>
  );
}
