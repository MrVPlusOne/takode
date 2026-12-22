import { Hono } from "hono";
import { DEVICE_KINDS, type DeviceKind } from "../user-presence.js";
import type { UserAttentionServices } from "../user-attention-services.js";

/** The longest absence the user can declare: two weeks. */
const MAX_AWAY_MS = 14 * 24 * 3_600_000;

/**
 * The user's presence. Browsers report a tap or key press in a Takode window (at most about once a
 * minute, with their kind of device), which postpones follow-up reminders and counts as online time.
 * Agents read one status line (`takode user status`) and record an absence the user announced
 * (`takode user away`, `takode user back`), which also turns quiet mode on until then.
 */
export function createUserActivityRoutes(
  services: Pick<UserAttentionServices, "needsInputReminders" | "userPresence" | "userStatusLine" | "quietMode">,
) {
  const api = new Hono();
  api.post("/user-activity", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const device = DEVICE_KINDS.includes(body?.device) ? (body.device as DeviceKind) : undefined;
    services.needsInputReminders.recordUserActivity();
    services.userPresence.recordActivity(Date.now(), device);
    return c.json({ ok: true });
  });

  api.get("/user/status", (c) => c.json({ status: services.userPresence.status(), line: services.userStatusLine() }));

  api.post("/user/away", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const until = body?.until;
    const now = Date.now();
    if (typeof until !== "number" || !Number.isFinite(until) || until <= now || until - now > MAX_AWAY_MS) {
      return c.json({ error: "until must be a time in the next two weeks (epoch milliseconds)" }, 400);
    }
    const note = typeof body.note === "string" ? body.note.slice(0, 2_000) : undefined;
    const away = services.userPresence.setAway(until, note);
    services.quietMode.followAway(until);
    return c.json({ away, quiet: services.quietMode.current(), line: services.userStatusLine() });
  });

  api.post("/user/back", (c) => {
    const cleared = services.userPresence.clearAway();
    services.quietMode.followBack();
    return c.json({ cleared, line: services.userStatusLine() });
  });
  return api;
}
