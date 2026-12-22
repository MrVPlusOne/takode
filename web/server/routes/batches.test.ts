import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BatchManager } from "../batch-manager.js";
import { BatchStore } from "../batch-store.js";
import { createBatchRoutes } from "./batches.js";
import type { RouteContext } from "./context.js";

/**
 * The batch routes over a real batch manager with fake sessions: who is asking
 * comes from the agent token, reads are open, and manager refusals keep their
 * status. Item sessions are fakes that never finish.
 */

let root: string;
let app: Hono;
let manager: BatchManager;

const sessions: Record<string, { isOrchestrator?: boolean; herdedBy?: string; backendType?: string }> = {
  leader: { isOrchestrator: true },
  owner: { herdedBy: "leader", backendType: "codex" },
  stranger: {},
};

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "batch-routes-"));
  let started = 0;
  manager = new BatchManager({
    store: new BatchStore("test", root),
    questOwner: async (questId) => (questId === "q-1" ? "owner" : null),
    leaderOf: (sessionId) => sessions[sessionId]?.herdedBy,
    sessionLive: () => true,
    sessionNum: () => 7,
    startItemSession: async () => ({ sessionId: `item-${started}`, sessionNum: 100 + started++ }),
    send: () => {},
    sessionView: () => ({
      archived: false,
      generating: true,
      pendingPermissions: 0,
      processRunning: true,
      lastActivityAt: 0,
    }),
    ownerBranch: () => "owner-branch",
    itemSessions: () => [],
    lastReply: () => null,
    hasResumeSource: () => false,
    readCheckout: async () => ({ uncommitted: 0 }),
    preserveTranscript: async () => undefined,
    retireSession: async () => {},
    interrupt: async () => {},
  });
  await manager.start();
  const ctx = {
    launcher: {
      getSessionNum: () => 7,
      getSession: (sessionId: string) => sessions[sessionId],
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
    createBatchRoutes(ctx, () => manager),
  );
});

afterEach(async () => {
  await manager._flushForTest();
  rmSync(root, { recursive: true, force: true });
});

function post(path: string, caller: string, body: unknown) {
  return app.request(`/api${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-caller": caller },
    body: JSON.stringify(body),
  });
}

const createBody = {
  questId: "q-1",
  name: "figures",
  items: [
    { key: "a", brief: "Draw a" },
    { key: "b", brief: "Draw b" },
  ],
  worktree: true,
};

describe("batch routes", () => {
  it("lets the owner's leader start a batch on the caller's backend, and shows it without briefs by default", async () => {
    const created = await post("/takode/batches", "leader", createBody);
    expect(created.status).toBe(200);
    const { batch } = (await created.json()) as { batch: { id: string; defaults: { backend: string } } };
    expect(batch.defaults.backend).toBe("claude");
    await manager._flushForTest();

    const list = (await (await app.request("/api/batches?questId=q-1")).json()) as {
      batches: { progressText: string; items: Record<string, unknown>[] }[];
    };
    expect(list.batches[0]!.progressText).toBe("2 items: 2 running, 0 failed");
    expect(list.batches[0]!.items[0]).not.toHaveProperty("brief");

    const detail = (await (await app.request(`/api/batches/${batch.id}`)).json()) as {
      batch: { items: { brief?: string }[] };
    };
    expect(detail.batch.items[0]!.brief).toBe("Draw a");
  });

  it("keeps the manager's refusals and their status", async () => {
    const noBudget = await post("/takode/batches", "owner", createBody);
    expect(noBudget.status).toBe(403);
    expect(((await noBudget.json()) as { error: string }).error).toMatch(/No batch budget/);

    const stranger = await post("/takode/batches", "stranger", createBody);
    expect(stranger.status).toBe(403);

    const badKey = await post("/takode/batches", "leader", { ...createBody, items: [{ key: "a b", brief: "x" }] });
    expect(badKey.status).toBe(400);

    const unauthenticated = await post("/takode/batches", "nobody", createBody);
    expect(unauthenticated.status).toBe(401);
  });

  it("lets the leader set a budget that then lets the owner start its own batch", async () => {
    const budget = await post("/takode/batch-budgets/q-1", "leader", { maxItems: 5, maxConcurrency: 2 });
    expect(budget.status).toBe(200);
    const created = await post("/takode/batches", "owner", { ...createBody, concurrency: 2 });
    expect(created.status).toBe(200);
  });

  it("marks every item of a batch named by its name", async () => {
    // `takode batch mark figures all merged`: the batch is named, not given by ID, and every item is meant.
    await post("/takode/batches", "leader", createBody);
    await manager._flushForTest();
    const batch = manager.list()[0]!;
    for (const entry of batch.items) entry.state = "done";
    const marked = await post("/takode/batches/figures/mark", "owner", { keys: "all", decision: "merged" });
    expect(((await marked.json()) as { items: string[] }).items).toEqual(["a", "b"]);
  });

  it("changes when the owner hears, refusing a mode it does not know", async () => {
    await post("/takode/batches", "leader", createBody);
    const wake = async (mode: unknown) => post("/takode/batches/figures/wake", "owner", { wake: mode });
    expect(manager.list()[0]!.wake).toBe("done");
    expect((await wake("each")).status).toBe(200);
    expect(manager.list()[0]!.wake).toBe("each");
    expect((await wake("3")).status).toBe(200);
    expect(manager.list()[0]!.wake).toBe(3);
    for (const bad of [0, "often", undefined, 1.5]) expect((await wake(bad)).status).toBe(400);
    // An unknown mode at creation is refused too, not replaced by the default.
    const created = await post("/takode/batches", "leader", { ...createBody, name: "other", wake: "daily" });
    expect(created.status).toBe(400);
  });

  it("refuses marking items that have not finished", async () => {
    const { batch } = (await (await post("/takode/batches", "leader", createBody)).json()) as { batch: { id: string } };
    const marked = await post(`/takode/batches/${batch.id}/mark`, "owner", { keys: ["a"], decision: "merged" });
    expect(marked.status).toBe(409);
  });
});
