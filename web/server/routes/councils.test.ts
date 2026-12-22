import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CouncilBackend, CouncilView } from "../../shared/council.js";
import { BatchManager } from "../batch-manager.js";
import { BatchStore } from "../batch-store.js";
import { CouncilAnswers } from "../council-answers.js";
import * as settings from "../settings-manager.js";
import type { BrowserIncomingMessage } from "../session-types.js";
import { createCouncilRoutes } from "./councils.js";
import type { RouteContext } from "./context.js";

/**
 * The council routes over a real batch manager with fake sessions that never end a turn, and
 * settings in a temporary file: who may call and hand in, what the thread shows, and the models.
 */

let root: string;
let app: Hono;
let manager: BatchManager;
let installed: CouncilBackend[];
let history: BrowserIncomingMessage[];
let broadcasts: BrowserIncomingMessage[];

const sessions: Record<string, { isOrchestrator?: boolean; cwd: string }> = {
  leader: { isOrchestrator: true, cwd: "/repo" },
  solo: { cwd: "/solo" },
  "claude-session": { cwd: "/repo" },
};

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "council-routes-"));
  settings._resetForTest(join(root, "settings.json"));
  installed = ["claude", "codex", "antigravity"];
  history = [];
  broadcasts = [];
  manager = new BatchManager({
    store: new BatchStore("test", root),
    councilAnswers: new CouncilAnswers(join(root, "councils")),
    questOwner: async () => null,
    leaderOf: () => undefined,
    sessionLive: () => true,
    sessionNum: () => 7,
    startItemSession: async (_batch, item) => ({ sessionId: `${item.key}-session`, sessionNum: 100 }),
    send: () => {},
    sessionView: () => ({
      archived: false,
      generating: true,
      pendingPermissions: 0,
      processRunning: true,
      lastActivityAt: 0,
    }),
    ownerBranch: () => null,
    itemSessions: () => [],
    lastReply: () => null,
    hasResumeSource: () => false,
    readCheckout: async () => null,
    preserveTranscript: async () => undefined,
    retireSession: async () => {},
    interrupt: async () => {},
  });
  await manager.start();
  const ctx = {
    launcher: { getSessionNum: () => 7, getSession: (sessionId: string) => sessions[sessionId] },
    wsBridge: {
      getSession: (sessionId: string) => (sessions[sessionId] ? { id: sessionId, messageHistory: history } : undefined),
      persistSessionById: () => {},
      broadcastToSession: (_sessionId: string, message: BrowserIncomingMessage) => broadcasts.push(message),
      broadcastGlobal: (message: BrowserIncomingMessage) => broadcasts.push(message),
      refreshSessionConversation: () => {},
    },
    resolveId: (ref: string) => ref,
    // The caller is whoever the test names in its header, standing in for the agent token.
    authenticateTakodeCaller: (c: { req: { header: (name: string) => string | undefined } }) => {
      const callerId = c.req.header("x-caller");
      if (!callerId || !sessions[callerId]) return { response: new Response("no", { status: 401 }) };
      return { callerId, caller: sessions[callerId] };
    },
  } as unknown as RouteContext;
  app = new Hono();
  app.route(
    "/api",
    createCouncilRoutes(
      ctx,
      () => manager,
      async () => installed,
    ),
  );
});

afterEach(async () => {
  await manager._flushForTest();
  await settings._flushForTest();
  settings._resetForTest();
  rmSync(root, { recursive: true, force: true });
});

async function post(path: string, caller: string, body: unknown) {
  const response = await app.request(`/api${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-caller": caller },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> & { error?: string } };
}

const question = { title: "Where next", brief: "The question", thread: "q-7" };

describe("council routes", () => {
  it("calls a council with every installed backend's chosen model, and shows its card in the thread", async () => {
    await post("/takode/council-models", "leader", { backend: "claude", model: "fable", effort: "xhigh" });
    const { status, body } = await post("/takode/councils", "leader", question);
    expect(status).toBe(200);
    const council = body.council as CouncilView;
    expect(council.members.map(({ backend, model, effort }) => ({ backend, model, effort }))).toEqual([
      { backend: "claude", model: "fable", effort: "xhigh" },
      { backend: "codex", model: undefined, effort: undefined },
      { backend: "antigravity", model: undefined, effort: undefined },
    ]);
    expect(history).toEqual([
      expect.objectContaining({ type: "council_card", councilId: council.id, threadKey: "q-7" }),
    ]);
    expect(broadcasts).toContainEqual(history[0]);
  });

  it("needs a thread from a leader, and none from other sessions", async () => {
    expect((await post("/takode/councils", "leader", { ...question, thread: undefined })).body.error).toMatch(
      /--thread/,
    );
    expect((await post("/takode/councils", "leader", { ...question, thread: "main" })).status).toBe(400);
    expect((await post("/takode/councils", "leader", { ...question, thread: "t-99" })).status).toBe(404);
    const solo = await post("/takode/councils", "solo", { ...question, thread: undefined });
    expect((solo.body.council as CouncilView).threadKey).toBe("main");
  });

  it("is not offered with a single backend, and says what to tell the user", async () => {
    installed = ["claude"];
    const { status, body } = await post("/takode/councils", "leader", question);
    expect(status).toBe(409);
    expect(body.error).toMatch(/only Claude is installed.*setting up another one/s);
    expect(history).toEqual([]);
  });

  it("refuses a named member that is not installed", async () => {
    installed = ["claude", "codex"];
    const { status } = await post("/takode/councils", "leader", { ...question, members: ["claude", "antigravity"] });
    expect(status).toBe(409);
  });

  it("takes answers from members only, and gives them back in full", async () => {
    const council = (await post("/takode/councils", "leader", question)).body.council as CouncilView;
    await manager._flushForTest();
    expect((await post("/takode/council-answer", "leader", { answer: "first", text: "x" })).status).toBe(403);
    expect((await post("/takode/council-answer", "claude-session", { text: "My answer" })).status).toBe(400);
    expect(
      (await post("/takode/council-answer", "claude-session", { answer: "first", text: "My answer" })).status,
    ).toBe(200);
    const read = (query: string) => app.request(`/api/councils/${council.id}/answer${query}`);
    expect(await (await read("?member=claude")).json()).toMatchObject({ round: "answer", text: "My answer" });
    expect((await read("?member=codex")).status).toBe(404);
    expect((await read("")).status).toBe(404);
  });

  it("reads and changes one backend's model, keeps the rest, and tells open Settings pages", async () => {
    await post("/takode/council-models", "leader", { backend: "codex", model: "gpt-6.3-astra", effort: "high" });
    const { body } = await post("/takode/council-models", "leader", { backend: "codex", effort: "" });
    expect(body.models).toMatchObject({
      claude: { model: "", reasoningEffort: "" },
      codex: { model: "gpt-6.3-astra", reasoningEffort: "" },
    });
    expect(broadcasts.at(-1)).toMatchObject({
      type: "settings_updated",
      sessionDefaults: { council: { codex: { model: "gpt-6.3-astra" } } },
    });
    expect((await post("/takode/council-models", "leader", { backend: "claude", effort: "huge" })).status).toBe(400);
  });
});
