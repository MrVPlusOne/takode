import type { Server } from "bun";
import { COMPANION_CLIENT_IP_HEADER } from "./routes/auth.js";

/**
 * Seconds an HTTP connection to the server may send nothing before Bun closes
 * it. Bun's default, 10 s, closed every request that waits longer for an
 * answer, such as `takode exec`'s long polls (`MAX_WAIT_SECONDS`), so a
 * foreground `takode exec` running more than about two minutes failed with
 * "socket connection was closed unexpectedly". 255 s is Bun's maximum.
 */
export const HTTP_IDLE_TIMEOUT_SECONDS = 255;

/** The request Bun received behind each request the app handles, for {@link keepConnectionOpen}. */
const received = new WeakMap<Request, { request: Request; server: Server<unknown> }>();

/**
 * The request the app handles for `request`: tagged with the client's IP so
 * routes can tell loopback browser access from network clients.
 */
export function requestForApp(request: Request, server: Server<unknown>): Request {
  const requestIp = typeof server.requestIP === "function" ? server.requestIP(request) : null;
  const headers = new Headers(request.headers);
  headers.delete(COMPANION_CLIENT_IP_HEADER);
  if (requestIp?.address) headers.set(COMPANION_CLIENT_IP_HEADER, requestIp.address);
  const forApp = new Request(request, { headers });
  received.set(forApp, { request, server });
  return forApp;
}

/**
 * Lift the idle timeout for a request whose answer can take longer than
 * {@link HTTP_IDLE_TIMEOUT_SECONDS}, such as creating a session, whose
 * worktree checkout can take minutes. The route still answers when its work
 * ends; until then the caller waits instead of losing the connection.
 */
export function keepConnectionOpen(request: Request): void {
  const entry = received.get(request);
  entry?.server.timeout(entry.request, 0);
}
