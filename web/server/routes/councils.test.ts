import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CouncilMemberChoice } from "../../shared/council-members.js";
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
 * settings in a temporary file: who may call and hand in, what the thread shows, and the members.
 */

let root: string;
let app: Hono;
let manager: BatchManager;
let installed: CouncilBackend[];
let history: BrowserIncomingMessage[];
let broadcasts: BrowserIncomingMessage[];
let sent: { to: string; text: string }[];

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
  sent = [];
  manager = new BatchManager({
    store: new BatchStore("test", root),
    councilAnswers: new CouncilAnswers(join(root, "councils")),
    questOwner: async () => null,
    leaderOf: () => undefined,
    sessionLive: () => true,
    sessionNum: () => 7,
    startItemSession: async (_batch, item) => ({ sessionId: `${item.key}-session`, sessionNum: 100 }),
    send: (to, text) => void sent.push({ to, text }),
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
      refreshSessionConversation: () => {},
    },
    resolveId: (ref: string) => ref,
    // Only `kept` is still stored.
    imageStore: {
      getOriginalPath: async (_id: string, imageId: string) => (imageId === "kept" ? "/img/kept.png" : null),
    },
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
  it("calls a council with the user's members, and shows its card in the thread", async () => {
    await saveMembers([
      member("codex", "gpt-6.3-astra", { reasoningEffort: "xhigh" }),
      member("codex", "gpt-6.3-astra", { focus: "skeptical" }),
      member("claude"),
    ]);
    const { status, body } = await post("/takode/councils", "leader", question);
    expect(status).toBe(200);
    const council = body.council as CouncilView;
    expect(council.members).toMatchObject([
      { key: "gpt-6.3-astra", name: "GPT-6.3 Astra", backend: "codex", effort: "xhigh" },
      { key: "skeptical", name: "Skeptical GPT-6.3 Astra", backend: "codex", focus: "skeptical" },
      { key: "claude", name: "Claude", backend: "claude" },
    ]);
    expect(history).toEqual([
      expect.objectContaining({
        type: "council_card",
        councilId: council.id,
        threadKey: "q-7",
        members: [
          expect.objectContaining({ key: "gpt-6.3-astra" }),
          { key: "skeptical", name: "Skeptical GPT-6.3 Astra", backend: "codex", model: "gpt-6.3-astra" },
          { key: "claude", name: "Claude", backend: "claude" },
        ],
      }),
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

  it("adds the user's own message, with its image, to a running council", async () => {
    const { body } = await post("/takode/councils", "leader", question);
    const id = (body.council as CouncilView).id;
    await manager._flushForTest();
    history.push({
      type: "user_message",
      id: "m1",
      content: "Cost matters most",
      timestamp: 0,
      leaderResponseCoverageVersion: 1,
      leaderUserMessageId: "u4",
      images: [
        { imageId: "kept", media_type: "image/png" },
        { imageId: "gone", media_type: "image/png" },
      ],
    } as unknown as BrowserIncomingMessage);
    const added = await post(`/takode/councils/${id}/add`, "leader", {
      message: "Weigh this first.",
      forwardUserMessageIds: ["u4"],
    });
    expect(added.status).toBe(200);
    const text = sent.at(-1)!.text;
    expect(text).toMatch(/Weigh this first\..*Forwarded user message u4.*Cost matters most/s);
    // Members read the caller's own copy, so sessions that join later can too.
    expect(text).toMatch(/leader\/kept\./);
    expect(text).toContain("1 image is no longer stored");
    expect(sent.filter((message) => /Weigh this/.test(message.text))).toHaveLength(3);

    const one = await post(`/takode/councils/${id}/add`, "leader", { member: "codex", message: "Only you" });
    expect(one.body.added).toEqual({ round: "answer", members: { codex: "now" } });
    expect(sent.at(-1)!.to).toBe("codex-session");

    expect((await post(`/takode/councils/${id}/add`, "leader", { forwardUserMessageIds: ["u9"] })).status).toBe(400);
    expect((await post(`/takode/councils/${id}/add`, "leader", {})).status).toBe(400);
    expect((await post(`/takode/councils/${id}/add`, "solo", { message: "x" })).status).toBe(403);
    expect((await post(`/takode/councils/${id}/add`, "leader", { member: "gpt", message: "x" })).status).toBe(404);
  });

  it("works with one provider: three members with a focus each", async () => {
    installed = ["codex"];
    const { body } = await post("/takode/councils", "leader", question);
    const { members } = body.council as CouncilView;
    expect(members.map(({ key, name, backend }) => [key, name, backend])).toEqual([
      ["practical", "Practical Codex", "codex"],
      ["skeptical", "Skeptical Codex", "codex"],
      ["exploratory", "Exploratory Codex", "codex"],
    ]);
  });

  it("goes without a listed provider that is not set up on the caller's machine, and says so", async () => {
    await saveMembers([member("claude", "fable"), member("codex"), member("antigravity")]);
    installed = ["claude", "codex"];
    const { body } = await post("/takode/councils", "leader", question);
    expect((body.council as CouncilView).members.map(({ key }) => key)).toEqual(["claude", "codex"]);
    expect(body.left).toEqual(["antigravity"]);
    // Fewer than two would be left, so the default members for that machine take over.
    installed = ["claude"];
    const alone = await post("/takode/councils", "leader", question);
    expect((alone.body.council as CouncilView).members).toHaveLength(3);
    installed = [];
    expect((await post("/takode/councils", "leader", question)).status).toBe(409);
  });

  it("takes some of the members, by key or by provider, and refuses others", async () => {
    await saveMembers([member("claude", "fable"), member("claude", "opus"), member("codex")]);
    const keys = async (members: string[]) => {
      const { status, body } = await post("/takode/councils", "leader", { ...question, members });
      return status === 200 ? (body.council as CouncilView).members.map(({ key }) => key) : body.error;
    };
    expect(await keys(["claude"])).toEqual(["fable", "opus"]);
    expect(await keys(["opus", "codex"])).toEqual(["opus", "codex"]);
    expect(await keys(["codex"])).toMatch(/at least two/);
    expect(await keys(["claude", "antigravity"])).toMatch(/No member antigravity; the members are fable, opus, codex/);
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

  it("keeps the user's members, and goes back to the default ones", async () => {
    const read = async () => (await app.request("/api/councils/members")).json();
    expect(await read()).toMatchObject({ custom: false, members: [{ key: "claude" }, { key: "codex" }, {}] });
    await saveMembers([member("claude", "fable"), member("claude", "opus", { focus: "Weigh the cost" })]);
    expect(await read()).toMatchObject({
      custom: true,
      members: [
        { key: "fable", name: "Fable", model: "fable" },
        { key: "opus", focus: "Weigh the cost" },
      ],
    });
    await saveMembers(null);
    expect(await read()).toMatchObject({ custom: false });
  });

  it("refuses a list no council could run", async () => {
    expect(await saveMembers([member("claude")])).toMatch(/2 to 6/);
    expect(await saveMembers([member("claude"), { ...member("claude"), backend: "gpt" }])).toMatch(/backend/);
    expect(await saveMembers([member("codex"), member("claude", "", { reasoningEffort: "huge" })])).toMatch(/huge/);
    expect((await (await app.request("/api/councils/members")).json()).custom).toBe(false);
  });
});

const member = (backend: CouncilBackend, model = "", rest: Partial<CouncilMemberChoice> = {}) => ({
  backend,
  model,
  reasoningEffort: "",
  focus: "",
  ...rest,
});

/** Saves the list as Settings does; returns the error when it is refused. */
async function saveMembers(members: unknown): Promise<string | undefined> {
  return (await post("/councils/members", "leader", { members })).body.error;
}
