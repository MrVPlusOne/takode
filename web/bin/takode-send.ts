import {
  apiGet,
  apiPost,
  assertKnownFlags,
  err,
  formatInlineText,
  formatTime,
  getCredentials,
  parseFlags,
  readStdinText,
} from "./takode-core.js";
import { normalizeThreadTarget } from "../shared/thread-routing.js";
import { isCanonicalLeaderUserMessageId } from "../shared/leader-user-message-id.js";

/** Server record of a message queued for a session that was not running (server/message-delivery-tracker.ts). */
export interface MessageDelivery {
  id: string;
  status: "pending" | "queued" | "delivered" | "failed";
  reason?: string;
  queuedAt: number;
  settledAt?: number;
  followUp: boolean;
}

/** The thread a message named with --thread was filed under on the receiving leader. */
interface SentThread {
  threadKey: string;
  /** The named quest does not exist, so the message went to Main. */
  questNotFound?: string;
  /** The named quest is not on the receiving leader's board. */
  notOnRecipientBoard?: true;
  /** The named thread became part of this one (handed off to a quest or joined), so the message went here. */
  movedFrom?: string;
}

const SEND_FLAGS = ["--json", "--correction", "--stdin", "--thread", "--forward", "--no-reply"];
/** Flags that take a value, which is not part of the message. */
const VALUE_FLAGS = ["--thread", "--forward"];
const THREAD_REQUIRED =
  "Messages to a leader need --thread: the receiving leader's thread for this message. " +
  "Use --thread q-N for the quest it is about when that leader runs it or you are handing it over, " +
  "otherwise --thread main. Name the receiver's thread, not the one you are working in.";

const POLL_MS = 1_000;
/** The server ends `pending` after its 20 s wait window; this only guards against a server that never does. */
const MAX_WAIT_MS = 40_000;

