import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ARTIFACT_PLACEHOLDER_LANGUAGE } from "../../shared/artifact-library.js";
import { groupDraftPostsInMarkdown, parseGroupedDraftPost } from "../../shared/draft-posts.js";
import { ArtifactLibraryStore } from "../artifact-library-store.js";
import { ArtifactLibrary } from "../artifact-library.js";
import type { BrowserIncomingMessage } from "../session-types.js";
import type { RouteContext } from "./context.js";
import { createArtifactRoutes } from "./artifacts.js";
import { createSharedDraftRoutes } from "./shared-drafts.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

let counter = 0;
function assistant(text: string): BrowserIncomingMessage {
  counter += 1;
  return {
    type: "assistant",
    message: {
      id: `msg-${counter}`,
      type: "message",
      role: "assistant",
      model: "test",
      content: [{ type: "text", text }],
      stop_reason: "end_turn",
      usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    },
    parent_tool_use_id: null,
    timestamp: Date.now() + counter,
  } as BrowserIncomingMessage;
}

const FIRST = [
  "Here is the update.",
  "```draft\ntitle: Slack update\nto: https://example.slack.com/archives/C1/p1\n---\nT7 evals start today.\nattach: /tmp/plot.png\n```",
  "```draft\nFirst reply\n```",
].join("\n\n");
const REVISION = "Only the reply changed.\n\n```draft\ntitle: Slack update\npart: 2\n---\nFirst reply, revised\n```";

/**
 * Sharing a worker's draft into a leader's thread over a real Library on disposable state: a leader
 * ("leader"), a worker it herds and a worker it doesn't. Requests act as the session named by the
 * x-caller header; the leader's saves feed the Library as session saves do in the server.
 */
async function harness() {
  const root = await mkdtemp(join(tmpdir(), "shared-drafts-"));
  roots.push(root);
  const sessions = new Map(
    ["leader", "worker", "stranger"].map((id) => [
      id,
      { id, messageHistory: [] as BrowserIncomingMessage[], state: {}, notifications: [] as unknown[] },
    ]),
  );
  const info: Record<string, { isOrchestrator: boolean; sessionNum: number; herdedBy?: string; archived?: boolean }> = {
    leader: { isOrchestrator: true, sessionNum: 1 },
    worker: { isOrchestrator: false, sessionNum: 7, herdedBy: "leader" },
    stranger: { isOrchestrator: false, sessionNum: 9, herdedBy: "other-leader" },
  };
  const store = new ArtifactLibraryStore(root);
  await store.load();
  const library = new ArtifactLibrary(store, {
    getSession: (id) => sessions.get(id),
    listSessions: () => [...sessions.values()],
    spaceFor: () => "Takode",
    refreshConversation: vi.fn(),
  });
  const ctx = {
    authenticateTakodeCaller: (c: any) => {
      const callerId = c.req.header("x-caller") ?? "leader";
      return { callerId, caller: { sessionId: callerId, archived: false } };
    },
    resolveId: (id: string) => (sessions.has(id) ? id : null),
    launcher: { getSession: (id: string) => info[id] },
    wsBridge: {
      getSession: (id: string) => sessions.get(id) ?? null,
      persistSessionById: (id: string) => library.sessionSaved(id),
      broadcastToSession: vi.fn(),
      refreshSessionConversation: vi.fn(),
      getSessionNotificationDeps: () => ({
        broadcastToBrowsers: vi.fn(),
        persistSession: vi.fn(),
        promoteLeaderThreadTabForAttention: vi.fn(),
      }),
    },
  } as unknown as RouteContext;
  const api = createSharedDraftRoutes(ctx, () => library);
  const share = (body: Record<string, unknown>, caller = "leader") =>
    api.request("/takode/drafts/share", {
      method: "POST",
      headers: { "content-type": "application/json", "x-caller": caller },
      body: JSON.stringify(body),
    });
  /** The worker writes an answer; the Library reads it as it would after the session is saved. */
  const write = (sessionId: string, text: string) => {
    sessions.get(sessionId)!.messageHistory.push(assistant(text));
    library.sessionSaved(sessionId);
  };
  /** The worker publishes a report file (`takode report`), as the report route would. */
  const publishReport = (sessionId: string, content: string, sourcePath: string) => {
    counter += 1;
    sessions.get(sessionId)!.messageHistory.push({
      type: "markdown_report",
      id: `report-${counter}`,
      timestamp: Date.now() + counter,
      content,
      threadKey: "main",
      source: { sessionId, reportId: `report-${counter}`, sourcePath, sha256: "a".repeat(64) },
    } as BrowserIncomingMessage);
    library.sessionSaved(sessionId);
  };
  const leaderHistory = sessions.get("leader")!.messageHistory;
  return { share, write, publishReport, library, store, sessions, leaderHistory, ctx, info };
}

