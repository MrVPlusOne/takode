import { Hono } from "hono";
import { MAX_QUIET_MS, type QuietModeView } from "../../shared/quiet-mode.js";
import type { QuietMode } from "../quiet-mode.js";
import type { UserPresence } from "../user-presence.js";

/** Reads and sets quiet mode (`server/quiet-mode.ts`), for the UI and `takode quiet`. */
export function createQuietModeRoutes(services: { quietMode: QuietMode; userPresence: Pick<UserPresence, "status"> }) {
  const api = new Hono();
  const view = (): QuietModeView => ({
    quiet: services.quietMode.current(),
    usualReturnAt: nextHourAt(services.userPresence.status().usualAway?.toHour, Date.now()),
  });

  api.get("/quiet", (c) => c.json(view()));

  api.post("/quiet", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const by = body?.by === "agent" ? "agent" : "user";
    if (body?.on === false) {
      services.quietMode.turnOff();
      return c.json(view());
    }
    if (body?.on !== true) return c.json({ error: "on must be true or false" }, 400);
    const until = body.until;
    const now = Date.now();
    if (until !== undefined && !(Number.isFinite(until) && until > now && until - now <= MAX_QUIET_MS)) {
      return c.json({ error: "until must be a time in the next two weeks (epoch milliseconds)" }, 400);
    }
    services.quietMode.turnOn(until, by);
    return c.json(view());
  });
  return api;
}

/** The next time it is `hour` o'clock, local server time. */
function nextHourAt(hour: number | undefined, now: number): number | null {
  if (hour === undefined) return null;
  const at = new Date(now);
  at.setHours(hour, 0, 0, 0);
  if (at.getTime() <= now) at.setDate(at.getDate() + 1);
  return at.getTime();
}
