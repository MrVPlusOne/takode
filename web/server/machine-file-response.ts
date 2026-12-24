import { byteRangeResponse } from "./byte-range-response.js";
import { hostFileRange } from "./remote-host/host-file-cache.js";
import type { MachineFileStat } from "./remote-host/session-machine.js";

/**
 * A file from the machine that holds it (null for this one), whole or as the byte range the request
 * asks for. Nothing is read ahead of the browser, so a video costs what is watched of it: a remote
 * file comes in small blocks, and the phone's relay passes bytes on instead of collecting them.
 */
export function machineFileResponse(
  request: Request,
  hostId: string | null | undefined,
  path: string,
  info: Pick<MachineFileStat, "size" | "mtimeMs">,
  headers: Record<string, string>,
): Response {
  // Browsers join parts they kept to new ones only under the same strong ETag.
  const etag = `"${info.size}-${Math.trunc(info.mtimeMs)}"`;
  const ifRange = request.headers.get("If-Range");
  return byteRangeResponse(
    (start, end) => (hostId ? hostFileRange(hostId, path, info, start, end) : Bun.file(path).slice(start, end)),
    info.size,
    // A browser holding parts of an older version of the file needs all of the new one.
    ifRange && ifRange !== etag ? null : request.headers.get("Range"),
    // nginx, the relay's web server, would otherwise fetch a whole film for a browser that reads a little of it.
    { ...headers, ETag: etag, "X-Accel-Buffering": "no" },
  );
}
