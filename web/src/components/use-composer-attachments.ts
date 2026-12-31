import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { api } from "../api.js";
import { dropUnsentUpload } from "../api/uploads.js";
import { cancelUpload, uploadFile } from "../file-uploads.js";
import {
  abortPendingUserUpload,
  clearPendingUserUploadController,
  registerPendingUserUploadController,
} from "../pending-user-upload-manager.js";
import { useStore } from "../store.js";
import type { ComposerDraftImage } from "../types.js";
import type { DraftFile } from "../../shared/session-drafts.js";
import {
  createComposerDraftImage,
  ensureSupportedFormat,
  getPastedFiles,
  hasDraggedFiles,
  isPicture,
  nextPendingUploadId,
  readFileAsBase64,
} from "./composer-image-utils.js";
import { insertComposerPaste } from "./composer-paste.js";

const NO_IMAGES: ComposerDraftImage[] = [];
const NO_FILES: DraftFile[] = [];

/**
 * What is attached to a composer's draft, and the ways to attach more: the button, dropping and
 * pasting. Pictures are prepared for the model to look at; any other file is uploaded as it is, for
 * the agent to work with (`file-uploads.ts`).
 */
export function useComposerAttachments({
  sessionId,
  draftKey,
  textareaRef,
}: {
  sessionId: string;
  draftKey: string;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const images = useStore((s) => s.composerDrafts.get(draftKey)?.images) ?? NO_IMAGES;
  const files = useStore((s) => s.composerDrafts.get(draftKey)?.files) ?? NO_FILES;
  const [isDragOver, setIsDragOver] = useState(false);
  const dragDepthRef = useRef(0);
  const startedImageUploadsRef = useRef(new Set<string>());
  const draftImageSourceFilesRef = useRef(new Map<string, File>());

  const setImages = useCallback(
    (updater: ComposerDraftImage[] | ((prev: ComposerDraftImage[]) => ComposerDraftImage[])) => {
      const store = useStore.getState();
      const current = store.composerDrafts.get(draftKey);
      const prevImages = current?.images ?? [];
      const newImages = typeof updater === "function" ? updater(prevImages) : updater;
      store.setComposerDraft(draftKey, { ...current, text: current?.text ?? "", images: newImages });
    },
    [draftKey],
  );
  const setFiles = useCallback(
    (updater: (prev: DraftFile[]) => DraftFile[]) => {
      const store = useStore.getState();
      const current = store.composerDrafts.get(draftKey);
      const next = updater(current?.files ?? []);
      store.setComposerDraft(draftKey, {
        ...current,
        text: current?.text ?? "",
        images: current?.images ?? [],
        files: next.length ? next : undefined,
      });
    },
    [draftKey],
  );

  const startImagePreparation = useCallback(
    async (image: ComposerDraftImage) => {
      const uploadController = new AbortController();
      registerPendingUserUploadController(image.id, uploadController);
      try {
        const prepared = await api.prepareUserMessageImages(
          sessionId,
          [{ mediaType: image.mediaType, data: image.base64, filename: image.name }],
          uploadController.signal,
        );
        const imageRef = prepared.imageRefs[0];
        const path = prepared.paths[0];
        if (!imageRef || !path) {
          throw new Error("Image preparation returned incomplete metadata");
        }
        setImages((prev) =>
          prev.map((current) =>
            current.id === image.id
              ? {
                  ...current,
                  status: "ready",
                  error: undefined,
                  prepared: { imageRef, path },
                }
              : current,
          ),
        );
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        const message = err instanceof Error ? err.message : "Image upload failed";
        setImages((prev) =>
          prev.map((current) =>
            current.id === image.id
              ? {
                  ...current,
                  status: "failed",
                  error: message,
                  prepared: undefined,
                }
              : current,
          ),
        );
      } finally {
        clearPendingUserUploadController(image.id);
        startedImageUploadsRef.current.delete(image.id);
      }
    },
    [sessionId, setImages],
  );

  const cleanupPreparedImage = useCallback(
    async (image: ComposerDraftImage) => {
      const imageId = image.prepared?.imageRef.imageId;
      if (!imageId) return;
      try {
        await api.deletePreparedUserMessageImage(sessionId, imageId);
      } catch (err) {
        console.error("Failed to clean up prepared image:", err);
      }
    },
    [sessionId],
  );

  const readDraftImageFile = useCallback(
    async (imageId: string, file: File) => {
      try {
        const raw = await readFileAsBase64(file);
        const { base64, mediaType } = await ensureSupportedFormat(raw.base64, raw.mediaType);
        draftImageSourceFilesRef.current.delete(imageId);
        setImages((prev) =>
          prev.map((image) =>
            image.id === imageId
              ? {
                  ...image,
                  base64,
                  mediaType,
                  status: "uploading",
                  error: undefined,
                }
              : image,
          ),
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : "Image read failed";
        setImages((prev) =>
          prev.map((image) =>
            image.id === imageId
              ? {
                  ...image,
                  status: "failed",
                  error: message,
                  prepared: undefined,
                }
              : image,
          ),
        );
      }
    },
    [setImages],
  );

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = "";
    await attach(picked);
  }

  function removeImage(index: number) {
    const target = images[index];
    if (target) {
      abortPendingUserUpload(target.id);
      startedImageUploadsRef.current.delete(target.id);
      draftImageSourceFilesRef.current.delete(target.id);
      void cleanupPreparedImage(target);
    }
    setImages((prev) => prev.filter((_, i) => i !== index));
  }

  async function retryImage(imageId: string) {
    const target = images.find((image) => image.id === imageId);
    const sourceFile = draftImageSourceFilesRef.current.get(imageId);
    abortPendingUserUpload(imageId);
    startedImageUploadsRef.current.delete(imageId);
    if (target) {
      await cleanupPreparedImage(target);
    }
    if (sourceFile) {
      setImages((prev) =>
        prev.map((image) =>
          image.id === imageId
            ? {
                ...image,
                status: "reading",
                error: undefined,
                prepared: undefined,
              }
            : image,
        ),
      );
      void readDraftImageFile(imageId, sourceFile);
      return;
    }
    if (target?.base64) {
      const retryingImage: ComposerDraftImage = {
        ...target,
        status: "uploading",
        error: undefined,
        prepared: undefined,
      };
      setImages((prev) =>
        prev.map((image) =>
          image.id === imageId
            ? {
                ...retryingImage,
              }
            : image,
        ),
      );
      startedImageUploadsRef.current.add(imageId);
      void startImagePreparation(retryingImage);
      return;
    }
    setImages((prev) =>
      prev.map((image) =>
        image.id === imageId
          ? {
              ...image,
              status: "failed",
              error: "Original file is no longer available for retry.",
              prepared: undefined,
            }
          : image,
      ),
    );
  }

  async function appendImages(files: File[], buildName?: (file: File, index: number) => string) {
    if (files.length === 0) return;
    const newImages = files.map((file, index) =>
      createComposerDraftImage(
        {
          name: buildName?.(file, index) ?? file.name,
          base64: "",
          mediaType: file.type || "image/png",
        },
        { status: "reading" },
      ),
    );
    newImages.forEach((image, index) => {
      const file = files[index];
      if (file) {
        draftImageSourceFilesRef.current.set(image.id, file);
      }
    });
    setImages((prev) => [...prev, ...newImages]);

    await Promise.all(
      files.map(async (file, index) => {
        const draftImage = newImages[index];
        if (!draftImage) return;
        await readDraftImageFile(draftImage.id, file);
      }),
    );
  }

  async function attach(attached: File[]) {
    attachFiles(attached.filter((file) => !isPicture(file)));
    await appendImages(attached.filter(isPicture));
  }

  function attachFiles(attached: File[]) {
    for (const file of attached) {
      const name = file.name || "file";
      const current = useStore.getState().composerDrafts.get(draftKey)?.files ?? [];
      // Attached again after its upload was cut short: it goes on under the same ID.
      const again = current.find((entry) => entry.name === name && !entry.uploaded);
      const entry = { id: again?.id ?? nextPendingUploadId(), name, size: file.size };
      setFiles((prev) => (again ? prev.map((item) => (item.id === again.id ? entry : item)) : [...prev, entry]));
      uploadFile(entry.id, file);
    }
  }

  function removeFile(id: string) {
    cancelUpload(id);
    setFiles((prev) => prev.filter((file) => file.id !== id));
    dropUnsentUpload(id).catch((error: unknown) => console.warn("[uploads] Could not drop a removed file:", error));
  }

  async function handlePaste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    if (e.defaultPrevented) return;
    const pasted = getPastedFiles(e);
    if (pasted.length === 0) {
      const pastedText = e.clipboardData.getData("text/plain");
      if (!pastedText) return;
      e.preventDefault();
      insertComposerPaste(e.currentTarget, pastedText);
      return;
    }
    e.preventDefault();
    attachFiles(pasted.filter((file) => !isPicture(file)));
    const pictures = pasted.filter(isPicture);
    const pasteTs = Date.now();
    await appendImages(
      pictures,
      (_file, index) => `pasted-${pasteTs}-${index}.${pictures[index].type.split("/")[1] || "jpeg"}`,
    );
  }

  function resetDragState() {
    dragDepthRef.current = 0;
    setIsDragOver(false);
  }

  function handleComposerDragEnter(e: React.DragEvent<HTMLDivElement>) {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDragOver(true);
  }

  function handleComposerDragOver(e: React.DragEvent<HTMLDivElement>) {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "copy";
    if (!isDragOver) setIsDragOver(true);
  }

  function handleComposerDragLeave(e: React.DragEvent<HTMLDivElement>) {
    if (!isDragOver) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragOver(false);
    }
  }

  async function handleComposerDrop(e: React.DragEvent<HTMLDivElement>) {
    const dropped = Array.from(e.dataTransfer?.files ?? []);
    if (dropped.length === 0) {
      resetDragState();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    resetDragState();
    await attach(dropped);
    textareaRef.current?.focus();
  }

  useEffect(() => {
    images.forEach((image) => {
      if (
        image.status !== "uploading" ||
        image.prepared ||
        !image.base64 ||
        startedImageUploadsRef.current.has(image.id)
      ) {
        return;
      }
      startedImageUploadsRef.current.add(image.id);
      void startImagePreparation(image);
    });
  }, [images, startImagePreparation]);

  const imageSrcs = useMemo(
    () =>
      images.map((img) => ({
        id: img.id,
        // An image synced from another browser has no local bytes; show the server's copy.
        src: img.base64
          ? `data:${img.mediaType};base64,${img.base64}`
          : img.prepared
            ? `/api/images/${encodeURIComponent(sessionId)}/${encodeURIComponent(img.prepared.imageRef.imageId)}/thumb`
            : null,
        fullSrc:
          !img.base64 && img.prepared
            ? `/api/images/${encodeURIComponent(sessionId)}/${encodeURIComponent(img.prepared.imageRef.imageId)}/full`
            : undefined,
        name: img.name,
        status: img.status,
        error: img.error,
      })),
    [images, sessionId],
  );

  return {
    images,
    files,
    imageSrcs,
    isDragOver,
    handleFileSelect,
    handlePaste,
    handleComposerDragEnter,
    handleComposerDragOver,
    handleComposerDragLeave,
    handleComposerDrop,
    removeImage,
    retryImage,
    removeFile,
  };
}
