import { createHash } from "node:crypto";
import { chmod, mkdir, open, realpath, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { HOST_PART_BYTES, type FilePart, type HostRequest, type HostResponse } from "../../shared/host-protocol.js";
import { fileChunks } from "./file-chunks.js";

/**
 * The host's side of copying files in parts (`HostFiles` is the
 * coordinator's): each request stands alone, so a copy goes on after the link
 * or the coordinator was away.
 */

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

type FileRequest = Extract<HostRequest, { kind: `file_${string}` }>;

export async function performFileRequest(request: FileRequest): Promise<HostResponse> {
  const path = hostPath(request.path);
  switch (request.kind) {
    case "file_info": {
      const info = await statOrNull(path);
      return {
        kind: "file_info",
        path,
        info: info && {
          size: info.size,
          mode: info.mode & 0o777,
          mtimeMs: info.mtimeMs,
          isFile: info.isFile(),
          isDirectory: info.isDirectory(),
          realPath: await realpath(path),
        },
      };
    }
    case "file_read": {
      const handle = await open(path, "r");
      try {
        const buffer = Buffer.alloc(Math.min(request.length, HOST_PART_BYTES));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, request.offset);
        const part = await packPart(buffer.subarray(0, bytesRead));
        return { kind: "file_read", size: (await handle.stat()).size, ...part };
      } finally {
        await handle.close();
      }
    }
    case "file_write": {
      await mkdir(dirname(path), { recursive: true });
      // Not "w", which would empty the parts already there.
      const handle = await open(path, "r+").catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        // Private until it is complete and gets its own mode.
        return open(path, "a", 0o600).then(async (created) => {
          await created.close();
          return open(path, "r+");
        });
      });
      try {
        const data = await unpackPart(request);
        await handle.write(data, 0, data.length, request.offset);
      } finally {
        await handle.close();
      }
      return { kind: "file_write" };
    }
    case "file_finish": {
      // Asked again while it is still at work, because the link dropped: both get the one answer.
      const part = hostPath(request.part);
      let finish = finishing.get(part);
      if (!finish) {
        finish = finishFile(request, part, path).finally(() => finishing.delete(part));
        finishing.set(part, finish);
      }
      await finish;
      return { kind: "file_finish", path };
    }
  }
}

/** Finished files being checked and put in place, by their unfinished path. */
const finishing = new Map<string, Promise<void>>();

async function finishFile(
  request: Extract<FileRequest, { kind: "file_finish" }>,
  part: string,
  path: string,
): Promise<void> {
  // Asked again after the answer was lost: it is in place already.
  if (request.size > 0 && !(await statOrNull(part))) {
    const placed = await statOrNull(path);
    if (placed?.size === request.size && (await sha256(path)) === request.sha256) return;
  }
  // An empty file has no parts.
  if (request.size === 0) {
    await mkdir(dirname(part), { recursive: true });
    await writeFile(part, "", { mode: 0o600 });
  }
  const { size } = await stat(part);
  if (size !== request.size) throw new Error(`${part} has ${size} of ${request.size} bytes`);
  if ((await sha256(part)) !== request.sha256) throw new Error(`${part} does not match the source`);
  if (request.mode !== undefined) await chmod(part, request.mode);
  await rename(part, path);
}

/** A part as it travels: gzipped when that saves something. */
export async function packPart(data: Buffer): Promise<FilePart> {
  const zipped = await gzipAsync(data, { level: 1 });
  if (zipped.length > data.length * 0.95) return { data: data.toString("base64") };
  return { data: zipped.toString("base64"), gzip: true };
}

export async function unpackPart(part: FilePart): Promise<Buffer> {
  const data = Buffer.from(part.data, "base64");
  return part.gzip ? gunzipAsync(data) : data;
}

/** The unfinished file a copy to `path` writes, next to it so putting it in place is one rename. */
export function partPath(path: string, id: string): string {
  return `${dirname(path)}/.${basename(path)}.takode-part-${id}`;
}

export async function sha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of fileChunks(path)) hash.update(chunk);
  return hash.digest("hex");
}

/** An absolute path; a relative one or a leading `~` is in the user's home. */
function hostPath(path: string): string {
  return resolve(homedir(), path === "~" || path.startsWith("~/") ? `.${path.slice(1)}` : path);
}

async function statOrNull(path: string) {
  return stat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  });
}
