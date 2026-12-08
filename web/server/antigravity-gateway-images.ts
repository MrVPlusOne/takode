/**
 * Images Antigravity reads with `read_file`, made visible to the model.
 *
 * Through Takode's gateway (`openai` wire protocol), Antigravity 1.5.20 answers
 * a `read_file` of an image with only the text "Showing binary file of type
 * image/png": the image it attaches to the tool result is lost, because
 * chat-completions tool messages carry text only. Without this the model sees
 * neither the screenshots it reads nor the user's image attachments, which
 * Takode hands every agent as files to read. So the gateway reads each such
 * image from the session's machine and adds it in a user message right after
 * the tool results as WebP. Its images are smaller than the ones Claude's Read gets
 * (`claude-read-image-hook.ts`: quality 90, at most 1920 px): they go again with
 * every request, so they take quality 80 at most 1568 px, about half the bytes.
 *
 * Antigravity sends the whole conversation with every request, so each image is
 * added again each time. Images are kept per session, tool call and path: later
 * requests repeat the same bytes without reading the file again. Antigravity is made
 * to compact before a request would pass Copilot's limit (`COPILOT_MAX_REQUEST_BYTES`;
 * see `antigravity-request-size.ts`), so requests normally carry every image as it was
 * first sent. A request that still would not fit (a step that alone outgrows the
 * limit, agy's compaction request itself) shows its oldest images smaller, a step at
 * a time, and leaves images out (with a note) only when the smallest versions do not fit.
 */
import { posix } from "node:path";
import { COPILOT_MAX_REQUEST_BYTES } from "./antigravity-copilot-gateway.js";
import { optimizeImageBufferForStore } from "./image-optimizer.js";

const BINARY_IMAGE_RESULT = /Showing binary file of type (image\/[a-z0-9.+-]+)/i;
/** Images Copilot's Gemini models accept; others (such as SVG) are left as text. */
const MODEL_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
/**
 * Each image's encodings: the first is how requests send it; the others are the
 * smaller steps a request that would not fit uses. Quality 80 at most 1568 px kept 46%
 * of the bytes of Claude's encoding on eight 3D-print renders and photos, and 43% on a
 * Retina screenshot whose Chinese and English text stayed crisp.
 */
const IMAGE_SIZES = [
  { maxDim: 1568, quality: 80 },
  { maxDim: 1024, quality: 70 },
  { maxDim: 768, quality: 60 },
  { maxDim: 512, quality: 50 },
];
/** Larger files are not read: no screenshot comes near this. */
const MAX_SOURCE_BYTES = 50 * 1024 * 1024;
/**
 * What showing an image adds to a request beyond its data URL, at most, compared with
 * its note: the JSON of its part, and a smaller image's longer introduction.
 */
const IMAGE_PART_BYTES = 200;
/** Encoded images kept for later requests, across sessions; the least recently used go first. */
const CACHE_BUDGET_BYTES = 64 * 1024 * 1024;
/** A failed read (a file gone, a host offline) is tried again after this long, not on every request. */
const FAILED_READ_RETRY_MS = 60_000;
/** What a failed entry counts toward the cache budget, so failures cannot pile up without bound. */
const FAILED_ENTRY_BYTES = 1024;

/** Reads up to `maxBytes` of a file on the session's machine. */
export type ReadSessionFile = (path: string, maxBytes: number) => Promise<Buffer>;

type KeptImage = { url: string } | { failedAt: number };

/** Data URL or failure per session, tool call and path, least recently used first. */
const cache = new Map<string, KeptImage>();
let cachedBytes = 0;

/** A `read_file` of an image in the conversation: where its tool result is and what it read. */
interface ReadImage {
  messageIndex: number;
  key: string;
  path: string;
  mimeType: string;
  url: string | null;
}

/** An image a request shows: its data URL, and which of `IMAGE_SIZES` it is. */
interface ShownImage {
  url: string;
  step: number;
}

