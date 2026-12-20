import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startCliWriteServer, type CliWriteServer } from "./test-fixtures/cli-write-server-harness.js";

let server: CliWriteServer;

async function runQuest(
  args: string[],
  home: string,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const questPath = fileURLToPath(new URL("../bin/quest.ts", import.meta.url));
  const child = spawn(process.execPath, [questPath, ...args], {
    env: {
      ...process.env,
      HOME: home,
      COMPANION_PORT: String(server.port),
      COMPANION_SESSION_ID: undefined,
      BUN_INSTALL_CACHE_DIR: process.env.BUN_INSTALL_CACHE_DIR || join(process.env.HOME || "", ".bun/install/cache"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk) => {
    stdout += String(chunk);
  });
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  const [code] = await once(child, "close");
  return { status: code as number | null, stdout, stderr };
}

describe("quest CLI relationships", () => {
  let home: string;

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), "quest-cli-relationships-"));
    server = await startCliWriteServer(home);
  });

  afterEach(async () => {
    await server.stop();
    rmSync(home, { recursive: true, force: true });
  });

  it("writes explicit follow-up links and shows derived backlinks", async () => {
    // Exercises the user-facing CLI contract: write with --follow-up-of, then reveal relationship metadata via show.
    expect((await runQuest(["create", "Original"], home)).status).toBe(0);
    expect((await runQuest(["create", "Follow-up", "--follow-up-of", "q-1"], home)).status).toBe(0);

    const original = await runQuest(["show", "q-1", "--sections", "metadata"], home);
    const followUp = await runQuest(["show", "q-2", "--json"], home);

    expect(original.stdout).toContain("Relationships:");
    expect(original.stdout).toContain("Has follow-up: q-2 (explicit)");
    expect(JSON.parse(followUp.stdout)).toMatchObject({
      relationships: { followUpOf: ["q-1"] },
      relatedQuests: [{ questId: "q-1", kind: "follow_up_of", explicit: true }],
    });
  });

  it("clears explicit follow-up links and removes derived reverse relationships", async () => {
    // Regression coverage for review feedback: clearing must be an intentional public CLI syntax, not an empty-value accident.
    expect((await runQuest(["create", "Original"], home)).status).toBe(0);
    expect((await runQuest(["create", "Follow-up", "--follow-up-of", "q-1"], home)).status).toBe(0);

    const relatedSearch = await runQuest(["list", "--text", "has_follow_up", "--json"], home);
    expect(JSON.parse(relatedSearch.stdout).map((quest: { questId: string }) => quest.questId)).toEqual(["q-1"]);

    const clear = await runQuest(["edit", "q-2", "--clear-follow-up-of"], home);
    expect(clear.status).toBe(0);

    const original = JSON.parse((await runQuest(["show", "q-1", "--json"], home)).stdout);
    const followUp = JSON.parse((await runQuest(["show", "q-2", "--json"], home)).stdout);
    const clearedSearch = await runQuest(["list", "--text", "has_follow_up", "--json"], home);

    expect(followUp.relationships).toBeUndefined();
    expect(followUp.relatedQuests).toBeUndefined();
    expect(original.relatedQuests).toBeUndefined();
    expect(JSON.parse(clearedSearch.stdout)).toEqual([]);
  });

  it("sends --source-message to the server, which needs a session to resolve it", async () => {
    // A malformed ID fails in the CLI; a well-formed one reaches the server, which refuses
    // it here because uN IDs belong to the calling session and this caller has none.
    const malformed = await runQuest(["create", "Forked", "--source-message", "12"], home);
    expect(malformed.status).not.toBe(0);
    expect(malformed.stderr).toContain("--source-message takes a user message ID like u12");

    const sessionless = await runQuest(["create", "Forked", "--source-message", "u12"], home);
    expect(sessionless.status).not.toBe(0);
    expect(sessionless.stderr).toContain("--source-message needs a Takode session");
    expect(JSON.parse((await runQuest(["list", "--json"], home)).stdout)).toEqual([]);

    // --handoff moves the --source-message request unless it names the requests itself.
    const handoffAlone = await runQuest(["create", "Forked", "--handoff"], home);
    expect(handoffAlone.status).not.toBe(0);
    expect(handoffAlone.stderr).toContain("--handoff hands off the --source-message request");

    // --own-thread marks a quest filed from a message, so a new quest needs one too.
    const ownThreadAlone = await runQuest(["create", "Forked", "--own-thread"], home);
    expect(ownThreadAlone.status).not.toBe(0);
    expect(ownThreadAlone.stderr).toContain("--own-thread marks a quest filed from a message");
  });
});
