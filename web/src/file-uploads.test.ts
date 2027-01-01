// @vitest-environment jsdom
/**
 * Uploading in parts from a phone: a lost connection goes on from what the server has, a refusal
 * stops with its reason, and files go up one after another.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ startUpload: vi.fn(), sendUploadPart: vi.fn() }));
vi.mock("./api/uploads.js", async (original) => ({ ...(await original<object>()), ...api }));

import { UploadPartTooLargeError, UploadRefusedError } from "./api/uploads.js";
import { cancelUpload, retryUpload, uploadFile, useFileUploads } from "./file-uploads.js";
import { useStore } from "./store.js";

/** What the server has of each file; `start` and `part` behave like the real routes. */
let server: Map<string, { size: number; received: number }>;
let online: boolean;
const status = (id: string) => useFileUploads.getState().uploads[id]?.status;
const film = (size: number) => new File([new Uint8Array(size)], "IMG_0042.MOV", { type: "video/quicktime" });

beforeEach(() => {
  server = new Map();
  online = true;
  useFileUploads.setState({ uploads: {} });
  api.startUpload.mockReset().mockImplementation(async ({ id, size }: { id: string; size: number }) => {
    if (!online) throw new Error("Connection lost");
    const upload = server.get(id) ?? { size, received: 0 };
    server.set(id, upload);
    return { received: upload.received, finished: upload.received === size };
  });
  api.sendUploadPart.mockReset().mockImplementation(async (id: string, offset: number, part: ArrayBuffer) => {
    if (!online) throw new Error("Connection lost");
    const upload = server.get(id)!;
    if (offset === upload.received) upload.received += part.byteLength;
    return { received: upload.received, finished: upload.received === upload.size };
  });
});

describe("uploadFile", () => {
  it("uploads in parts and marks the file in the draft that holds it", async () => {
    const size = 3 * 2 ** 20;
    useStore.getState().setComposerDraft("s1", {
      text: "",
      images: [],
      files: [{ id: "file-0001", name: "IMG_0042.MOV", size }],
    });
    uploadFile("file-0001", film(size));
    await vi.waitFor(() => expect(status("file-0001")).toBeUndefined());
    expect(server.get("file-0001")).toEqual({ size, received: size });
    expect(api.sendUploadPart.mock.calls.length).toBeGreaterThan(1);
    expect(useStore.getState().composerDrafts.get("s1")?.files?.[0]?.uploaded).toBe(true);
  });

  it("goes on from what the server has once the page is back", async () => {
    const size = 2 * 2 ** 20;
    const send = api.sendUploadPart.getMockImplementation()!;
    // The connection dies after the first part arrived but before its answer came back.
    api.sendUploadPart.mockImplementationOnce(async (...part: unknown[]) => {
      await send(...part);
      online = false;
      throw new Error("Connection lost");
    });
    uploadFile("file-0002", film(size));
    await vi.waitFor(() => expect(status("file-0002")).toBe("waiting"));
    const received = server.get("file-0002")!.received;
    expect(received).toBeGreaterThan(0);

    online = true;
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(status("file-0002")).toBeUndefined());
    expect(server.get("file-0002")!.received).toBe(size);
    expect(api.sendUploadPart.mock.calls[1]![1]).toBe(received);
  });

  it("sends smaller parts once a proxy refuses one as too large, and keeps to them for the next file", async () => {
    // nginx takes 1 MB per request unless told otherwise; parts grow past that on a fast connection.
    const limit = 2 ** 20;
    const send = api.sendUploadPart.getMockImplementation()!;
    api.sendUploadPart.mockImplementation(async (id: string, offset: number, part: ArrayBuffer) => {
      if (part.byteLength > limit) throw new UploadPartTooLargeError();
      return send(id, offset, part);
    });
    const size = 6 * 2 ** 20;
    uploadFile("file-0007", film(size));
    uploadFile("file-0008", film(size));
    await vi.waitFor(() => expect(status("file-0008")).toBeUndefined());
    expect(server.get("file-0007")!.received).toBe(size);
    expect(server.get("file-0008")!.received).toBe(size);
    const refused = api.sendUploadPart.mock.calls.filter(([, , part]) => part.byteLength > limit);
    expect(refused.length).toBeGreaterThan(0);
    expect(refused.every(([id]) => id === "file-0007")).toBe(true);
  });

  it("says so when a proxy refuses even small parts", async () => {
    api.sendUploadPart.mockRejectedValue(new UploadPartTooLargeError());
    uploadFile("file-0009", film(2 ** 20));
    await vi.waitFor(() => expect(status("file-0009")).toBe("failed"));
    expect(useFileUploads.getState().uploads["file-0009"]?.error).toContain("proxy");
  });

  it("stops with the server's reason, and Retry tries again", async () => {
    api.startUpload.mockRejectedValueOnce(new UploadRefusedError("Not enough disk space"));
    uploadFile("file-0003", film(10));
    await vi.waitFor(() => expect(status("file-0003")).toBe("failed"));
    expect(useFileUploads.getState().uploads["file-0003"]?.error).toBe("Not enough disk space");
    retryUpload("file-0003");
    await vi.waitFor(() => expect(status("file-0003")).toBeUndefined());
    expect(server.get("file-0003")!.received).toBe(10);
  });

  it("says so when the file itself can't be read, instead of trying forever", async () => {
    const gone = film(10);
    vi.spyOn(gone, "slice").mockReturnValue({ arrayBuffer: () => Promise.reject(new Error("NotReadable")) } as never);
    uploadFile("file-0004", gone);
    await vi.waitFor(() => expect(status("file-0004")).toBe("failed"));
    expect(api.startUpload).not.toHaveBeenCalled();
  });

  it("takes files one at a time, and a removed one makes way for the next", async () => {
    online = false;
    uploadFile("file-0005", film(10));
    uploadFile("file-0006", film(10));
    await vi.waitFor(() => expect(status("file-0005")).toBe("waiting"));
    expect(status("file-0006")).toBe("queued");
    online = true;
    cancelUpload("file-0005");
    await vi.waitFor(() => expect(server.get("file-0006")?.received).toBe(10));
    expect(server.has("file-0005")).toBe(false);
  });
});