/**
 * The request with each image `read_file` read added after its turn's tool
 * results, or the same request when it has none. Relative paths are read from
 * the session's working directory, as Antigravity's tools use it. A request that
 * would be larger than `maxBytes` shows its oldest images smaller, a step at a time,
 * and leaves the oldest out only when the smallest versions do not fit either.
 * `bytes` is how large the request would be with every image, for deciding when
 * the conversation should be compacted (`antigravity-request-size.ts`).
 */
export async function attachReadImages(
  body: Record<string, any>,
  session: { id: string; cwd: string },
  readFile: ReadSessionFile,
  maxBytes = COPILOT_MAX_REQUEST_BYTES,
): Promise<{ body: Record<string, any>; bytes: number }> {
  const unchanged = () => ({ body, bytes: Buffer.byteLength(JSON.stringify(body)) });
  const messages = body.messages;
  if (!Array.isArray(messages)) return unchanged();
  const readPaths = readFileCallPaths(messages);
  if (readPaths.size === 0) return unchanged();

  const images: ReadImage[] = [];
  messages.forEach((message, messageIndex) => {
    if (message?.role !== "tool") return;
    const readPath = readPaths.get(message.tool_call_id);
    const mimeType = readPath ? binaryImageType(message.content) : null;
    if (!readPath || !mimeType) return;
    const path = posix.isAbsolute(readPath) ? readPath : posix.join(session.cwd, readPath);
    images.push({ messageIndex, key: `${session.id}\0${message.tool_call_id}\0${path}`, path, mimeType, url: null });
  });
  await Promise.all(
    images.map(async (image) => {
      image.url = await imageDataUrl(image, readFile);
    }),
  );
  if (!images.some((image) => image.url)) return unchanged();
  // Measured with every image as its note; each image shown adds its data.
  let bytes = Buffer.byteLength(JSON.stringify(withImages(body, images, new Map())));
  const shown = new Map<ReadImage, ShownImage>();
  for (const image of images) {
    if (!image.url) continue;
    shown.set(image, { url: image.url, step: 0 });
    bytes += image.url.length + IMAGE_PART_BYTES;
  }
  const allBytes = bytes;
  // Too large: smaller images, oldest first and a step at a time, before leaving any out.
  for (let step = 1; step < IMAGE_SIZES.length && bytes > maxBytes; step++) {
    for (const [image, current] of shown) {
      if (bytes <= maxBytes) break;
      const url = await smallerDataUrl(image, current.url, step);
      bytes += url.length - current.url.length;
      shown.set(image, { url, step });
    }
  }
  for (const [image, current] of shown) {
    if (bytes <= maxBytes) break;
    bytes -= current.url.length + IMAGE_PART_BYTES;
    shown.delete(image);
  }
  if (allBytes > maxBytes) {
    const smaller = [...shown.values()].filter((image) => image.step > 0).length;
    const leftOut = images.filter((image) => image.url && !shown.has(image)).length;
    console.log(
      `[antigravity-gateway] Fitted a request of session ${session.id} within ${maxBytes} bytes: ` +
        `${smaller} images smaller, ${leftOut} left out`,
    );
  }
  return { body: withImages(body, images, shown), bytes: allBytes };
}

/** For tests: forget the kept images. */
export function resetReadImageCacheForTest(): void {
  cache.clear();
  cachedBytes = 0;
}

/** `body` with the `shown` images, and a note for each other image read, after their turn's tool results. */
function withImages(
  body: Record<string, any>,
  images: ReadImage[],
  shown: Map<ReadImage, ShownImage>,
): Record<string, any> {
  const messages: any[] = body.messages;
  const next: any[] = [];
  let pending: Array<Record<string, unknown>> = [];
  messages.forEach((message, messageIndex) => {
    // Tool results must follow their assistant message directly, so images go after the last one.
    if (message?.role !== "tool" && pending.length) {
      next.push({ role: "user", content: pending });
      pending = [];
    }
    next.push(message);
    for (const image of images) {
      if (image.messageIndex !== messageIndex || !image.url) continue;
      const show = shown.get(image);
      if (!show) {
        pending.push({
          type: "text",
          text: `The image read_file read from ${image.path} is left out to keep the request within Copilot's size limit; read it again if you need it.`,
        });
        continue;
      }
      const intro =
        show.step === 0
          ? `The image read_file read from ${image.path}:`
          : `The image read_file read from ${image.path}, made smaller to keep the request within Copilot's size limit (read it again for full detail):`;
      pending.push({ type: "text", text: intro }, { type: "image_url", image_url: { url: show.url } });
    }
  });
  if (pending.length) next.push({ role: "user", content: pending });
  return { ...body, messages: next };
}

