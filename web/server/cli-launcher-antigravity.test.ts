// What an Antigravity session's process is started with: `agy acp` behind a shell
// that points it at Takode's Copilot gateway on the port its machine's agent CLIs
// reach Takode at, and the session's Takode credentials as gateway headers.
import { describe, expect, it, vi } from "vitest";
import type { RemoteSpawnOptions } from "./remote-host/host-link-manager.js";

vi.mock("./antigravity-copilot-gateway.js", () => ({
  COPILOT_API_BASE: "https://api.githubcopilot.com",
  listAntigravityModels: async () => [{ value: "gemini-4-neon" }, { value: "gemini-4-hydrogen" }],
}));

const { launchAntigravity, withUserInstructions } = await import("./cli-launcher-antigravity.js");

describe("launchAntigravity", () => {
  it("starts agy acp on the gateway with the session's credentials and the Copilot models", async () => {
    let spawned: RemoteSpawnOptions | undefined;
    const adapter = await launchAntigravity({
      sessionId: "s-1",
      cwd: "/work",
      model: "gemini-4-pro-preview",
      env: { COMPANION_SESSION_ID: "s-1", COMPANION_AUTH_TOKEN: "tok", COMPANION_PORT: "3456" },
      startOnNode: (options) => {
        spawned = options;
        // Fails startup at once; the launch options are what this test checks.
        throw new Error("not started in tests");
      },
      onBackendExit: () => {},
    });
    expect(await adapter.started).toBe(false);
    expect(spawned).toBeDefined();
    const { command, args, env, group } = spawned!;
    // The shell completes the gateway URL with the port a node sets for its own API proxy.
    expect(command).toBe("sh");
    expect(args[1]).toContain('AGY_LLM_GATEWAY_URL="http://127.0.0.1:$COMPANION_PORT/api/antigravity/gateway"');
    expect(args.slice(2)).toEqual(["agy"]);
    expect(group).toBe(true);
    expect(env.AGY_LLM_GATEWAY_WIRE_PROTOCOL).toBe("openai");
    expect(JSON.parse(env.AGY_LLM_GATEWAY_HEADERS!)).toEqual({
      "x-companion-session-id": "s-1",
      "x-companion-auth-token": "tok",
    });
    // A chosen model Copilot did not list is still offered to Antigravity.
    expect(env.AGY_LLM_GATEWAY_MODELS).toBe("gemini-4-pro-preview,gemini-4-neon,gemini-4-hydrogen");
  });
});

describe("withUserInstructions", () => {
  // The user's instructions travel with Takode's, which agy neither cuts nor
  // leaves out over its rules budget, and come first.
  it("puts the user's instructions, unchanged, before Takode's", () => {
    const user = "# User Preferences\n\n- Reply in English.\n- Never force-push.";
    const result = withUserInstructions("## Session Identity\n\nYou are Takode session #7.", user);
    expect(result).toContain(`\n${user}\n`);
    expect(result.indexOf(user)).toBeLessThan(result.indexOf("## Session Identity"));
  });

  it("leaves Takode's instructions as they are when the user has none", () => {
    expect(withUserInstructions("## Session Identity", "")).toBe("## Session Identity");
  });
});
