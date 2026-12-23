import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { isAbsolute } from "node:path";
import { type Batch, itemWaitLabel } from "../../shared/batches.js";
import {
  COUNCIL_BACKEND_LABELS,
  COUNCIL_BACKENDS,
  type CouncilBackend,
  type CouncilCardMessage,
  type CouncilRound,
  type CouncilView,
  councilAnswerKindOf,
  councilMemberName,
  isCouncilBackend,
  isCouncilRunning,
} from "../../shared/council.js";
import {
  type CouncilMemberChoice,
  type CouncilMembersView,
  councilMembersOn,
  MAX_COUNCIL_MEMBERS,
  MIN_COUNCIL_MEMBERS,
  nameCouncilMembers,
  normalizeCouncilEffort,
  normalizeCouncilMembers,
} from "../../shared/council-members.js";
import { normalizeThreadTarget } from "../../shared/thread-routing.js";
import { isThreadNumberKey, threadAddress } from "../../shared/topic-thread-key.js";
import { BatchError, type BatchCaller, type BatchManager } from "../batch-manager.js";
import { getBatchManager } from "../batch-registry.js";
import { getCachedCodexModelCatalog } from "../codex-model-catalog.js";
import {
  findCodexReasoningEffortSupportIssue,
  formatCodexReasoningEffortSupportIssue,
} from "../../shared/codex-reasoning-effort.js";
import { installedBackends } from "../installed-backends.js";
import { getSettings, updateSettings } from "../settings-manager.js";
import { composeForwardedMessage } from "../forwarded-user-messages.js";
import type { RouteContext } from "./context.js";
import { sendImagesToSessionHost } from "./session-image-routes.js";

/** Largest answer a member may hand in. */
const MAX_ANSWER_BYTES = 2 * 1024 * 1024;

/**
 * Routes for AI councils (`takode council` and the council card): anyone may read them and their
 * answers; the session that asked (or its leader) replaces members and closes it; only a member
 * hands in answers.
 */
