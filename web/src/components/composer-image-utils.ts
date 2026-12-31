import type { ComposerDraftImage, LocalImageAttachment } from "../types.js";

export function nextPendingUploadId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid;
  return `pending-upload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createComposerDraftImage(
  image: LocalImageAttachment & { base64: string },
  overrides: Partial<ComposerDraftImage> = {},
): ComposerDraftImage {
  return {
    id: overrides.id ?? nextPendingUploadId(),
    status: overrides.status ?? "uploading",
    ...image,
    ...overrides,
  };
}

export function toLocalImageAttachment(image: LocalImageAttachment): LocalImageAttachment {
  return {
    name: image.name,
    base64: image.base64,
    mediaType: image.mediaType,
  };
}

/** Formats a browser can turn into one the models read. Other images (SVG, RAW, PSD) are files to work with. */
const PICTURE_TYPE = /^image\/(jpeg|png|gif|webp|heic|heif|avif|bmp|tiff)$/i;

/** Whether an attached file is a picture for the model to look at, rather than a file for the agent to work with. */
export function isPicture(file: File): boolean {
  return PICTURE_TYPE.test(file.type);
}

export function getPastedFiles(e: React.ClipboardEvent): File[] {
  return Array.from(e.clipboardData?.items ?? []).flatMap((item) => {
    const file = item.kind === "file" ? item.getAsFile() : null;
    return file ? [file] : [];
  });
}

export function hasDraggedFiles(dataTransfer: DataTransfer | null | undefined): boolean {
  if (dataTransfer?.items?.length) return Array.from(dataTransfer.items).some((item) => item.kind === "file");
  return (dataTransfer?.files?.length ?? 0) > 0;
}

export function readFileAsBase64(file: Blob): Promise<{ base64: string; mediaType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result as string;
      const base64 = dataUrl.split(",")[1];
      resolve({ base64, mediaType: file.type });
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

const API_SUPPORTED_IMAGE_FORMATS = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

/** Convert unsupported image formats to JPEG via Canvas (browser-native). */
export async function ensureSupportedFormat(
  base64: string,
  mediaType: string,
): Promise<{ base64: string; mediaType: string }> {
  if (API_SUPPORTED_IMAGE_FORMATS.has(mediaType)) return { base64, mediaType };
  try {
    const blob = await fetch(`data:${mediaType};base64,${base64}`).then((r) => r.blob());
    const img = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(img.width, img.height);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, img.width, img.height);
    ctx.drawImage(img, 0, 0);
    const converted = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.92 });
    return await readFileAsBase64(converted);
  } catch {
    return { base64, mediaType };
  }
}
