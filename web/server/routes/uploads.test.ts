/**
 * Uploads through their routes, and messages sent before their files are up: the server keeps such a
 * message and passes it on, with a link to each original, when the last part arrives.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WaitingMessage } from "../../shared/session-drafts.js";
import { setUploadStoreForTest, UploadStore } from "../upload-store.js";
import { COMPANION_SESSION_ID_HEADER } from "./auth.js";
import { createUploadRoutes } from "./uploads.js";

let root: string;
let store: UploadStore;
let app: ReturnType<typeof createUploadRoutes>;
let hostId: string | undefined;
const session = { id: "session-1", notifications: [] as never[], drafts: undefined as any };
const deliver = vi.fn(async (_sessionId: string, _message: any) => {});
const broadcast = vi.fn();

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers,
    ...(body === undefined
      ? {}
      : { body: body instanceof Uint8Array ? new Blob([new Uint8Array(body)]) : JSON.stringify(body) }),
  });
const part = (id: string, offset: number, text: string) =>
  send("PUT", `/uploads/${id}?offset=${offset}`, new TextEncoder().encode(text));
const start = (id: string, name: string, size: number, fingerprint = "f") =>
  send("POST", "/uploads", { id, name, size, fingerprint });
const kept = () => (session.drafts?.waitingMessages ?? []) as WaitingMessage[];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "upload-routes-"));
  store = new UploadStore({ root, freeBytes: async () => 2 ** 40 });
  setUploadStoreForTest(store);
  session.drafts = undefined;
  hostId = undefined;
  deliver.mockClear();
  broadcast.mockClear();
  app = createUploadRoutes({
    resolveId: (id: string) => id,
    launcher: {
      getSession: () => ({ hostId }),
      listSessions: () => [{ sessionId: session.id }],
    },
    wsBridge: {
      getSession: (id: string) => (id === session.id ? session : undefined),
      broadcastToSession: broadcast,
      persistSessionById: () => {},
      deliverUserMessage: deliver,
    },
  } as unknown as Parameters<typeof createUploadRoutes>[0]);
});

afterEach(async () => {
  for (const upload of await store.list()) await store.remove(upload.id);
  setUploadStoreForTest(null);
  await rm(root, { recursive: true, force: true });
});

const film = { id: "aaaaaaaa-0001", name: "IMG_0042.MOV", size: 6 };
const notes = { id: "aaaaaaaa-0002", name: "shot [1].txt", size: 2 };
const messagePath = "/sessions/session-1/waiting-messages/message-1";

describe("messages with files", () => {
  it("keeps a message until every file is there, then sends it with links to the originals", async () => {
    await start(film.id, film.name, film.size);
    // The second file waits its turn: the server doesn't know it yet when the message comes.
    const sent = await send("PUT", messagePath, {
      draft: { text: "Cut these", files: [film, notes] },
      threadKey: "q-7",
      questId: "q-7",
    });
    expect(await sent.json()).toEqual({ sent: false });
    expect(kept()).toMatchObject([{ id: "message-1", received: { [film.id]: 0 } }]);

    await part(film.id, 0, "abc");
    expect(kept()[0]!.received[film.id]).toBe(3);
    await part(film.id, 3, "def");
    expect(deliver).not.toHaveBeenCalled();
    await start(notes.id, notes.name, notes.size);
    await part(notes.id, 0, "hi");

    expect(kept()).toEqual([]);
    expect(broadcast).toHaveBeenLastCalledWith("session-1", { type: "waiting_messages_update", messages: [] });
    expect(deliver).toHaveBeenCalledTimes(1);
    const [sessionId, message] = deliver.mock.calls[0]!;
    const paths = await Promise.all([film, notes].map(async ({ id }) => (await store.get(id))!.path));
    expect(sessionId).toBe("session-1");
    expect(message).toMatchObject({
      type: "user_message",
      content: `Cut these\n\n[IMG_0042.MOV](<file:${paths[0]}>) (6 B)\n\n[shot (1).txt](<file:${paths[1]}>) (2 B)`,
      client_msg_id: "message-1",
      threadKey: "q-7",
      questId: "q-7",
      inputSource: "composer",
    });
    // The agent is told what the user need not read in their own message.
    expect(message.deliveryContent).toContain("Write your results elsewhere");
    expect(message.deliveryContent).not.toContain("takode cp");
  });

  it("sends at once when the files are there, and tells a session on another machine how to get them", async () => {
    hostId = "node-1";
    await start(film.id, film.name, film.size);
    await part(film.id, 0, "abcdef");
    const sent = await send("PUT", messagePath, { draft: { text: "", files: [film] } });
    expect(await sent.json()).toEqual({ sent: true });
    const { path } = (await store.get(film.id))!;
    expect(deliver.mock.calls[0]![1].deliveryContent).toMatch(new RegExp(`takode cp '.+:${path}' \\./`));
    expect(await store.get(film.id)).toMatchObject({ sessionId: "session-1" });
  });

  it("gives a waiting message back to the composer, and its files with it", async () => {
    await start(film.id, film.name, film.size);
    await part(film.id, 0, "abc");
    await send("PUT", messagePath, { draft: { text: "Cut this", files: [film] } });
    // While a message carries the file, taking it out of some old copy of the draft keeps it.
    await send("DELETE", `/uploads/${film.id}/unsent`);
    expect(await store.get(film.id)).not.toBeNull();

    const back = await send("DELETE", messagePath);
    expect(await back.json()).toMatchObject({ message: { draft: { text: "Cut this", files: [film] } } });
    expect(kept()).toEqual([]);
    expect((await send("DELETE", messagePath)).status).toBe(409);
    await part(film.id, 3, "def");
    expect(deliver).not.toHaveBeenCalled();
    await send("DELETE", `/uploads/${film.id}/unsent`);
    expect(await store.get(film.id)).toBeNull();
  });

  it("goes on with another version of the film when it is picked again", async () => {
    await start(film.id, film.name, film.size);
    await part(film.id, 0, "abc");
    await send("PUT", messagePath, { draft: { text: "", files: [film] } });
    await start(film.id, film.name, 4, "other");
    await part(film.id, 0, "WX");
    expect(kept()[0]).toMatchObject({ draft: { files: [{ ...film, size: 4 }] }, received: { [film.id]: 2 } });
    await part(film.id, 2, "YZ");
    expect(deliver).toHaveBeenCalledTimes(1);
  });
});

it("lets only the user manage uploads", async () => {
  await start(film.id, film.name, 0);
  const asAgent = { [COMPANION_SESSION_ID_HEADER]: "session-1" };
  expect((await send("DELETE", `/uploads/${film.id}`, undefined, asAgent)).status).toBe(403);
  expect((await send("GET", "/uploads", undefined, asAgent)).status).toBe(403);
  expect((await (await send("GET", "/uploads")).json()).uploads).toHaveLength(1);
  expect((await send("DELETE", `/uploads/${film.id}`)).status).toBe(200);
  expect((await send("DELETE", `/uploads/${film.id}`)).status).toBe(404);
});