export function createCouncilRoutes(
  ctx: RouteContext,
  getManager: () => BatchManager | null = getBatchManager,
  findBackends: (hostId: string | undefined) => Promise<CouncilBackend[]> = installedBackends,
) {
  const api = new Hono();
  api.use("/takode/council-answer", bodyLimit({ maxSize: MAX_ANSWER_BYTES * 2 }));

  const view = (batch: Batch): CouncilView => {
    const council = batch.council!;
    return {
      id: batch.id,
      title: council.title,
      threadKey: threadAddress(batch.questId),
      askerSessionId: batch.ownerSessionId,
      askerNum: ctx.launcher.getSessionNum(batch.ownerSessionId) ?? null,
      phase: council.phase,
      ...(council.failure ? { failure: council.failure } : {}),
      createdAt: batch.createdAt,
      ...(council.endedAt ? { endedAt: council.endedAt } : {}),
      ...(batch.closedAt ? { closed: true } : {}),
      ...(council.merger ? { merger: council.merger } : {}),
      ...(council.additions ? { additions: council.additions.length } : {}),
      members: batch.items.map((item) => {
        const { current, asked: _asked, earlierFinal: _earlierFinal, ...member } = council.members[item.key]!;
        // Handing in ends a member's round, even while its turn closes.
        const working =
          isCouncilRunning(council.phase) &&
          !member.missing &&
          !member.answers[council.phase] &&
          (council.phase !== "merge" || council.merger === item.key);
        const waiting = current?.stopped
          ? "stopped by hand"
          : current?.failed
            ? "failed, trying again"
            : itemWaitLabel(item);
        return {
          ...member,
          key: item.key,
          name: councilMemberName(council, item.key),
          backend: item.backend as CouncilBackend,
          ...(item.model ? { model: item.model } : {}),
          ...(item.effort ? { effort: item.effort } : {}),
          ...(item.sessionId ? { sessionId: item.sessionId } : {}),
          sessionNum: item.sessionNum ?? null,
          working,
          ...(working ? { since: current?.since ?? item.startedAt ?? batch.createdAt } : {}),
          ...(waiting ? { waiting } : {}),
        };
      }),
    };
  };

  const withManager = async (
    c: Context,
    run: (manager: BatchManager, caller: BatchCaller, body: Record<string, unknown>) => Promise<unknown>,
    options: { auth: boolean } = { auth: true },
  ) => {
    const manager = getManager();
    if (!manager) return c.json({ error: "AI councils are not available on this server yet" }, 503);
    let caller: BatchCaller = { sessionId: "", isLeader: false };
    if (options.auth) {
      const auth = ctx.authenticateTakodeCaller(c);
      if ("response" in auth) return auth.response;
      caller = { sessionId: auth.callerId, isLeader: auth.caller.isOrchestrator === true };
    }
    const body = c.req.method === "GET" ? {} : ((await c.req.json().catch(() => ({}))) as Record<string, unknown>);
    try {
      return c.json((await run(manager, caller, body)) as Record<string, unknown>);
    } catch (error) {
      if (error instanceof BatchError) return c.json({ error: error.message }, error.status);
      throw error;
    }
  };

  const councilOf = (manager: BatchManager, c: Context): Batch => {
    const batch = manager.get(c.req.param("id") ?? "");
    if (!batch?.council) throw new BatchError(`No council ${c.req.param("id")} on record`, 404);
    return batch;
  };

  api.get("/councils", (c) =>
    withManager(
      c,
      async (manager) => ({
        councils: manager
          .listCouncils({
            ...(c.req.query("asker") ? { askerSessionId: ctx.resolveId(c.req.query("asker")!) ?? "" } : {}),
            includeClosed: c.req.query("all") === "1",
          })
          .map(view),
      }),
      { auth: false },
    ),
  );

  // Ahead of `/councils/:id`. Settings shows and edits the list; agents change it when the user asks.
  // `installed` is about the calling agent's machine, or the coordinator's for a browser.
  const membersFor = async (c: Context) => {
    const caller = ctx.launcher.getSession(c.req.header("x-companion-session-id") ?? "");
    return c.json(councilMembersView(await findBackends(caller?.hostId)));
  };
  api.get("/councils/members", membersFor);

  api.post("/councils/members", async (c) => {
    const { members } = (await c.req.json().catch(() => ({}))) as { members?: unknown };
    const chosen = members === null ? null : checkedMembers(members);
    if (typeof chosen === "string") return c.json({ error: chosen }, 400);
    updateSettings({ councilMembers: chosen });
    return membersFor(c);
  });

  api.get("/councils/:id", (c) =>
    withManager(c, async (manager) => ({ council: view(councilOf(manager, c)) }), { auth: false }),
  );

  // One answer in full: the merged one, or with `member` that member's final (or `round=answer`, its first).
  api.get("/councils/:id/answer", (c) =>
    withManager(
      c,
      async (manager) => {
        const batch = councilOf(manager, c);
        const council = batch.council!;
        const requested = c.req.query("member");
        if (requested && !council.members[requested]) throw unknownMember(requested, Object.keys(council.members));
        const member = requested ?? council.merger;
        const answers = member ? council.members[member]?.answers : undefined;
        const round: CouncilRound = !requested
          ? "merge"
          : c.req.query("round") === "answer" || !answers?.critique
            ? "answer"
            : "critique";
        if (!member || !answers?.[round]) {
          throw new BatchError(
            requested ? `${requested} has handed in no such answer` : "There is no merged answer",
            404,
          );
        }
        return { member, round, text: await manager.councilAnswers.read(batch.id, member, round) };
      },
      { auth: false },
    ),
  );

  api.post("/takode/councils", (c) =>
    withManager(c, async (manager, caller, body) => {
      const session = ctx.wsBridge.getSession(caller.sessionId);
      const asker = ctx.launcher.getSession(caller.sessionId);
      if (!session || !asker) throw new BatchError("The calling session is unavailable", 409);
      const threadKey = askedIn(body.thread, caller.isLeader);
      const { members, left } = askedMembers(await findBackends(asker.hostId), body.members);
      const batch = await manager.createCouncil(
        {
          title: text(body.title, "title"),
          brief: text(body.brief, "brief"),
          threadKey,
          members,
          cwd: typeof body.cwd === "string" && isAbsolute(body.cwd) ? body.cwd : asker.cwd,
        },
        caller,
      );
      const card: CouncilCardMessage = {
        type: "council_card",
        id: `council-${batch.id}`,
        timestamp: Date.now(),
        councilId: batch.id,
        title: batch.council!.title,
        members: members.map(({ key, name, backend, model }) => ({ key, name, backend, ...(model ? { model } : {}) })),
        threadKey,
        ...(threadKey !== "main" ? { questId: threadKey } : {}),
      };
      session.messageHistory.push(card);
      ctx.wsBridge.persistSessionById(session.id);
      ctx.wsBridge.broadcastToSession(session.id, card);
      ctx.wsBridge.refreshSessionConversation(session.id);
      return { council: view(batch), left };
    }),
  );

  api.post("/takode/councils/:id/replace", (c) =>
    withManager(c, async (manager, caller, body) => ({
      council: view(await manager.replaceMember(c.req.param("id"), text(body.member, "member"), caller)),
    })),
  );

  api.post("/takode/councils/:id/continue", (c) =>
    withManager(c, async (manager, caller, body) => ({
      council: view(await manager.continueMember(c.req.param("id"), text(body.member, "member"), caller)),
    })),
  );

  // The caller's own words, the user's forwarded messages, or both.
  api.post("/takode/councils/:id/add", (c) =>
    withManager(c, async (manager, caller, body) => {
      const member = body.member === undefined ? "all" : text(body.member, "member");
      const note = typeof body.message === "string" ? body.message : "";
      const forward: unknown[] = Array.isArray(body.forwardUserMessageIds) ? body.forwardUserMessageIds : [];
      if (forward.length === 0) return { added: await manager.addToCouncil(c.req.param("id"), member, note, caller) };
      const { imageStore } = ctx;
      const composed = await composeForwardedMessage(note, forward, {
        senderHistory: ctx.wsBridge.getSession(caller.sessionId)?.messageHistory ?? [],
        // Members run on the caller's machine and read its own copies, also sessions that join later.
        copyImage: async (ref) => ((await imageStore?.getOriginalPath(caller.sessionId, ref.imageId)) ? ref : null),
        attachmentPaths: async (refs) =>
          imageStore ? sendImagesToSessionHost({ imageStore, launcher: ctx.launcher }, caller.sessionId, refs) : [],
      });
      if ("error" in composed) throw new BatchError(composed.error);
      return { added: await manager.addToCouncil(c.req.param("id"), member, composed.deliveryContent, caller) };
    }),
  );

  api.post("/takode/councils/:id/ask", (c) =>
    withManager(c, async (manager, caller, body) => ({
      asked: await manager.askMembers(
        c.req.param("id"),
        text(body.member, "member"),
        text(body.message, "message"),
        caller,
      ),
    })),
  );

  api.post("/takode/councils/:id/close", (c) =>
    withManager(c, async (manager, caller) => ({
      council: view(await manager.closeCouncil(c.req.param("id"), caller)),
    })),
  );

  api.post("/takode/council-answer", (c) =>
    withManager(c, async (manager, caller, body) => {
      const answer = councilAnswerKindOf(body.answer);
      if (!answer) throw new BatchError('Say which answer it is: "first", "final", "merged" or "reply"');
      return manager.handIn(caller.sessionId, answer, text(body.text, "text"));
    }),
  );

  return api;
}

