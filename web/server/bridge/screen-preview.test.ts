import { Hono } from "hono";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { CodexItemEventManager } from "../codex-item-event-manager.js";
import { registerSessionActivityPreviewRoute } from "../routes/session-activity-preview-route.js";
import type { WsBridge } from "../ws-bridge.js";
import { clearScreen, currentPicture, observeScreen, watchScreen } from "./screen-preview.js";

function fixture() {
  const session = { isGenerating: true, generationStartedAt: 1 };
  const manager = new CodexItemEventManager((message) => {
    if (message.type !== "assistant") return;
    // A result can be delivered after the leader started talking in another thread.
    const thread = message.message.content[0]?.type === "tool_use" ? "topic:original" : "main";
    observeScreen(session, message.message.content, thread, 100);
  }, {});
  function send(id: string, result: unknown, server = "node_repl") {
    const item = { type: "mcpToolCall", id, server, tool: "js", arguments: {} };
    manager.handleItemStarted({ item });
    manager.handleItemCompleted({ item: { ...item, status: "completed", result } });
  }
  const api = new Hono();
  registerSessionActivityPreviewRoute(api, {
    resolveId: (id) => (id === "worker" ? id : null),
    wsBridge: { getSession: () => session as ReturnType<WsBridge["getSession"]> },
  });
  return { api, session, send };
}

const image = { type: "image", mimeType: "image/jpeg", data: "YWJj" };
const native = {
  _meta: { "codex/toolSurface": { kind: "computerUse", app: { appId: "com.apple.Safari" } } },
  content: [image],
};
const browser = (fields: object) => ({
  _meta: { "codex/toolSurface": { kind: "browserUse", browserFamily: "chrome", ...fields } },
  content: [],
});

describe("Codex screen preview", () => {
  it("delivers only metadata to watchers and only the current picture to its URL", async () => {
    // The extension can supply a screenshot without any image in the MCP content.
    const { session, api, send } = fixture();
    const changed = vi.fn();
    const stop = watchScreen(session, changed);
    send("first", browser({ screenshot: { tabId: "tab", url: "data:image/jpeg;base64,YWJj" } }));
    expect(changed).toHaveBeenLastCalledWith({
      id: "first",
      label: "Chrome",
      threadKey: "topic:original",
      timestamp: 100,
    });
    const url = "/sessions/worker/screen-preview/first";
    const response = await api.request(`${url}?full=1`);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    expect(await response.text()).toBe("abc");
    expect((await api.request(url)).status).toBe(400);
    expect((await api.request(url.replace("worker", "other"))).status).toBe(404);
    send("read", browser({}));
    expect(changed).toHaveBeenCalledTimes(2);
    send("second", native);
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ id: "second", label: "Safari" }));
    expect((await api.request(url)).status).toBe(404);
    stop();
    clearScreen(session);
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it("fits a small preview to both dimensions and reserves original bytes for explicit full views", async () => {
    // The same portrait screenshot appears in a much shorter phone preview.
    const { api, send } = fixture();
    const data = await sharp({ create: { width: 600, height: 900, channels: 3, background: "teal" } })
      .png()
      .toBuffer();
    send("shot", browser({ screenshot: { url: `data:image/png;base64,${data.toString("base64")}` } }));
    const url = "/sessions/worker/screen-preview/shot";
    const response = await api.request(`${url}?width=400&height=300`);
    const thumb = Buffer.from(await response.arrayBuffer());
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(await sharp(thumb).metadata()).toMatchObject({ width: 200, height: 300 });
    expect(thumb.byteLength).toBeLessThan(data.byteLength);
    expect(Buffer.from(await (await api.request(`${url}?full=1`)).arrayBuffer())).toEqual(data);
  });

  it("handles native image wrappers and clears a closed tab or stopped turn", () => {
    // Real native captures can be wrapped once by the MCP transport.
    const { session, send } = fixture();
    send("wrapped", { content: [{ type: "text", text: JSON.stringify(native) }] });
    expect(currentPicture(session)?.label).toBe("Safari");
    send("chrome", browser({ screenshot: { url: "data:image/png;base64,YQ==" } }));
    send("close", browser({ openTabIds: [] }));
    expect(currentPicture(session)).toBeNull();
    send("later", native);
    session.isGenerating = false;
    expect(currentPicture(session)).toBeNull();
    session.isGenerating = true;
    session.generationStartedAt = 2;
    expect(currentPicture(session)).toBeNull();
  });

  it("does not mistake unrelated tools, unmarked images or external links for a screen", () => {
    // Returning an image by itself is common for files and generated artwork.
    const { session, send } = fixture();
    send("foreign", native, "files");
    send("ordinary", { content: [image] });
    send("url", browser({ screenshot: { url: "https://example.org/file.jpg" } }));
    expect(currentPicture(session)).toBeNull();
  });
});