type Report = Extract<BrowserIncomingMessage, { type: "markdown_report" }>;

function postOf(content: string) {
  return parseGroupedDraftPost(/```takode-post\n(.+)\n```/.exec(groupDraftPostsInMarkdown(content))![1]);
}

describe("sharing a worker's draft into a thread", () => {
  it("posts the newest version, part revisions merged, as the same Library artifact", async () => {
    const { share, write, library, store, sessions, leaderHistory } = await harness();
    write("worker", FIRST);
    write("worker", REVISION);

    // With no title or message, the worker's newest message with drafts is shared.
    const res = await share({ from: "worker", threadKey: "q-42" });
    expect(res.status).toBe(201);
    const receipt = await res.json();
    expect(receipt).toMatchObject({ threadKey: "q-42", artifacts: [{ title: "Slack update", version: 2, parts: 2 }] });

    // The thread gets a report holding the whole post (the revised reply merged in), naming the
    // worker, and it is unread like any report.
    expect(leaderHistory).toHaveLength(1);
    const report = leaderHistory[0] as Report;
    expect(report).toMatchObject({ type: "markdown_report", threadKey: "q-42", questId: "q-42" });
    expect(report.sharedDraft).toMatchObject({ artifactId: receipt.artifacts[0].artifactId, version: 2 });
    expect(report.sharedDraft).toMatchObject({ sessionId: "worker", sessionNum: 7 });
    const post = postOf(report.content);
    expect(post?.blocks.map((block) => block.body)).toEqual(["T7 evals start today.", "First reply, revised"]);
    expect(post?.blocks[0].destination?.url).toBe("https://example.slack.com/archives/C1/p1");
    expect(post?.blocks.map((block) => block.attachments)).toEqual([["/tmp/plot.png"], []]);
    expect(sessions.get("leader")!.notifications).toEqual([
      expect.objectContaining({ summary: "Report in q-42 | Draft: Slack update" }),
    ]);

    // No new artifact or version: the shared card is the worker's draft, now current in the
    // leader's thread. The worker's own thread keeps its card too, and its older version collapsed.
    await library.idle();
    expect(store.list({ kind: "post" }).total).toBe(1);
    expect(store.get(receipt.artifacts[0].artifactId)?.versionCount).toBe(2);
    const [projected] = library.projectMessages("leader", leaderHistory);
    expect(projected.type === "markdown_report" && projected.artifacts).toEqual([
      expect.objectContaining({ id: receipt.artifacts[0].artifactId, version: 2 }),
    ]);
    const workerView = library.projectMessages("worker", sessions.get("worker")!.messageHistory);
    expect(JSON.stringify(workerView[0])).toContain(ARTIFACT_PLACEHOLDER_LANGUAGE);
    expect(JSON.stringify(workerView[1])).not.toContain(ARTIFACT_PLACEHOLDER_LANGUAGE);

    // The worker revises it and nobody shares it again: the shared card shows the newest version.
    write("worker", REVISION.replace("revised", "revised again"));
    await library.idle();
    const [revised] = library.projectMessages("leader", leaderHistory);
    expect(revised.type === "markdown_report" && revised.artifacts).toEqual([
      expect.objectContaining({ version: 3, holds: 2 }),
    ]);
  });

  it("picks a draft by title, by Library ID, or by message, refusing a message revised since", async () => {
    const { share, write, leaderHistory } = await harness();
    write("worker", FIRST);
    write("worker", REVISION);

    const byTitle = await (await share({ from: "worker", title: "slack  UPDATE", threadKey: "t-3" })).json();
    expect(byTitle.artifacts).toEqual([expect.objectContaining({ version: 2 })]);
    const prefix = byTitle.artifacts[0].artifactId.slice(0, 8);
    const byId = await (await share({ artifact: prefix, threadKey: "q-42" })).json();
    expect(byId.artifacts).toEqual([
      expect.objectContaining({ artifactId: byTitle.artifacts[0].artifactId, version: 2 }),
    ]);
    expect((await share({ from: "worker", message: 1, threadKey: "q-42" })).status).toBe(201);

    // The first message holds version 1, which the second replaced: share the newest instead.
    const stale = await share({ from: "worker", message: 0, threadKey: "q-42" });
    expect(stale.status).toBe(409);
    expect((await stale.json()).error).toContain(
      'revised since (version 2). Share the newest with --title "Slack update"',
    );
    expect(leaderHistory).toHaveLength(3);
  });

  it("shares only from the caller's own or herded sessions, never into a leader's Main", async () => {
    const { share, write, leaderHistory } = await harness();
    write("stranger", FIRST);
    write("worker", FIRST);
    expect((await share({ from: "stranger", threadKey: "q-42" })).status).toBe(403);
    const main = await share({ from: "worker", threadKey: "main" });
    expect(main.status).toBe(400);
    expect((await main.json()).error).toContain("Main is your log");
    expect((await share({ from: "worker", title: "Nope", threadKey: "q-42" })).status).toBe(404);
    write("worker", "No drafts in this one.");
    expect((await share({ from: "worker", message: 2, threadKey: "q-42" })).status).toBe(404);
    expect(leaderHistory).toHaveLength(0);
  });
});

