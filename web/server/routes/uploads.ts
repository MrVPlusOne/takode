import { Hono, type Context } from "hono";
import type { StoredUploadList } from "../../shared/uploads.js";
import {
  acceptWaitingMessage,
  readWaitingMessage,
  updateWaitingMessages,
  withdrawWaitingMessage,
  type WaitingMessageDeps,
} from "../bridge/waiting-messages-controller.js";
import { describeMachine } from "../remote-host/machines.js";
import { uploadStore, UploadRefusedError } from "../upload-store.js";
import type { Session } from "../bridge/ws-bridge-session.js";
import { COMPANION_SESSION_ID_HEADER } from "./auth.js";
import type { RouteContext } from "./context.js";

/**
 * Uploading files from the message box, the messages that wait for them, and the list in Settings.
 *
 * `POST /uploads` starts or continues one and says how much is here, `PUT /uploads/:id?offset=N` adds
 * the part that begins there. Files belong to the user: agents, which come with session headers,
 * can't upload or delete.
 */
export function createUploadRoutes(ctx: Pick<RouteContext, "wsBridge" | "launcher" | "resolveId">) {
  const api = new Hono();
  const { wsBridge, launcher, resolveId } = ctx;
  const uploads = uploadStore();

  const waiting: WaitingMessageDeps<Session> = {
    uploads,
    broadcastToBrowsers: (session, message) => wsBridge.broadcastToSession(session.id, message),
    persistSession: (session) => wsBridge.persistSessionById(session.id),
    deliver: (session, message) => wsBridge.deliverUserMessage(session.id, message),
    copyFrom: (session) => (launcher.getSession(session.id)?.hostId ? serverMachine() : null),
  };

  const sessionOf = (c: Context) => {
    const id = resolveId(c.req.param("id") ?? "");
    return id ? wsBridge.getSession(id) : undefined;
  };

  const sessionsWaitingFor = (uploadId: string) =>
    launcher
      .listSessions()
      .flatMap(({ sessionId }) => wsBridge.getSession(sessionId) ?? [])
      .filter((session) =>
        session.drafts?.waitingMessages?.some(({ draft }) => draft.files.some(({ id }) => id === uploadId)),
      );

  const refuse = (c: Context, error: unknown) => {
    if (error instanceof UploadRefusedError) return c.json({ error: error.message }, error.status);
    throw error;
  };

  api.use("/uploads/*", async (c, next) => {
    if (c.req.header(COMPANION_SESSION_ID_HEADER)) return c.json({ error: "Only the user manages uploads." }, 403);
    await next();
  });

  api.get("/uploads", async (c) => {
    const list: StoredUploadList = {
      uploads: await uploads.list(),
      machine: serverMachine(),
      freeBytes: await uploads.freeBytes(),
    };
    return c.json(list);
  });

  api.post("/uploads", async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const { id, name, size, fingerprint } = body ?? {};
    if (typeof id !== "string" || typeof name !== "string" || typeof fingerprint !== "string") {
      return c.json({ error: "id, name, size and fingerprint are required." }, 400);
    }
    try {
      return c.json(await uploads.start({ id, name, size: Number(size), fingerprint }));
    } catch (error) {
      return refuse(c, error);
    }
  });

  api.put("/uploads/:uploadId", async (c) => {
    const id = c.req.param("uploadId");
    const offset = Number(c.req.query("offset"));
    if (!Number.isSafeInteger(offset)) return c.json({ error: "offset is required." }, 400);
    try {
      const progress = await uploads.append(id, offset, new Uint8Array(await c.req.arrayBuffer()));
      for (const session of sessionsWaitingFor(id)) await updateWaitingMessages(session, waiting);
      return c.json(progress);
    } catch (error) {
      return refuse(c, error);
    }
  });

  // Taken out of a draft; what a message carries stays.
  api.delete("/uploads/:uploadId/unsent", async (c) => {
    await uploads.removeUnsent(c.req.param("uploadId"));
    return c.json({ ok: true });
  });

  // The user deletes one for good in Settings.
  api.delete("/uploads/:uploadId", async (c) => {
    try {
      await uploads.remove(c.req.param("uploadId"));
      return c.json({ ok: true });
    } catch (error) {
      return refuse(c, error);
    }
  });

  api.put("/sessions/:id/waiting-messages/:messageId", async (c) => {
    const session = sessionOf(c);
    if (!session) return c.json({ error: "Session not found" }, 404);
    try {
      const message = readWaitingMessage(c.req.param("messageId"), await c.req.json(), Date.now());
      return c.json(await acceptWaitingMessage(session, message, waiting));
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "Invalid message." }, 400);
    }
  });

  // Taken back into the composer.
  api.delete("/sessions/:id/waiting-messages/:messageId", async (c) => {
    const session = sessionOf(c);
    if (!session) return c.json({ error: "Session not found" }, 404);
    const message = await withdrawWaitingMessage(session, c.req.param("messageId"), waiting);
    return message ? c.json({ message }) : c.json({ error: "This message was already sent." }, 409);
  });

  return api;
}

function serverMachine(): string {
  return describeMachine(null)?.name ?? "the Takode server";
}