/** The council's members as Settings and `takode council members` show them, for the providers set up on a machine. */
function councilMembersView(installed: CouncilBackend[]): CouncilMembersView {
  const chosen = getSettings().councilMembers ?? null;
  const members = chosen ?? councilMembersOn(installed, null).members;
  const names = nameCouncilMembers(members);
  return { members: members.map((member, index) => ({ ...member, ...names[index]! })), custom: !!chosen, installed };
}

/** A list to save, or why it can't be. */
function checkedMembers(value: unknown): CouncilMemberChoice[] | string {
  if (!Array.isArray(value)) return "members must be a list, or null for the default members";
  if (value.length < MIN_COUNCIL_MEMBERS || value.length > MAX_COUNCIL_MEMBERS) {
    return `A council has ${MIN_COUNCIL_MEMBERS} to ${MAX_COUNCIL_MEMBERS} members`;
  }
  for (const raw of value as Partial<CouncilMemberChoice>[]) {
    if (!isCouncilBackend(raw?.backend)) return `A member's backend must be one of ${COUNCIL_BACKENDS.join(", ")}`;
    if (raw.reasoningEffort && !normalizeCouncilEffort(raw.backend, raw.reasoningEffort)) {
      return `${raw.reasoningEffort} is not a reasoning effort of ${COUNCIL_BACKEND_LABELS[raw.backend]}`;
    }
  }
  const members = normalizeCouncilMembers(value)!;
  for (const { backend, model, reasoningEffort } of members) {
    if (backend !== "codex") continue;
    const issue = findCodexReasoningEffortSupportIssue(getCachedCodexModelCatalog()?.models, model, reasoningEffort);
    if (issue) return formatCodexReasoningEffortSupportIssue(issue);
  }
  return members;
}

/**
 * The members a new council on the caller's machine gets, or those of them it named by key or
 * provider, and the providers on the user's list that are not set up there.
 */
function askedMembers(installed: readonly CouncilBackend[], requested: unknown) {
  if (installed.length === 0) {
    throw new BatchError(
      "An AI council needs Claude, Codex or Antigravity, and none is installed on this machine. Answer the question yourself.",
      409,
    );
  }
  const { members, left } = councilMembersOn(installed, getSettings().councilMembers);
  const names = nameCouncilMembers(members);
  const named = members.map(({ backend, model, reasoningEffort, focus }, index) => ({
    ...names[index]!,
    backend,
    ...(model ? { model } : {}),
    ...(reasoningEffort ? { effort: reasoningEffort } : {}),
    ...(focus ? { focus } : {}),
  }));
  if (!Array.isArray(requested) || requested.length === 0) return { members: named, left };
  for (const name of requested) {
    if (!named.some(({ key, backend }) => name === key || name === backend)) {
      throw unknownMember(
        String(name),
        named.map(({ key }) => key),
      );
    }
  }
  return { members: named.filter(({ key, backend }) => requested.includes(key) || requested.includes(backend)), left };
}

function unknownMember(name: string, keys: string[]): BatchError {
  return new BatchError(`No member ${name}; the members are ${keys.join(", ")}`, 404);
}

/** The thread a council is asked in. A leader's Main is only its log, so a leader names another one. */
function askedIn(value: unknown, isLeader: boolean): string {
  if (!isLeader) return "main";
  const target = typeof value === "string" ? normalizeThreadTarget(value) : null;
  if (!target || target.threadKey === "main") {
    throw new BatchError(
      'Name the thread the question belongs to: --thread q-N or t-N (open one with takode thread new "<subject>")',
    );
  }
  if (isThreadNumberKey(target.threadKey)) throw new BatchError(`There is no thread ${target.threadKey}`, 404);
  return target.threadKey;
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new BatchError(`${field} is required`);
  return value;
}
