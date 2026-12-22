import { Hono, type Context } from "hono";
import { HOST_PART_BYTES } from "../../shared/host-protocol.js";
import { FILE_PART_GZIP_HEADER, FILE_SIZE_HEADER } from "../../shared/host-files.js";
import { keepConnectionOpen } from "../http-idle-timeout.js";
import { HostExecError } from "../remote-host/host-exec.js";
import { isLinkTrouble } from "../remote-host/host-files.js";
import type { RouteContext } from "./context.js";

/**
 * Routes for `takode cp`: files on registered hosts and the coordinator's own
 * machine, read and written in parts. Each request stands alone, so the CLI
 * asks again for a part that a dropped link or a restart lost. Whoever may run
 * commands on a machine (`takode exec`) may copy files there.
 */
export function createHostFilesRoutes(ctx: RouteContext) {
  const api = new Hono();

  /** Answer with what `act` does on the machine the request names. */
  const onMachine = async (
    c: Context,
    name: unknown,
    /** 503 for requests the CLI repeats until the machine is back. */
    offlineStatus: 409 | 503,
    act: (machine: { id: string; name: string }, files: NonNullable<ExecOption>["files"]) => Promise<Response>,
  ): Promise<Response> => {
    const auth = ctx.authenticateTakodeCaller(c);
    if ("response" in auth) return auth.response;
    const exec = ctx.options?.hostExec;
    if (!exec) return c.json({ error: "takode cp is not available on this server" }, 503);
    if (typeof name !== "string" || !name.trim()) return c.json({ error: "host is required" }, 400);
    try {
      return await act(await exec.machineForFiles(name.trim(), c.req.raw.signal), exec.files);
    } catch (error) {
      if (error instanceof HostExecError)
        return c.json({ error: error.message }, error.status === 409 ? offlineStatus : error.status);
      // The machine's own message, such as a missing file or a full disk.
      const message = error instanceof Error ? error.message : String(error);
      return c.json({ error: message }, isLinkTrouble(error) ? 503 : 400);
    }
  };

  /** What is at a path; `wait=1` once a copy is under way, which outlasts an offline machine. */
  api.get("/takode/files/info", (c) =>
    onMachine(c, c.req.query("host"), c.req.query("wait") === "1" ? 503 : 409, async (machine, files) => {
      const path = c.req.query("path");
      if (path === undefined) return c.json({ error: "path is required" }, 400);
      return c.json(await files.info(machine.id, path || "~"));
    }),
  );

  api.get("/takode/files/part", (c) =>
    onMachine(c, c.req.query("host"), 503, async (machine, files) => {
      const path = c.req.query("path");
      const offset = parseOffset(c.req.query("offset"));
      if (!path || offset === null) return c.json({ error: "path and offset are required" }, 400);
      const part = await files.readPart(machine.id, path, offset, HOST_PART_BYTES);
      return new Response(Buffer.from(part.data, "base64"), {
        headers: {
          "Content-Type": "application/octet-stream",
          [FILE_SIZE_HEADER]: String(part.size),
          ...(part.gzip ? { [FILE_PART_GZIP_HEADER]: "1" } : {}),
        },
      });
    }),
  );

  api.post("/takode/files/part", (c) =>
    onMachine(c, c.req.query("host"), 503, async (machine, files) => {
      const path = c.req.query("path");
      const offset = parseOffset(c.req.query("offset"));
      if (!path || offset === null) return c.json({ error: "path and offset are required" }, 400);
      const data = Buffer.from(await c.req.arrayBuffer());
      if (data.length > HOST_PART_BYTES) return c.json({ error: "The part is too large" }, 400);
      const gzip = c.req.header(FILE_PART_GZIP_HEADER) === "1";
      await files.writePart(machine.id, path, offset, { data: data.toString("base64"), ...(gzip ? { gzip } : {}) });
      return c.json({ ok: true });
    }),
  );

  api.post("/takode/files/finish", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    return onMachine(c, body.host, 503, async (machine, files) => {
      const { part, path, size, sha256, mode } = body;
      if (
        typeof part !== "string" ||
        typeof path !== "string" ||
        typeof size !== "number" ||
        typeof sha256 !== "string"
      )
        return c.json({ error: "part, path, size and sha256 are required" }, 400);
      keepConnectionOpen(c.req.raw);
      const written = await files.finish(machine.id, {
        part,
        path,
        size,
        sha256,
        ...(typeof mode === "number" ? { mode } : {}),
      });
      console.log(`[host-files] ${size} bytes copied to ${machine.name}:${written}`);
      return c.json({ path: written });
    });
  });

  return api;
}

type ExecOption = NonNullable<RouteContext["options"]>["hostExec"];

function parseOffset(value: string | undefined): number | null {
  const offset = Number(value ?? Number.NaN);
  return Number.isSafeInteger(offset) && offset >= 0 ? offset : null;
}
