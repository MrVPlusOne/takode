import type { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { currentPicture, watchScreen } from "../bridge/screen-preview.js";
import { requireSharp } from "../image-optimizer.js";
import type { WsBridge } from "../ws-bridge.js";
import { buildSessionActivityPreview } from "../session-activity-preview.js";

export interface SessionActivityPreviewRouteDeps {
  wsBridge: Pick<WsBridge, "getSession">;
  resolveId: (idOrNum: string) => string | null;
}

/** Bounded latest-activity slice so a leader thread can glance at a worker without loading its history. */
export function registerSessionActivityPreviewRoute(api: Hono, deps: SessionActivityPreviewRouteDeps): void {
  api.get("/sessions/:id/activity-preview", (c) => {
    const sessionId = deps.resolveId(c.req.param("id"));
    const history = sessionId ? deps.wsBridge.getSession(sessionId)?.messageHistory : undefined;
    if (!history) return c.json({ error: "Session not found" }, 404);
    return c.json(buildSessionActivityPreview(history));
  });

  // A leader reading a worker's progress isn't subscribed to the worker's
  // conversation. Send only frame changes, never its history or tool output.
  api.get("/sessions/:id/screen-preview", (c) => {
    const id = deps.resolveId(c.req.param("id"));
    const session = id && deps.wsBridge.getSession(id);
    if (!session) return c.notFound();
    c.header("Cache-Control", "no-store");
    return streamSSE(c, async (stream) => {
      const send = (data: string) => {
        void stream.writeSSE({ data }).catch(() => stream.abort());
      };
      const unsubscribe = watchScreen(session, (frame) => send(JSON.stringify(frame)));
      const ping = setInterval(() => void stream.write(": ping\n\n").catch(() => stream.abort()), 15_000);
      try {
        await new Promise<void>((resolve) => {
          if (stream.aborted || c.req.raw.signal.aborted) return resolve();
          stream.onAbort(resolve);
          c.req.raw.signal.addEventListener("abort", () => resolve(), { once: true });
        });
      } finally {
        clearInterval(ping);
        unsubscribe();
      }
    });
  });

  // A folded window receives no pixels. Never serve an old frame after a
  // switch or a stop, even if its URL is already in flight.
  api.get("/sessions/:id/screen-preview/:frame", async (c) => {
    const id = deps.resolveId(c.req.param("id"));
    const session = id && deps.wsBridge.getSession(id);
    const picture = session && currentPicture(session);
    c.header("Cache-Control", "no-store");
    if (!picture || picture.id !== c.req.param("frame")) return c.notFound();
    const [header, bytes] = picture.image.split(",", 2);
    if (c.req.query("full") === "1") {
      c.header("Content-Type", header!.slice(5, -7));
      return c.body(Buffer.from(bytes!, "base64"));
    }
    const width = Number(c.req.query("width"));
    const height = Number(c.req.query("height"));
    if (![width, height].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 4096)) {
      return c.json({ error: "Missing or invalid screen preview dimensions" }, 400);
    }
    // Fit both dimensions, including a tall app window on a landscape display.
    // A thumbnail failure must never silently download the original.
    const sharp = await requireSharp("resize screen previews");
    const thumb = await sharp(Buffer.from(bytes!, "base64"))
      .rotate()
      .resize({ width, height, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
    if (currentPicture(session) !== picture) return c.notFound();
    c.header("Content-Type", "image/webp");
    return c.body(new Uint8Array(thumb));
  });
}
