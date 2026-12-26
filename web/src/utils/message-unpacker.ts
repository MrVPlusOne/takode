import { PACKED_FRAME_LAST } from "../../shared/packed-messages.js";

/** Whether this browser can unpack what the server packs (Safari since 16.4). */
export const CAN_UNPACK_MESSAGES = typeof DecompressionStream === "function";

/**
 * Turns what a socket receives back into messages, in the order they were sent. Unpacking is
 * asynchronous, so what arrives meanwhile waits its turn; with nothing to unpack a message is
 * delivered at once.
 */
export class MessageUnpacker {
  private parts: Uint8Array<ArrayBuffer>[] = [];
  /** Messages received and not delivered yet. */
  private waiting = 0;
  private last: Promise<void> = Promise.resolve();

  constructor(
    private readonly deliver: (text: string) => void,
    /** A message could not be unpacked, so the ones after it build on something missing. */
    private readonly onBroken: (error: unknown) => void,
  ) {}

  receive(data: string | ArrayBuffer): void {
    if (typeof data === "string") {
      if (this.waiting === 0) this.deliver(data);
      else this.enqueue(data);
      return;
    }
    const frame = new Uint8Array(data);
    this.parts.push(frame.subarray(1));
    if (frame[0] !== PACKED_FRAME_LAST) return;
    const parts = this.parts;
    this.parts = [];
    this.enqueue(unpack(parts));
  }

  private enqueue(message: string | Promise<string>): void {
    this.waiting += 1;
    // Its failure is dealt with when its turn comes.
    if (typeof message !== "string") message.catch(() => {});
    this.last = this.last.then(async () => {
      let text: string;
      try {
        text = await message;
      } catch (error) {
        this.waiting -= 1;
        this.onBroken(error);
        return;
      }
      this.waiting -= 1;
      this.deliver(text);
    });
  }
}

function unpack(parts: Uint8Array<ArrayBuffer>[]): Promise<string> {
  const packed = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let at = 0;
  for (const part of parts) {
    packed.set(part, at);
    at += part.length;
  }
  return new Response(new Response(packed).body!.pipeThrough(new DecompressionStream("deflate"))).text();
}