describe("sharing a worker's report into a thread", () => {
  it("posts the newest version as the same report card, its files read through the worker", async () => {
    // A worker's report (or slide deck) published with --thread main stays in its session; the
    // leader shares it instead of republishing the file. The card is the same Library artifact, so
    // the worker's next version collapses it, and its links and pictures resolve beside its file on
    // the worker's machine.
    const { share, write, publishReport, library, store, leaderHistory } = await harness();
    publishReport("worker", "# Print results\n\n![benchy](photos/benchy.jpg)", "/work/prints/report.md");
    publishReport(
      "worker",
      "# Print results\n\n## Second pass\n\nSecond pass.\n\n![benchy](photos/benchy.jpg)",
      "/work/prints/report.md",
    );
    // A later answer with no draft or report doesn't hide the report from --from.
    write("worker", "Done.");

    const res = await share({ from: "worker", threadKey: "q-42" });
    expect(res.status).toBe(201);
    const receipt = await res.json();
    expect(receipt.artifacts).toEqual([
      // The sections let the command print links for the short version beside the report.
      expect.objectContaining({ title: "Print results", kind: "report", version: 2, sections: ["Second pass"] }),
    ]);
    expect(receipt.artifacts[0].parts).toBeUndefined();

    const report = leaderHistory[0] as Report;
    expect(report.content).toContain("Second pass.");
    expect(report.source.sourcePath).toBe("/work/prints/report.md");
    expect(report.sharedReport).toEqual({
      artifactId: receipt.artifacts[0].artifactId,
      version: 2,
      sessionId: "worker",
      sessionNum: 7,
    });
    expect(report.sharedDraft).toBeUndefined();

    await library.idle();
    expect(store.list({ kind: "report" }).total).toBe(1);
    publishReport("worker", "# Print results\n\nThird pass.", "/work/prints/report.md");
    await library.idle();
    // The leader's thread has no newer copy, so its card is to show the third pass.
    const [revised] = library.projectMessages("leader", leaderHistory);
    expect(revised.type === "markdown_report" && revised.artifacts).toEqual([
      expect.objectContaining({ version: 3, versionCount: 3, holds: 2 }),
    ]);

    // By title and by Library ID too; a stranger's report stays refused.
    const byTitle = await (await share({ from: "worker", title: "print results", threadKey: "q-42" })).json();
    expect(byTitle.artifacts).toEqual([expect.objectContaining({ version: 3 })]);
    const byId = await share({ artifact: receipt.artifacts[0].artifactId, threadKey: "q-42" });
    expect(byId.status).toBe(201);
    publishReport("stranger", "# Not yours", "/work/other.md");
    expect((await share({ from: "stranger", threadKey: "q-42" })).status).toBe(403);
  });
});

describe("the sessions tied to a shared report", () => {
  // A report opened in its own window has a side chat, with the worker that wrote it by default.
  // The artifact names every live session it could be with instead: the writer, the leader that
  // shared it (from the quest thread it shared it in), and the writer's own leader.
  it("names the writer, then the leader that shared it, from the thread it shared it in", async () => {
    const { share, publishReport, library, ctx, info } = await harness();
    publishReport("worker", "# Print results\n\nFirst pass.", "/work/prints/report.md");
    const receipt = await (await share({ from: "worker", threadKey: "q-42" })).json();
    const id = receipt.artifacts[0].artifactId;
    const artifacts = createArtifactRoutes(
      ctx,
      () => library,
      () => null,
    );
    const sessionsOf = async () => (await (await artifacts.request(`/artifacts/${id}`)).json()).sessions;

    expect(await sessionsOf()).toEqual([
      { sessionId: "worker", relation: "wrote", threadKey: "main" },
      { sessionId: "leader", relation: "shared", threadKey: "q-42" },
    ]);

    // An archived writer can no longer take the chat; the leader still can.
    info.worker!.archived = true;
    expect(await sessionsOf()).toEqual([{ sessionId: "leader", relation: "shared", threadKey: "q-42" }]);
  });
});