export async function handleSend(base: string, args: string[]): Promise<void> {
  const sessionRef = args[0];
  const usage =
    "Usage: takode send <session> <message> [--forward <uN,...>] [--thread <main|q-N>] [--correction] [--no-reply] [--json]\n" +
    "       takode send <session> --stdin [--forward <uN,...>] [--thread <main|q-N>] [--correction] [--no-reply] [--json]\n" +
    "       takode send <session> --forward <uN,...> [--thread <main|q-N>] [--correction] [--no-reply] [--json]";
  const flags = parseFlags(args.slice(1));
  assertKnownFlags(flags, new Set(["json", "correction", "stdin", "thread", "forward", "no-reply"]), usage);

  const jsonMode = flags.json === true;
  const isCorrection = flags.correction === true;
  const useStdin = flags.stdin === true;
  const thread = flags.thread === undefined ? undefined : parseThreadFlag(flags.thread);
  const forward = flags.forward === undefined ? [] : parseForwardFlag(flags.forward);
  // A boolean flag: the word after it, if any, is still part of the message.
  const noReply = flags["no-reply"] !== undefined;

  const messageParts = args
    .slice(1)
    .filter((arg, i, rest) => !SEND_FLAGS.includes(arg) && !VALUE_FLAGS.includes(rest[i - 1] ?? ""));

  if (!sessionRef) err(usage);
  // A forwarded user message or a steering correction asks the worker to act, so it needs a reply.
  if (noReply && (forward.length > 0 || isCorrection))
    err("--no-reply cannot be combined with --forward or --correction.");
  if (useStdin && messageParts.length > 0) {
    err("Cannot combine --stdin with a positional message.");
  }

  const cleanContent = useStdin ? await readStdinText() : messageParts.join(" ");

  // A forward needs no note of the sender's own.
  if (!cleanContent.trim() && forward.length === 0) err(usage);

  // Guard: orchestrators can only send to herded sessions or other leaders
  const callerSessionId = getCredentials()?.sessionId;
  if (callerSessionId) {
    try {
      // Resolve target to a full UUID
      const targetSession = (await apiGet(base, `/sessions/${encodeURIComponent(sessionRef)}`)) as {
        sessionId: string;
        sessionNum?: number;
        name?: string;
        isGenerating?: boolean;
        archived?: boolean;
        isOrchestrator?: boolean;
        assistant?: boolean;
        batchItem?: { batchId: string; itemKey: string; council?: boolean };
      };
      const targetId = targetSession.sessionId;
      if (targetSession.archived) {
        const label = targetSession.name
          ? `#${targetSession.sessionNum ?? "?"} ${targetSession.name}`
          : `#${targetSession.sessionNum ?? sessionRef}`;
        err(`Cannot send to archived session ${label}.`);
      }

      if (targetSession.batchItem?.council) {
        const { batchId: council, itemKey: member } = targetSession.batchItem;
        err(
          `Session ${sessionRef} is a member of AI council ${council}. ` +
            `Use \`takode council add ${council} --member ${member}\` while it runs, or \`takode council ask ${council} ${member}\` once it is over.`,
        );
      }

      // A peer leader is never herded and is usually mid-turn, so messages to it
      // skip the busy-session guard and herd check. The server accepts them only from leaders.
      const isPeerLeader = targetSession.isOrchestrator === true && targetId !== callerSessionId;

      // A leader files incoming messages under one of its threads, and only the sender
      // knows which one the message belongs to, so messages to leaders must name it.
      if (targetSession.isOrchestrator === true && !thread) err(THREAD_REQUIRED);
      if (targetSession.isOrchestrator !== true && thread) err("--thread applies only to messages to a leader.");
      if (targetSession.isOrchestrator === true && noReply) err("--no-reply applies only to messages to your workers.");

      // The assistant is woken for every change in the leaders' work, so it is often mid-turn, and a
      // message just joins its updates; the guard is for a worker's task, which it would cut into.
      const isAssistant = targetSession.assistant === true;

      // Guard: block sends to running sessions unless --correction is used
      if (!isPeerLeader && !isAssistant && targetSession.isGenerating && !isCorrection) {
        const label = targetSession.name
          ? `#${targetSession.sessionNum ?? "?"} ${targetSession.name}`
          : `#${targetSession.sessionNum ?? sessionRef}`;
        err(
          `Session ${label} is currently working. ` +
            `Queue this task and send it after the session finishes. ` +
            `Use "takode send ${sessionRef} <message> --correction" if this is a steering message for the current task.`,
        );
      }

      // Check herd membership: the assistant is in no herd, and any leader may write to it.
      if (!isPeerLeader && !isAssistant) {
        const herdList = (await apiGet(base, `/sessions/${encodeURIComponent(callerSessionId)}/herd`)) as Array<{
          sessionId: string;
        }>;
        if (!herdList.some((s) => s.sessionId === targetId)) {
          err(`Cannot send to session ${sessionRef} — not in your herd. Run \`takode herd ${sessionRef}\` first.`);
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // If error is from our own guards (herd check, running check), re-throw
      if (
        msg.includes("AI council") ||
        msg.includes("not in your herd") ||
        msg.includes("currently working") ||
        msg.includes("archived session") ||
        msg.includes("--thread") ||
        msg.includes("--no-reply")
      ) {
        throw e;
      }
      // Other errors (session not found, etc.) — let the send call handle it
    }
  }

  // Identify the calling session so the receiver can show an agent badge
  let agentSource: { sessionId: string; sessionLabel?: string } | undefined;
  if (callerSessionId) {
    let sessionLabel: string | undefined;
    try {
      const sessions = (await apiGet(base, "/takode/sessions")) as Array<{
        sessionId: string;
        sessionNum?: number;
        name?: string;
      }>;
      const own = sessions.find((s) => s.sessionId === callerSessionId);
      if (own) {
        sessionLabel = own.name
          ? `#${own.sessionNum ?? "?"} ${own.name}`
          : `#${own.sessionNum ?? callerSessionId.slice(0, 8)}`;
      }
    } catch {
      // Non-critical — send without label
    }
    agentSource = { sessionId: callerSessionId, ...(sessionLabel ? { sessionLabel } : {}) };
  }

  const result = (await apiPost(base, `/sessions/${encodeURIComponent(sessionRef)}/message`, {
    content: cleanContent,
    ...(agentSource ? { agentSource } : {}),
    ...(thread ? { threadKey: thread } : {}),
    ...(forward.length ? { forwardUserMessageIds: forward } : {}),
    ...(noReply ? { noReply: true } : {}),
    trackDelivery: true,
  })) as {
    delivery?: string;
    paused?: boolean;
    diagnostic?: string;
    messageDelivery?: MessageDelivery;
    thread?: SentThread;
  };
  if (result.messageDelivery) result.messageDelivery = await awaitDelivery(base, result.messageDelivery);

  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  const target = formatInlineText(sessionRef);
  if (result.thread) console.log(describeSentThread(result.thread));
  if (result.paused) {
    console.log(
      `[${formatTime(Date.now())}] ✓ Message held for paused session ${target}. ${
        result.diagnostic ?? "Unpause to resume delivery."
      }`,
    );
  } else if (result.delivery === "dropped") {
    console.log(`[${formatTime(Date.now())}] ✗ Session ${target} did not accept the message.`);
    process.exitCode = 1;
  } else {
    const forwarding = forward.length ? ` forwarding ${forward.join(", ")}` : "";
    printDelivery(`Message to session ${target}${forwarding}`, result.delivery, result.messageDelivery);
  }
}

/** Poll a queued message until the server's short wait window gives a definite answer or ends. */
export async function awaitDelivery(base: string, delivery: MessageDelivery): Promise<MessageDelivery> {
  const giveUpAt = Date.now() + MAX_WAIT_MS;
  let current = delivery;
  while (current.status === "pending" && Date.now() < giveUpAt) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    current = (await apiGet(base, `/takode/messages/${encodeURIComponent(current.id)}`)) as MessageDelivery;
  }
  return current;
}

/** Print what happened to a message; a failed delivery sets a non-zero exit code. */
export function printDelivery(
  subject: string,
  delivery: string | undefined,
  tracked: MessageDelivery | undefined,
): void {
  const time = `[${formatTime(Date.now())}]`;
  if (!tracked) {
    // Older servers do not track queued messages, so "queued" is all that is known.
    const note =
      delivery === "queued" ? " queued; the session is not running, so it is not delivered yet" : " delivered";
    console.log(`${time} ${delivery === "queued" ? "…" : "✓"} ${subject}${note}`);
    return;
  }
  const reason = formatInlineText(tracked.reason ?? "unknown reason");
  if (tracked.status === "delivered") {
    const waited = Math.max(1, Math.round(((tracked.settledAt ?? tracked.queuedAt) - tracked.queuedAt) / 1000));
    console.log(`${time} ✓ ${subject} delivered after the session started (${waited}s)`);
  } else if (tracked.status === "failed") {
    const later = tracked.followUp ? "; you will get a message_delivery herd event if it is delivered later" : "";
    console.log(`${time} ✗ ${subject} NOT delivered: ${reason}. It stays queued there${later}. (${tracked.id})`);
    process.exitCode = 1;
  } else {
    const later = tracked.followUp ? " You will get a message_delivery herd event when it is delivered or fails." : "";
    console.log(`${time} … ${subject} queued, NOT delivered yet: ${reason}.${later} (${tracked.id})`);
  }
}

function parseThreadFlag(value: string | boolean): string {
  const target = typeof value === "string" ? normalizeThreadTarget(value) : null;
  if (!target) err("--thread must be main or a quest ID such as q-42.");
  return target.threadKey;
}

/** `--forward u12,u14`: the user messages to pass on, by the IDs their tags show (`id:uN`). */
export function parseForwardFlag(value: string | boolean): string[] {
  const ids = typeof value === "string" ? value.split(",").map((id) => id.trim()) : [];
  if (ids.length === 0 || ids.some((id) => !isCanonicalLeaderUserMessageId(id))) {
    err("--forward takes user message IDs as their tags show them, such as u12 or u12,u14.");
  }
  return ids;
}

function describeSentThread(thread: SentThread): string {
  if (thread.questNotFound) {
    return `Thread: Main (${formatInlineText(thread.questNotFound)} does not exist, so the message went to Main)`;
  }
  if (thread.threadKey === "main") return "Thread: Main";
  const moved = thread.movedFrom
    ? ` (${formatInlineText(thread.movedFrom)} is part of ${formatInlineText(thread.threadKey)} now)`
    : "";
  const note = thread.notOnRecipientBoard
    ? " -- not on the receiver's board (expected for a handoff; otherwise check you named the receiver's thread, not your own)"
    : "";
  return `Thread: ${thread.threadKey}${moved}${note}`;
}
