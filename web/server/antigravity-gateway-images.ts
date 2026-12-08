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
 * the tool results, compressed like every image Takode gives a model (WebP, at
 * most 1920 px; Claude's Read gets the same from `claude-read-image-hook.ts`).
 *
 * Antigravity sends the whole conversation with every request, so each image is
 * added again each time. Images are kept per session, tool call and path: later
 * requests repeat the same bytes without reading the file again. Images get only
 * the room the conversation's text leaves within Copilot's request limit
 * (`COPILOT_MAX_REQUEST_BYTES`), newest first; older ones become a note, so a
 * session that reads many screenshots never sends a request Copilot refuses.
 */
import { posix } from "node:path";
import { COPILOT_MAX_REQUEST_BYTES } from "./antigravity-copilot-gateway.js";
import { optimizeImageBufferForStore } from "./image-optimizer.js";

const BINARY_IMAGE_RESULT = /Showing binary file of type (image\/[a-z0-9.+-]+)/i;
/** Images Copilot's Gemini models accept; others (such as SVG) are left as text. */
const MODEL_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
/** Larger files are not read: no screenshot comes near this. */
const MAX_SOURCE_BYTES = 50 * 1024 * 1024;
/** What sending an image adds to a request beyond its data URL, at most: the JSON of its part. */
const IMAGE_PART_BYTES = 100;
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

/**
 * The request with each image `read_file` read added after its turn's tool
 * results, or the same request when it has none. Relative paths are read from
 * the session's working directory, as Antigravity's tools use it. The newest
 * images that fit within `maxBytes` with the rest of the request are sent.
 */
export async function attachReadImages(
  body: Record<string, any>,
  session: { id: string; cwd: string },
  readFile: ReadSessionFile,
  maxBytes = COPILOT_MAX_REQUEST_BYTES,
): Promise<Record<string, any>> {
  const messages = body.messages;
  if (!Array.isArray(messages)) return body;
  const readPaths = readFileCallPaths(messages);
  if (readPaths.size === 0) return body;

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
  if (!images.some((image) => image.url)) return body;
  // Measured with every image as its note; each image sent instead adds its data.
  let bytes = Buffer.byteLength(JSON.stringify(withImages(body, images, new Set())));
  const sent = new Set<ReadImage>();
  for (const image of [...images].reverse()) {
    if (!image.url || bytes + image.url.length + IMAGE_PART_BYTES > maxBytes) continue;
    bytes += image.url.length + IMAGE_PART_BYTES;
    sent.add(image);
  }
  return withImages(body, images, sent);
}

/** For tests: forget the kept images. */
export function resetReadImageCacheForTest(): void {
  cache.clear();
  cachedBytes = 0;
}

/** `body` with the `sent` images, and a note for each other image read, after their turn's tool results. */
function withImages(body: Record<string, any>, images: ReadImage[], sent: Set<ReadImage>): Record<string, any> {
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
      if (sent.has(image)) {
        pending.push(
          { type: "text", text: `The image read_file read from ${image.path}:` },
          { type: "image_url", image_url: { url: image.url } },
        );
      } else {
        pending.push({
          type: "text",
          text: `The image read_file read from ${image.path} is left out to keep the request within Copilot's size limit; read it again if you need it.`,
        });
      }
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
    const optimized = await optimizeImageBufferForStore(data, image.mimeType);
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
