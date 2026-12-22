import { afterEach, describe, expect, it, vi } from "vitest";
import { handleQuiet, handleUser, parseUntil } from "./takode-user-command.js";

afterEach(() => {
  vi.useRealTimers();
});

// `takode user away --until` takes a time of day (the next such time) or a duration from now.
describe("parseUntil", () => {
  it("reads a duration from now and a time of day", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 21, 23, 30));

    expect(parseUntil("8h")).toBe(new Date(2026, 11, 22, 7, 30).getTime());
    expect(parseUntil("1h30m")).toBe(new Date(2026, 11, 22, 1, 0).getTime());
    expect(parseUntil("10am")).toBe(new Date(2026, 11, 22, 10, 0).getTime());
    expect(parseUntil("23:45")).toBe(new Date(2026, 11, 21, 23, 45).getTime());
  });
});

// Agents set quiet mode with one line and read back until when it is on. An absence says so too, so an
// agent that records one knows nothing else is needed.
describe("takode quiet", () => {
  const NIGHT = new Date(2026, 11, 22, 23, 30).getTime();

  function server(reply: unknown) {
    vi.useFakeTimers({ now: NIGHT, toFake: ["Date"] });
    vi.stubEnv("COMPANION_SESSION_ID", "session-1");
    vi.stubEnv("COMPANION_AUTH_TOKEN", "token-1");
    const requests: Array<{ path: string; body: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        requests.push({ path: new URL(url).pathname, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        return new Response(JSON.stringify(reply), { headers: { "Content-Type": "application/json" } });
      }),
    );
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    return { requests, said: () => log.mock.calls.map(([line]) => line).join("\n") };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("turns it on for a while or until a time, and off", async () => {
    const until = NIGHT + 2 * 3_600_000;
    const { requests, said } = server({ quiet: { since: NIGHT, until, by: "agent" }, usualReturnAt: null });
    await handleQuiet("http://takode.test/api", ["on", "--for", "2h"]);
    await handleQuiet("http://takode.test/api", ["on", "--until", "10am"]);
    await handleQuiet("http://takode.test/api", ["on"]);
    await handleQuiet("http://takode.test/api", ["off"]);
    await handleQuiet("http://takode.test/api", []);
    expect(requests.map(({ body }) => body)).toEqual([
      { on: true, by: "agent", until },
      { on: true, by: "agent", until: new Date(2026, 11, 23, 10).getTime() },
      { on: true, by: "agent" },
      { on: false, by: "agent" },
      undefined,
    ]);
    expect(said()).toContain("Quiet mode is on until");
    expect(said()).toContain("set by an agent");
  });

  it("says after an announced absence that quiet mode is on", async () => {
    const until = new Date(2026, 11, 23, 10).getTime();
    const { said } = server({ line: "They are away.", quiet: { since: NIGHT, until, by: "away" } });
    await handleUser("http://takode.test/api", ["away", "--until", "10am"]);
    expect(said()).toMatch(/^They are away\.\nQuiet mode is on until .*announced absence/);
  });

  // Right after the user turned it off, an absence leaves it off; the agent must know nothing is silenced.
  it("says when an absence left quiet mode off", async () => {
    const { said } = server({ line: "They are away.", quiet: null });
    await handleUser("http://takode.test/api", ["away", "--until", "10am"]);
    expect(said()).toContain("Quiet mode stays off");
  });
});
