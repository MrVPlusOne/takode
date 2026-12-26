import { deflateSync } from "node:zlib";
import { PACKED_FRAME_BYTES, PACKED_FRAME_LAST, PACKED_FRAME_MORE } from "../../shared/packed-messages.js";

/** Near the best size at half its time: 2.6 MB take about 30 ms. */
const DEFLATE_LEVEL = 4;

/** The last message packed: a broadcast sends the same one to every browser. */
let latest: { json: string; frames: Uint8Array[] } | null = null;

/** The binary frames that carry `json` to a browser (`shared/packed-messages.ts`). */
export function packBrowserMessage(json: string): Uint8Array[] {
  if (latest?.json === json) return latest.frames;
  const packed = deflateSync(json, { level: DEFLATE_LEVEL });
  const frames: Uint8Array[] = [];
  for (let at = 0; at < packed.length; at += PACKED_FRAME_BYTES) {
    const part = packed.subarray(at, at + PACKED_FRAME_BYTES);
    const frame = new Uint8Array(part.length + 1);
    frame[0] = at + part.length < packed.length ? PACKED_FRAME_MORE : PACKED_FRAME_LAST;
    frame.set(part, 1);
    frames.push(frame);
  }
  latest = { json, frames };
  return frames;
}
