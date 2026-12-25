import { mkdir, mkdtemp, readdir, readFile, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { fileLinkVersion } from "../../shared/file-link-download.js";
import { compressApiJson } from "../browser-response-compression.js";
import { FakeHostLink } from "../test-fixtures/fake-host-link.js";
import { HostAgent } from "../remote-host/host-agent.js";
import { cleanHostFileCache } from "../remote-host/host-file-cache.js";
import { HostLinkManager } from "../remote-host/host-link-manager.js";
import { configureRemoteMachines } from "../remote-host/session-machine.js";
import type { RouteContext } from "./context.js";
import { createFileLinkBytesRoutes } from "./file-link-bytes.js";

const MB = 1024 * 1024;

/**
 * Linked files for the viewer's player and for downloads, from this machine or a session's remote
 * host. The "remote" host is an in-process HostAgent reached only through the host link, so its
 * `file_read` requests show what a player or download costs that link.
 */
describe("file-link bytes: media and download", () => {
  const hostId = "host-1";
  let manager: HostLinkManager;
  let agent: HostAgent;
  let dir: string;
  let routes: Hono;
  let revokeAll: () => void;

  const url = (kind: "media" | "download", path: string, options: { remote?: boolean; v?: string } = {}) =>
    `/api/fs/file-link/${kind}?path=${encodeURIComponent(path)}&isRelative=0&sessionId=${options.remote ? "remote" : "local"}${
      options.v ? `&v=${options.v}` : ""
    }`;
  const get = async (address: string, range?: string) =>
    routes.request(address, range ? { headers: { Range: range } } : {});

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), "file-link-bytes-")));
    manager = new HostLinkManager();
    configureRemoteMachines(manager);
    agent = new HostAgent({
      coordinatorUrl: "http://coordinator.test",
      token: "token",
      apiProxyPort: 45_678,
      log: () => {},
      connect: () => new FakeHostLink(manager, hostId).agentSide,
    });
    agent.start();
    await vi.waitFor(() => expect(manager.status(hostId).online).toBe(true));
    const session = (host_id?: string) => ({ state: { cwd: dir, repo_root: dir, is_worktree: false, host_id } });
    const sessions: Record<string, unknown> = { local: session(), remote: session(hostId) };
    ({ routes, revokeAll } = createFileLinkBytesRoutes(
      { getSession: (id: string) => sessions[id] } as unknown as RouteContext["wsBridge"],
      { hostName: async () => "devbox" },
    ));
  });

  afterEach(async () => {
    agent.stop();
    configureRemoteMachines(null);
    await rm(dir, { recursive: true, force: true });
    await rm(join(homedir(), ".companion", "remote-host-cache"), { recursive: true, force: true });
  });

  /** The parts of files the host was asked for so far. */
  const hostReads = (request: { mock: { calls: unknown[][] } }) =>
    request.mock.calls
      .map(([, message]) => message as { kind: string; offset: number; length: number })
      .filter(({ kind }) => kind === "file_read");

  // An iPhone first asks for bytes 0-1, and refuses the video unless exactly those come back. The
  // API's middleware makes Hono rebuild answers, after which Bun sent the file to its end for any
  // range, with no length. So this goes over real HTTP, mounted as the server mounts it.
  it("answers a range with exactly its bytes and their length, over HTTP", async () => {
    const file = join(dir, "film.mp4");
    await writeFile(file, Buffer.alloc(3 * MB, "a"));
    const app = new Hono();
    app.route("/", routes);
    app.use("/api/*", cors());
    app.use("/api/*", compressApiJson);
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => app.fetch(request) });
    try {
      for (const [range, length] of [
        ["bytes=0-1", 2],
        ["bytes=100-2097251", 2 * MB],
        ["bytes=0-", 3 * MB],
      ] as const) {
        const response = await fetch(new URL(url("media", file), server.url), { headers: { Range: range } });
        expect(response.status, range).toBe(206);
        expect(response.headers.get("content-length"), range).toBe(String(length));
        expect((await response.arrayBuffer()).byteLength, range).toBe(length);
      }
    } finally {
      await server.stop(true);
    }
  });

  it("is mounted ahead of the API's middleware", async () => {
    const source = await readFile(new URL("../index.ts", import.meta.url), "utf-8");
    const mounted = source.indexOf('app.route("/", fileLinkBytes.routes)');
    expect(mounted).toBeGreaterThan(-1);
    expect(mounted).toBeLessThan(source.indexOf('app.use("/api/*"'));
  });

  // Other files are never served raw, with a type a browser would run, from Takode's origin.
  it("serves a linked video with its type and byte ranges, and nothing but media", async () => {
    const file = join(dir, "clip.mp4");
    await writeFile(file, "0123456789");

    const whole = await get(url("media", file));
    expect(whole.status).toBe(200);
    expect(whole.headers.get("content-type")).toBe("video/mp4");
    expect(whole.headers.get("accept-ranges")).toBe("bytes");
    expect(whole.headers.get("content-disposition")).toContain("inline");
    expect(await whole.text()).toBe("0123456789");

    const part = await get(url("media", file), "bytes=2-5");
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(await part.text()).toBe("2345");

    await writeFile(join(dir, "notes.txt"), "text");
    expect((await get(url("media", join(dir, "notes.txt")))).status).toBe(400);
    expect((await get(url("media", join(dir, "missing.mov")))).status).toBe(404);
  });

  // A link naming the file's version may be kept by the browser, so a watched video is not fetched
  // again to save it; once the file changed, or without a version, nothing is kept.
  it("lets a browser keep only the version of a file its link names", async () => {
    const file = join(dir, "clip.mp4");
    await writeFile(file, "0123456789");
    await utimes(file, 1_700_000_000, 1_700_000_000);
    const v = fileLinkVersion({ size: 10, modifiedAt: 1_700_000_000_000 });
    const kept = await get(url("media", file, { v }));
    expect(kept.headers.get("cache-control")).toBe("private, max-age=86400");
    expect((await get(url("media", file))).headers.get("cache-control")).toBe("private, no-store");

    await utimes(file, 1_700_000_100, 1_700_000_100);
    expect((await get(url("media", file, { v }))).headers.get("cache-control")).toBe("private, no-store");
    // Parts kept of the old version must not be joined with parts of the new one.
    const joined = await routes.request(url("media", file, { v }), {
      headers: { Range: "bytes=2-5", "If-Range": kept.headers.get("etag")! },
    });
    expect(joined.status).toBe(200);
  });

  // It is an attachment of no type, with a sandbox CSP and nosniff, so even an HTML file is saved
  // rather than run as a Takode page.
  it("serves a linked file as a download of its original bytes and name", async () => {
    await writeFile(join(dir, "page (1).html"), "<script>alert(1)</script>");
    await writeFile(join(dir, "résumé.txt"), "cv");

    const page = await get(url("download", join(dir, "page (1).html")));
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toBe("application/octet-stream");
    expect(page.headers.get("content-disposition")).toBe(
      `attachment; filename="page (1).html"; filename*=UTF-8''page%20%281%29.html`,
    );
    expect(page.headers.get("content-security-policy")).toBe("sandbox");
    expect(page.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await page.text()).toBe("<script>alert(1)</script>");

    // Non-ASCII names keep their real name in filename* and fall back to underscores in filename.
    const named = await get(url("download", join(dir, "résumé.txt")));
    expect(named.headers.get("content-disposition")).toBe(
      `attachment; filename="r_sum_.txt"; filename*=UTF-8''r%C3%A9sum%C3%A9.txt`,
    );
    expect((await get(url("download", dir))).status).toBe(400);
    expect((await get(url("download", join(dir, "gone.txt")))).status).toBe(404);
  });

  // The film is larger than what a jump into it should cost: only the blocks around what the player
  // asks for cross the host link, once, and downloading later fetches only the rest.
  it("streams a remote file in parts, and fetches no part twice", async () => {
    const film = Buffer.alloc(12 * MB);
    for (let i = 0; i < film.length; i += 4) film.writeUInt32LE(i, i);
    const file = join(dir, "film.mp4");
    await writeFile(file, film);
    const request = vi.spyOn(manager, "request");
    const range = async (start: number, end: number) => {
      const response = await get(url("media", file, { remote: true }), `bytes=${start}-${end}`);
      expect(response.status).toBe(206);
      expect(Buffer.from(await response.arrayBuffer()).equals(film.subarray(start, end + 1))).toBe(true);
    };
    // A player's first requests arrive together and share what they fetch.
    await Promise.all([range(0, 1), range(100, 200), range(MB - 10, MB + 10)]);
    await range(9 * MB + 5, 9 * MB + 50);
    const watched = hostReads(request);
    expect(watched.reduce((sum, read) => sum + read.length, 0)).toBe(3 * MB);

    const whole = await get(url("download", file, { remote: true }));
    expect(Buffer.from(await whole.arrayBuffer()).equals(film)).toBe(true);
    const offsets = hostReads(request).map((read) => read.offset);
    expect(new Set(offsets).size).toBe(offsets.length);
    expect(hostReads(request).reduce((sum, read) => sum + read.length, 0)).toBe(12 * MB);
  });

  // A browser asks for everything from where it plays and reads only what it needs for now.
  it("fetches little ahead of a reader that stops", async () => {
    const file = join(dir, "film.webm");
    await writeFile(file, Buffer.alloc(20 * MB));
    const request = vi.spyOn(manager, "request");
    const response = await get(url("media", file, { remote: true }), "bytes=0-");
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(hostReads(request).reduce((sum, read) => sum + read.length, 0)).toBeLessThanOrEqual(4 * MB);
  });

  it("names the host that is offline", async () => {
    agent.stop();
    await vi.waitFor(() => expect(manager.status(hostId).online).toBe(false));
    const response = await get(url("media", join(dir, "film.mp4"), { remote: true }));
    expect(response.status).toBe(503);
    expect(await response.text()).toBe("The file is on devbox, which is offline.");
  });

  // The iPhone's Home Screen app hands large files to Safari, which has no login of its own: the
  // page's address is the credential, for this one file, until it expires or logins are revoked.
  it("serves a page that downloads one file without a login, until logins are revoked", async () => {
    const file = join(dir, "比火还老的东西.mp4");
    await writeFile(file, "0123456789");
    const mint = (path: string) =>
      routes.request(`/api/fs/file-link/save-page?path=${encodeURIComponent(path)}&isRelative=0`, { method: "POST" });
    expect((await mint(join(dir, "gone.mp4"))).status).toBe(404);
    const { path } = (await (await mint(file)).json()) as { path: string };
    // Outside the paths the login gate protects.
    expect(path).toMatch(/^\/file-save\/[0-9a-f-]{36}$/);

    const page = await get(path);
    expect(page.status).toBe(200);
    const text = await page.text();
    expect(text).toContain("比火还老的东西.mp4");
    expect(text).toContain(`href="${path}/file"`);
    expect(text).toContain("Save Video");

    // Written again since: the download is the file as it is now.
    await writeFile(file, "a longer film");
    const saved = await get(`${path}/file`);
    expect(saved.headers.get("content-disposition")).toContain("attachment");
    expect(await saved.text()).toBe("a longer film");
    expect((await get(`${path}/file`, "bytes=2-7")).status).toBe(206);

    revokeAll();
    expect((await get(path)).status).toBe(404);
    expect((await get(`${path}/file`)).status).toBe(404);
  });

  // A file's name goes into the page as text.
  it("escapes the file's name on its page", async () => {
    const file = join(dir, "<b>&.txt");
    await writeFile(file, "x");
    const minted = await routes.request(`/api/fs/file-link/save-page?path=${encodeURIComponent(file)}&isRelative=0`, {
      method: "POST",
    });
    const text = await (await get(((await minted.json()) as { path: string }).path)).text();
    expect(text).toContain("&lt;b&gt;&amp;.txt");
    expect(text).not.toContain("<b>&");
  });

  // Kept parts of remote files clear themselves: what nobody used for days, then the longest unused.
  it("clears kept remote files by age and size", async () => {
    const cache = join(homedir(), ".companion", "remote-host-cache", hostId);
    await mkdir(join(cache, "film.blocks"), { recursive: true });
    const keep = async (name: string, daysAgo: number) => {
      await writeFile(join(cache, name), Buffer.alloc(100));
      const usedAt = Date.now() / 1_000 - daysAgo * 86_400;
      await utimes(join(cache, name), usedAt, usedAt);
    };
    await keep("picture.png", 5);
    await keep("film.blocks/0", 2);
    await keep("film.blocks/1", 1);
    await keep("film.blocks/2", 0);
    await cleanHostFileCache({ maxUnusedMs: 3 * 86_400_000, maxBytes: 200 });
    expect((await readdir(join(cache, "film.blocks"))).sort()).toEqual(["1", "2"]);
    expect(await readdir(cache)).toEqual(["film.blocks"]);
  });
});
