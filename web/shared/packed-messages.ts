/**
 * How the server sends larger messages to a browser: compressed, and cut into small binary frames.
 *
 * - Bun's own WebSocket compression barely compresses (its dedicated compressor shrinks JSON by a third
 *   where zlib shrinks it to a fifth), and its shared one breaks Safari.
 * - A browser tells a page about a message only once all of it is there. On a slow connection a
 *   message of a megabyte looks like silence; its frames show that the connection works.
 *
 * Each frame starts with one byte: `MORE` while others follow, `LAST` for the message's last one.
 */
export const PACKED_FRAME_MORE = 1;
export const PACKED_FRAME_LAST = 0;
/** Bytes of a message in one frame: about a second at 8 KB/s. */
export const PACKED_FRAME_BYTES = 8 * 1024;
/** Named in the socket's address by a browser that can unpack. */
export const PACKED_MESSAGES_PARAM = "packed";