/** Path of every `read_file` call in the conversation, by tool call id. */
function readFileCallPaths(messages: any[]): Map<string, string> {
  const paths = new Map<string, string>();
  for (const message of messages) {
    if (!Array.isArray(message?.tool_calls)) continue;
    for (const call of message.tool_calls) {
      if (call?.function?.name !== "read_file" || typeof call.id !== "string") continue;
      try {
        const path = JSON.parse(call.function.arguments ?? "{}").Path;
        if (typeof path === "string" && path) paths.set(call.id, path);
      } catch {
        // Arguments that are not JSON name no file.
      }
    }
  }
  return paths;
}

function binaryImageType(content: unknown): string | null {
  const text = typeof content === "string" ? content : JSON.stringify(content ?? "");
  const mimeType = BINARY_IMAGE_RESULT.exec(text)?.[1]?.toLowerCase();
  return mimeType && MODEL_IMAGE_TYPES.has(mimeType) ? mimeType : null;
}

async function imageDataUrl(image: ReadImage, readFile: ReadSessionFile): Promise<string | null> {
  const kept = cache.get(image.key);
  if (kept && ("url" in kept || Date.now() - kept.failedAt < FAILED_READ_RETRY_MS)) {
    // Most recently used now.
    cache.delete(image.key);
    cache.set(image.key, kept);
    return "url" in kept ? kept.url : null;
  }
  try {
    const data = await readFile(image.path, MAX_SOURCE_BYTES + 1);
    if (data.length > MAX_SOURCE_BYTES) throw new Error(`larger than ${MAX_SOURCE_BYTES} bytes`);
    const optimized = await optimizeImageBufferForStore(data, image.mimeType, IMAGE_SIZES[0]);
    const url = `data:${optimized.mediaType};base64,${optimized.data.toString("base64")}`;
    keep(image.key, { url });
    return url;
  } catch (err) {
    console.warn(
      `[antigravity-gateway] Could not add the image read from ${image.path}:`,
      err instanceof Error ? err.message : err,
    );
    keep(image.key, { failedAt: Date.now() });
    return null;
  }
}

/**
 * The image at `IMAGE_SIZES[step]`, made from the version a request sends (`url`) and kept
 * like it; `url` itself when it cannot be made smaller.
 */
async function smallerDataUrl(image: ReadImage, url: string, step: number): Promise<string> {
  const key = `${image.key}\0${step}`;
  const kept = cache.get(key);
  if (kept && "url" in kept) {
    cache.delete(key);
    cache.set(key, kept);
    return kept.url;
  }
  const comma = url.indexOf(",");
  const mediaType = url.slice("data:".length, url.indexOf(";"));
  const smaller = await optimizeImageBufferForStore(
    Buffer.from(url.slice(comma + 1), "base64"),
    mediaType,
    IMAGE_SIZES[step],
  );
  const result = smaller.reencoded ? `data:${smaller.mediaType};base64,${smaller.data.toString("base64")}` : url;
  keep(key, { url: result });
  return result;
}

function entryBytes(entry: KeptImage): number {
  return "url" in entry ? entry.url.length : FAILED_ENTRY_BYTES;
}

function keep(key: string, entry: KeptImage): void {
  const previous = cache.get(key);
  if (previous) {
    cache.delete(key);
    cachedBytes -= entryBytes(previous);
  }
  cache.set(key, entry);
  cachedBytes += entryBytes(entry);
  for (const [oldKey, oldEntry] of cache) {
    if (cachedBytes <= CACHE_BUDGET_BYTES) break;
    cache.delete(oldKey);
    cachedBytes -= entryBytes(oldEntry);
  }
}
