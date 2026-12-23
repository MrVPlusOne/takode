const TERMINAL_WINDOW_PREFIX = "#/terminal-window/";

/** Where a terminal starts: a folder on a machine (null for this server's). */
export interface TerminalPlace {
  cwd: string;
  hostId: string | null;
}

/** The page of a terminal window: `#/terminal-window/<name>`, with the folder and machine it starts in. */
export function terminalWindowHash(name: string, place: TerminalPlace | null): string {
  const params = new URLSearchParams();
  if (place) params.set("cwd", place.cwd);
  if (place?.hostId) params.set("host", place.hostId);
  return `${TERMINAL_WINDOW_PREFIX}${encodeURIComponent(name)}${params.size > 0 ? `?${params}` : ""}`;
}

/** The terminal a window's hash names and where it starts, or null for any other page. */
export function parseTerminalWindowHash(hash: string): { name: string; place: TerminalPlace | null } | null {
  if (!hash.startsWith(TERMINAL_WINDOW_PREFIX)) return null;
  const [path, query = ""] = hash.slice(TERMINAL_WINDOW_PREFIX.length).split("?");
  const name = decodeURIComponent(path ?? "");
  if (!name) return null;
  const params = new URLSearchParams(query);
  const cwd = params.get("cwd");
  return { name, place: cwd ? { cwd, hostId: params.get("host") } : null };
}
