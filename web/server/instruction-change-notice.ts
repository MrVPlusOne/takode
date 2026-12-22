import { structuredPatch } from "diff";
import { INSTRUCTION_CHANGE_NOTICE_SOURCE_ID } from "../shared/injected-event-message.js";
import type { BrowserUserMessage } from "./bridge/adapter-browser-routing-message-types.js";
import { normalizeAdapterUserMessage } from "./bridge/user-message-delivery.js";

/**
 * Antigravity takes Takode's instructions once, when its conversation begins
 * (`session/new`), and keeps them for the whole conversation: a resume cannot
 * replace them. `injectedSystemPrompt`, which Session Info shows, is therefore
 * set when a conversation begins (`recordAntigravityInstructions`) and not at
 * a resume. When Takode would launch the session with other instructions now
 * (a new Takode version, a session turned into a leader), the next input the
 * session gets carries a note with the change, the way changed skills are
 * announced (`skill-change-notice.ts`); the check runs as the input arrives,
 * which may be before the session's process is started again. Once that input
 * is accepted, the conversation holds the new instructions.
 *
 * Codex has the same limit but takes the note at the resume itself: see `codexInstructionChange`.
 */

const INSTRUCTION_CHANGE_NOTICE_SOURCE = {
  sessionId: INSTRUCTION_CHANGE_NOTICE_SOURCE_ID,
  sessionLabel: "Instructions Changed",
};
/** A diff up to this long goes into the note; a larger change sends the new instructions whole. */
const MAX_DIFF_CHARS = 8_000;
const DIFF_CONTEXT_LINES = 2;

/** The launcher's record of an Antigravity session's conversation and the instructions it holds. */
export interface AntigravityInstructionsRecord {
  cliSessionId?: string;
  injectedSystemPrompt?: string;
}

/** Record the instructions built for a launch: a new conversation receives them; a resumed one keeps its own. */
export function recordAntigravityInstructions(info: AntigravityInstructionsRecord, instructions: string): void {
  if (!info.cliSessionId) info.injectedSystemPrompt = instructions;
}

/**
 * The input to deliver with a note on how `current` (the instructions a launch
 * would get now) differs from what the conversation holds, and a function to
 * call once it was accepted; null when they are the same or there is no
 * conversation yet (a new one begins with `current`).
 */
export function checkInstructionChange(
  session: { id: string },
  message: BrowserUserMessage,
  info: AntigravityInstructionsRecord | undefined,
  current: string | undefined,
): { message: BrowserUserMessage; accept: () => void } | null {
  if (!info?.cliSessionId || info.injectedSystemPrompt === undefined || !current) return null;
  if (current === info.injectedSystemPrompt) return null;
  // Compile the attachment paths first: setting deliveryContent hides imageRefs from delivery.
  const primary = normalizeAdapterUserMessage(session, message, message.imageRefs);
  if (primary?.type !== "user_message") return null;
  const notice = formatInstructionChangeNotice(info.injectedSystemPrompt, current);
  return {
    message: {
      ...message,
      deliveryContent: `${primary.content}\n\n${notice}`,
      historyFollowUps: [
        ...(message.historyFollowUps ?? []),
        { content: notice, agentSource: INSTRUCTION_CHANGE_NOTICE_SOURCE },
      ],
    },
    accept: () => {
      info.injectedSystemPrompt = current;
    },
  };
}

/**
 * The launcher's record of a Codex session: `injectedSystemPrompt` is what its process started with, and
 * `codexConversationInstructions` what its conversation still follows, kept only while that is older.
 */
export interface CodexInstructionsRecord extends AntigravityInstructionsRecord {
  codexConversationInstructions?: string;
}

/** The note a resumed Codex conversation is due, and what to call once the conversation has it. */
export interface CodexInstructionChange {
  note: string;
  added: () => void;
}

/**
 * Codex too keeps following the instructions its conversation began with after a resume, until it
 * compacts, whatever its new process was started with. It lets a client add to a resumed conversation,
 * though, so the change goes in right at the resume (`addCodexInstructionChange`), before any input. Call
 * this for each new process, before `instructions` are recorded as its own; undefined when the
 * conversation already has them or begins with them. A change that did not go in goes with the next
 * resume. The user's `AGENTS.md` needs none of this: Codex reads it again at every resume.
 */
export function codexInstructionChange(
  info: CodexInstructionsRecord,
  instructions: string,
  persist: () => void,
): CodexInstructionChange | undefined {
  const held = info.codexConversationInstructions ?? info.injectedSystemPrompt;
  info.codexConversationInstructions = undefined;
  if (!info.cliSessionId || !held || !instructions || held === instructions) return undefined;
  info.codexConversationInstructions = held;
  return {
    note: formatInstructionChangeNotice(held, instructions),
    added: () => {
      info.codexConversationInstructions = undefined;
      persist();
    },
  };
}

/** The note: the change as a diff, or the new instructions whole when the change is large. */
export function formatInstructionChangeNotice(before: string, after: string): string {
  const diff = instructionDiff(before, after);
  const fence = codeFence(diff.length <= MAX_DIFF_CHARS ? diff : after);
  if (diff.length <= MAX_DIFF_CHARS) {
    return [
      "[Instructions changed] Takode's instructions for you changed since this conversation began. Follow them as changed here; the rest is as you have it:",
      `${fence}diff`,
      diff,
      fence,
    ].join("\n");
  }
  return [
    "[Instructions changed] Takode's instructions for you changed too much since this conversation began to show as a change. These replace the Takode instructions you began with:",
    fence,
    after,
    fence,
  ].join("\n");
}

function instructionDiff(before: string, after: string): string {
  const patch = structuredPatch("", "", before, after, undefined, undefined, { context: DIFF_CONTEXT_LINES });
  const lines: string[] = [];
  for (const hunk of patch.hunks) {
    lines.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`);
    // "\ No newline at end of file" says nothing to the agent.
    lines.push(...hunk.lines.filter((line) => !line.startsWith("\\")));
  }
  return lines.join("\n");
}

/** The instructions contain code fences, so the note's fence must be longer than any backtick run in it. */
function codeFence(text: string): string {
  const longestRun = Math.max(0, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  return "`".repeat(Math.max(3, longestRun + 1));
}
