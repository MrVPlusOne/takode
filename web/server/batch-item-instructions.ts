/**
 * What a batch item's session is told about its role, on top of Takode's lean
 * item instructions (see `buildCompanionInstructions({ batchItem: true })`), and
 * the permissions it starts with. The brief itself arrives as the session's
 * first message, from the owner.
 */

import { COUNCIL_BACKEND_LABELS, type CouncilBackend } from "../shared/council.js";
import { buildCouncilMemberInstructions } from "./council-messages.js";

/** Marks a session as a batch item; persisted with the session and shown to browsers. */
export interface BatchItemLink {
  batchId: string;
  batchName: string;
  itemKey: string;
  ownerSessionId: string;
  questId: string;
  /** The item works in its own worktree and branch (it changes code). */
  worktree: boolean;
  /** It is a member of an AI council: `batchName` is the council's title. */
  council?: boolean;
  /** The council member's name; members from before they had names are known by their backend. */
  memberName?: string;
}

/** What `takode notify` answers a batch item: items report instead of asking. */
export const BATCH_ITEM_NOTIFY_ERROR =
  "A batch item does not ask or notify. End your turn with a report that starts with `Blocked:` and says what you need; your batch's owner answers in this conversation.";

/**
 * An item's role instructions, rebuilt for every launch; `ownerNum` names its owner, `backend`
 * says how it waits for a long command.
 */
export function buildBatchItemInstructions(
  input: BatchItemLink & { ownerNum: number | null; backend?: string },
): string {
  if (input.council) {
    return buildCouncilMemberInstructions({
      title: input.batchName,
      member: input.memberName ?? COUNCIL_BACKEND_LABELS[input.itemKey as CouncilBackend] ?? input.itemKey,
      askerNum: input.ownerNum,
      waiting: waitingLine(input.backend),
    });
  }
  const owner = input.ownerNum != null ? `session #${input.ownerNum}` : "the quest's owner";
  return [
    "## Batch Item",
    "",
    `You are item \`${input.itemKey}\` of batch \`${input.batchName}\`: one of several similar pieces of [${input.questId}](quest:${input.questId}) that run side by side for its owner, ${owner}. Your first message is your brief from the owner. Do exactly that piece, then end your turn with your report.`,
    "",
    `- Work only on your piece${input.worktree ? ", in this worktree" : ", in the folder your brief names"}. Do not claim or change the quest and do not message other sessions.`,
    "- Never take a step that needs the user's approval, even when your brief asks for it: job launches, writes to shared data, messages to people, pushes or pull requests, landing, paid API calls beyond a small amount, or anything that cannot be undone. Stop instead and end your turn with a report that starts with `Blocked:` and says exactly what should be done; your owner gets the user's approval and does it.",
    input.worktree
      ? "- Commit your work on this worktree's branch; the owner merges it. Do not port, push or land it."
      : null,
    "- Make routine judgment calls yourself, but do not guess where different readings would give materially different results. When your brief is unclear that way, leaves such a decision open that is not yours, or lacks context you need, stop before doing the piece a way it may not mean, and end your turn with a report that starts with `Blocked:` and asks your specific question. The same when something else stops you. Do not use a question tool or notify anyone: the owner answers in this conversation.",
    "- Your last message is your report to the owner. Start it with `Done:`, `Blocked:` or `Failed:`, then say what you produced (files, your commit), how you checked it, and anything the owner should know. Takode keeps this report and may later archive the rest of this conversation.",
    `- You are finished when you end a turn with nothing of yours still running. ${waitingLine(input.backend)}${needsTimerToWait(input.backend) ? " Without a timer, ending your turn finishes your piece." : ""}`,
  ]
    .filter((line) => line !== null)
    .join("\n");
}

/** Codex and Antigravity do not resume a session when its own background command ends. */
function needsTimerToWait(backend: string | undefined): boolean {
  return backend === "codex" || backend === "antigravity";
}

/** How an item or council member waits for a long command, per backend. */
function waitingLine(backend: string | undefined): string {
  if (needsTimerToWait(backend)) {
    return "To wait for a long command, leave it running in the background, create a `takode timer` (with `--check` when a command can tell it is done) for when it should be done, and end your turn: the timer wakes you.";
  }
  return "To wait for a long command, run it in the background and end your turn: you continue when it ends.";
}

/**
 * A council member runs with the permissions of the session that asked: without prompts only when
 * that session runs without them, whatever its backend. A member that asks starts in Claude's
 * default mode instead of plan mode, since it has no plan to approve.
 */
export function councilMemberPermissions(askerMode: string | undefined, backend: string): Record<string, unknown> {
  const unprompted = askerMode === "bypassPermissions" || askerMode === "codex-full-access";
  if (unprompted) return itemPermissions("bypassPermissions", backend);
  return backend === "codex" ? itemPermissions(askerMode, backend) : { permissionMode: "default" };
}

/**
 * An item runs with the permission mode its owner's leader runs in, as `takode spawn` gives a
 * leader's workers, never more permissive: without prompts only when the leader runs without them.
 */
export function itemPermissions(leaderMode: string | undefined, backend: string): Record<string, unknown> {
  const codexMode = backend === "codex" && leaderMode?.startsWith("codex-") ? leaderMode : undefined;
  if (codexMode) return { permissionMode: codexMode };
  if (leaderMode !== "bypassPermissions") return {};
  return backend === "codex" ? { permissionMode: "codex-full-access", askPermission: false } : { askPermission: false };
}
