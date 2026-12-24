/**
 * The screenshots attached to the message being dictated, as context for the cleanup model: names and
 * terms visible in them come out right in the dictated text.
 *
 * Dictation never waits for them noticeably and never fails because of them. The browser names the
 * pictures already uploaded, they are read while the speech is being recognized, and one that
 * is missing, unreadable or late is left out.
 */
import { readFile } from "node:fs/promises";
import { isUploadedImageId } from "../shared/session-drafts.js";
import { createImageThumbnailBuffer, STORE_MAX_DIM } from "./image-optimizer.js";
import type { ImageStore } from "./image-store.js";

/** The newest ones are used when more are attached (the user's limit, Dec 23, 2026). */
export const MAX_DICTATION_SCREENSHOTS = 3;

/** How long a finished transcript waits for screenshots that are still being read. */
const SCREENSHOT_WAIT_MS = 300;

/** A screenshot as the cleanup model gets it. */
export interface DictationScreenshot {
  imageId: string;
  dataUrl: string;
}

/** The screenshots to use from a request's comma-separated image IDs, which are in the order they were attached. */
export function readScreenshotIds(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  return raw.split(",").filter(isUploadedImageId).slice(-MAX_DICTATION_SCREENSHOTS);
}

/**
 * Reads a session's uploaded images, in order, leaving out those that cannot be read.
 *
 * They are sent as stored, at most 1920 px and about 2,000-3,000 input tokens each. Shrinking them to
 * 1024 px cost half the tokens, but left a phone screenshot 471 px wide: the names in it blurred and the
 * cleanup kept the misheard ones.
 */
export async function loadDictationScreenshots(
  imageStore: Pick<ImageStore, "getOriginalPath"> | undefined,
  sessionId: string | null | undefined,
  imageIds: readonly string[],
): Promise<DictationScreenshot[]> {
  if (!imageStore || !sessionId) return [];
  const loaded = await Promise.all(
    imageIds.map(async (imageId) => {
      try {
        const path = await imageStore.getOriginalPath(sessionId, imageId);
        if (!path) throw new Error("no longer stored");
        const webp = await readAsWebp(path);
        return [
          {
            imageId,
            dataUrl: `data:image/webp;base64,${webp.toString("base64")}`,
          },
        ];
      } catch (error) {
        console.warn(`[transcription] Screenshot ${imageId} left out of the cleanup:`, error);
        return [];
      }
    }),
  );
  return loaded.flat();
}

/** The image as uploads are normally stored; one kept in its own format (such as a small PNG or an SVG) is converted. */
async function readAsWebp(path: string): Promise<Buffer> {
  const data = await readFile(path);
  if (path.endsWith(".takode-agent.webp")) return data;
  return createImageThumbnailBuffer(data, { maxDim: STORE_MAX_DIM, quality: 90 });
}

/** The screenshots being loaded, or none when they take longer than a dictation should wait for them. */
export async function screenshotsInTime(loading: Promise<DictationScreenshot[]>): Promise<DictationScreenshot[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<DictationScreenshot[]>((resolve) => {
    timer = setTimeout(() => {
      console.warn("[transcription] Screenshots were not ready in time and are left out of the cleanup");
      resolve([]);
    }, SCREENSHOT_WAIT_MS);
  });
  try {
    return await Promise.race([loading, late]);
  } finally {
    clearTimeout(timer);
  }
}
