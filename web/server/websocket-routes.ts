import { HOST_LINK_PATH } from "../shared/host-protocol.js";
import { PACKED_MESSAGES_PARAM } from "../shared/packed-messages.js";

export type WebSocketRouteMatch =
  | { kind: "browser"; sessionId: string; packed: boolean }
  | { kind: "terminal"; terminalId: string; client: string; from: number | null; takesOver: boolean }
  | { kind: "host" };

function decodePathSegment(segment: string): string | null {
  try {
    const decoded = decodeURIComponent(segment);
    return decoded && !decoded.includes("/") ? decoded : null;
  } catch {
    return null;
  }
}

export function matchWebSocketRoute(pathname: string, params = new URLSearchParams()): WebSocketRouteMatch | null {
  const browserMatch = pathname.match(/^\/ws\/browser\/([^/]+)$/);
  if (browserMatch) {
    const sessionId = decodePathSegment(browserMatch[1]!);
    if (sessionId) return { kind: "browser", sessionId, packed: params.get(PACKED_MESSAGES_PARAM) === "1" };
  }

  const terminalMatch = pathname.match(/^\/ws\/terminal\/([a-f0-9-]+)$/);
  if (terminalMatch) {
    const from = params.get("from");
    return {
      kind: "terminal",
      terminalId: terminalMatch[1]!,
      client: params.get("client") ?? "",
      from: from && /^\d+$/.test(from) ? Number(from) : null,
      takesOver: params.get("window") === "1",
    };
  }

  if (pathname === HOST_LINK_PATH) return { kind: "host" };

  return null;
}
