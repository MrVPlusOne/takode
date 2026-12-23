import {
  firstVisibleIndex,
  INVISIBLE_CHARACTERS,
  markerLineText,
  trimLeadingInvisible,
  trimMarkerLineStart,
} from "./marker-lines.js";
import { isCanonicalLeaderUserMessageId } from "./leader-user-message-id.js";
import {
  isThreadNumberKey,
  normalizeTopicKey,
  threadAddress,
  THREAD_NUMBER_PATTERN,
  TOPIC_THREAD_KEY_PATTERN,
} from "./topic-thread-key.js";

export type ThreadRouteTarget = {
  threadKey: string;
  questId?: string;
};

export type LeaderThreadTextRole = "commentary" | "answer";

export type ThreadRouteParseResult =
  | {
      ok: true;
      target: ThreadRouteTarget;
      role?: LeaderThreadTextRole;
      answerUserMessageIds?: string[];
      /** Set on an urgent answer (`A!`): the user should read it soon. */
      urgent?: true;
      /** Set on a quiet answer (`A-`): it tells the user nothing new, so its thread stays read. */
      quiet?: true;
      body: string;
    }
  | {
      ok: false;
      reason: "missing" | "invalid" | "invalid_role";
      marker?: string;
      body: string;
    };

/**
 * A thread key as written in markers and commands: Main, a quest, or a thread, by its number
 * (`t-17`) or its older handle (`topic:<handle>`, see `topic-thread-key.ts`).
 */
export const THREAD_KEY_PATTERN = String.raw`main|q-\d+|${THREAD_NUMBER_PATTERN}|${TOPIC_THREAD_KEY_PATTERN}`;

// An answer marker may list the user-message IDs it answers, or none for a
// result presented on the leader's own initiative ([thread:q-N:A]). `A!` marks
// an urgent answer ([thread:q-N:A!:u1]), `A-` a quiet one ([thread:q-N:A-:u1]),
// which always names the messages it answers.
const MARKER_SUFFIX = String.raw`(?::(C)|:(A)(!|-(?=:u))?(?::(u[1-9]\d*(?:,u[1-9]\d*)*))?)?\]`;
const TEXT_THREAD_MARKER_RE = new RegExp(
  String.raw`^\[thread:(${THREAD_KEY_PATTERN})${MARKER_SUFFIX}(?=$|[ \t${INVISIBLE_CHARACTERS}]|\r?\n)`,
  "i",
);
const TEXT_THREAD_MARKER_AT_LINE_START_RE = new RegExp(
  String.raw`^\[thread:(${THREAD_KEY_PATTERN})${MARKER_SUFFIX}`,
  "i",
);
const TEXT_THREAD_DESTINATION_PREFIX_RE = new RegExp(String.raw`^\[thread:(${THREAD_KEY_PATTERN}):`, "i");
const MARKDOWN_FENCE_RE = /^\s*(`{3,}|~{3,})/;
const COMMAND_THREAD_COMMENT_RE = new RegExp(String.raw`^#\s*thread:(${THREAD_KEY_PATTERN})\s*$`);
const QUEST_MENTION_RE = /\bq-\d+\b/gi;
const LEADING_QUEST_TARGET_RE = /^(?:work on|advance|review|reopen)\b/i;

export type ThreadRoutingMarkdownFenceState = {
  marker: string;
  length: number;
};

export function advanceThreadRoutingMarkdownFence(
  fence: ThreadRoutingMarkdownFenceState | null,
  line: string,
): { fence: ThreadRoutingMarkdownFenceState | null; isFenceLine: boolean } {
  const token = line.match(MARKDOWN_FENCE_RE)?.[1];
  if (!token) return { fence, isFenceLine: false };
  if (fence) {
    return {
      fence: token[0] === fence.marker && token.length >= fence.length ? null : fence,
      isFenceLine: true,
    };
  }
  return { fence: { marker: token[0]!, length: token.length }, isFenceLine: true };
}

export function isQuestThreadKey(threadKey: string): boolean {
  return /^q-\d+$/.test(threadKey);
}

/** Whether a thread key is a topic's own thread. */
export function isTopicThreadKey(threadKey: string): boolean {
  return normalizeTopicKey(threadKey) !== null;
}

export function normalizeThreadTarget(raw: string): ThreadRouteTarget | null {
  const threadKey = raw.trim().toLowerCase();
  if (threadKey === "main") return { threadKey };
  if (isQuestThreadKey(threadKey)) return { threadKey, questId: threadKey };
  const topicKey = normalizeTopicKey(threadKey);
  if (topicKey) return { threadKey: topicKey };
  // A thread number this side doesn't know stays as written, so an unknown thread is reported.
  return isThreadNumberKey(threadKey) ? { threadKey } : null;
}

export function inferThreadTargetFromTextContent(text: string): ThreadRouteTarget | null {
  const uniqueQuestIds = uniqueQuestMentions(text);
  if (uniqueQuestIds.length === 1) {
    return normalizeThreadTarget(uniqueQuestIds[0]);
  }

  const leadingLine = firstLeadingQuestTargetLine(text);
  if (!leadingLine) return null;

  const leadingQuestIds = uniqueQuestMentions(leadingLine);
  if (leadingQuestIds.length !== 1) return null;
  return normalizeThreadTarget(leadingQuestIds[0]);
}

export function formatThreadMarker(
  threadKey: string,
  role?: LeaderThreadTextRole,
  answerUserMessageIds: readonly string[] = [],
  options: { urgent?: boolean; quiet?: boolean } = {},
): string {
  // Threads are written by their number (`t-17`) where it is known.
  const address = threadAddress(threadKey);
  if (role === "answer") {
    if (
      answerUserMessageIds.some((id) => !isCanonicalLeaderUserMessageId(id)) ||
      new Set(answerUserMessageIds).size !== answerUserMessageIds.length
    ) {
      throw new Error("Answer thread markers accept only unique canonical user-message IDs.");
    }
    const answerRole = options.urgent ? "A!" : options.quiet ? "A-" : "A";
    return answerUserMessageIds.length === 0
      ? `[thread:${address}:${answerRole}]`
      : `[thread:${address}:${answerRole}:${answerUserMessageIds.join(",")}]`;
  }
  const suffix = role === "commentary" ? ":C" : "";
  return `[thread:${address}${suffix}]`;
}

export function isThreadTextMarkerLikeAtLineStart(text: string): boolean {
  return /^\[thread:/i.test(text);
}

export function parseThreadTextPrefix(text: string): ThreadRouteParseResult {
  const markerStart = firstVisibleIndex(text);
  if (markerStart === null) return { ok: false, reason: "missing", body: text };

  const candidate = text.slice(markerStart);
  const match = TEXT_THREAD_MARKER_RE.exec(candidate);
  if (!match) {
    const markerLike = isThreadTextMarkerLikeAtLineStart(candidate) ? extractThreadMarkerLike(candidate) : undefined;
    const reason =
      markerLike && TEXT_THREAD_DESTINATION_PREFIX_RE.test(candidate)
        ? "invalid_role"
        : markerLike
          ? "invalid"
          : "missing";
    return { ok: false, reason, marker: markerLike, body: text };
  }

  const target = normalizeThreadTarget(match[1]);
  const marker = match[0];
  if (!target) return { ok: false, reason: "invalid", marker, body: text };
  const body = removeSingleThreadMarkerSeparator(candidate.slice(marker.length));
  const conflictingMarker = firstUnfencedThreadTextMarkerLike(body);
  if (conflictingMarker) {
    return { ok: false, reason: "invalid_role", marker: conflictingMarker, body: text };
  }
  const role = normalizeThreadTextRole(match[2], match[3]);
  const answerUserMessageIds = normalizeAnswerUserMessageIds(match[3], match[5]);
  if (match[5] && !answerUserMessageIds) {
    return { ok: false, reason: "invalid_role", marker: extractThreadMarkerLike(candidate), body: text };
  }
  return {
    ok: true,
    target,
    ...(role ? { role } : {}),
    ...(answerUserMessageIds ? { answerUserMessageIds } : {}),
    ...(match[4] === "!" ? { urgent: true as const } : {}),
    ...(match[4] === "-" ? { quiet: true as const } : {}),
    body,
  };
}

export function parseThreadTextLineStartMarker(text: string): ThreadRouteParseResult {
  const match = TEXT_THREAD_MARKER_AT_LINE_START_RE.exec(text);
  if (!match) {
    const markerLike = isThreadTextMarkerLikeAtLineStart(text) ? extractThreadMarkerLike(text) : undefined;
    const reason =
      markerLike && TEXT_THREAD_DESTINATION_PREFIX_RE.test(text) ? "invalid_role" : markerLike ? "invalid" : "missing";
    return { ok: false, reason, marker: markerLike, body: text };
  }

  const target = normalizeThreadTarget(match[1]);
  const marker = match[0];
  if (!target) return { ok: false, reason: "invalid", marker, body: text };
  const body = removeSingleThreadMarkerSeparator(text.slice(marker.length));
  const conflictingMarker = firstUnfencedThreadTextMarkerLike(body);
  if (conflictingMarker) {
    return { ok: false, reason: "invalid_role", marker: conflictingMarker, body: text };
  }
  const role = normalizeThreadTextRole(match[2], match[3]);
  const answerUserMessageIds = normalizeAnswerUserMessageIds(match[3], match[5]);
  if (match[5] && !answerUserMessageIds) {
    return { ok: false, reason: "invalid_role", marker: extractThreadMarkerLike(text), body: text };
  }
  return {
    ok: true,
    target,
    ...(role ? { role } : {}),
    ...(answerUserMessageIds ? { answerUserMessageIds } : {}),
    ...(match[4] === "!" ? { urgent: true as const } : {}),
    ...(match[4] === "-" ? { quiet: true as const } : {}),
    body,
  };
}

function normalizeThreadTextRole(
  commentaryMarker: string | undefined,
  answerMarker: string | undefined,
): LeaderThreadTextRole | undefined {
  if (answerMarker) return "answer";
  return commentaryMarker?.toUpperCase() === "C" ? "commentary" : undefined;
}

/** An answer's IDs; an empty list for an answer that names none. */
function normalizeAnswerUserMessageIds(
  answerMarker: string | undefined,
  value: string | undefined,
): string[] | undefined {
  if (!answerMarker) return undefined;
  if (!value) return [];
  const ids = value.toLowerCase().split(",");
  return new Set(ids).size === ids.length ? ids : undefined;
}

function firstUnfencedThreadTextMarkerLike(text: string): string | null {
  let fence: ThreadRoutingMarkdownFenceState | null = null;
  for (const line of text.split(/\r?\n/)) {
    const wasInsideFence = fence !== null;
    const transition = advanceThreadRoutingMarkdownFence(fence, line);
    fence = transition.fence;
    if (wasInsideFence || transition.isFenceLine) {
      continue;
    }
    const candidate = trimMarkerLineStart(line);
    if (isThreadTextMarkerLikeAtLineStart(candidate)) return extractThreadMarkerLike(candidate);
  }
  return null;
}

export function parseCommandThreadComment(command: string): ThreadRouteTarget | null {
  const lines = command.split(/\r?\n/);
  const first = firstNonEmptyLine(lines);
  if (!first) return null;
  const match = COMMAND_THREAD_COMMENT_RE.exec(first.text);
  return match ? normalizeThreadTarget(match[1]) : null;
}

export function stripCommandThreadComment(command: string): string {
  const lines = command.split(/\r?\n/);
  const first = firstNonEmptyLine(lines);
  if (!first || !COMMAND_THREAD_COMMENT_RE.test(first.text)) return command;
  return removeLineAt(lines, first.index);
}

function firstNonEmptyLine(lines: string[]): { index: number; text: string } | null {
  for (let index = 0; index < lines.length; index++) {
    const text = markerLineText(lines[index] ?? "");
    if (text) return { index, text };
  }
  return null;
}

function extractThreadMarkerLike(text: string): string {
  return /^\[thread:[^\]]*\]/.exec(text)?.[0] ?? text.split(/\r?\n/, 1)[0] ?? text;
}

function uniqueQuestMentions(text: string): string[] {
  const mentions = new Set<string>();
  for (const match of text.matchAll(QUEST_MENTION_RE)) {
    mentions.add(match[0].toLowerCase());
  }
  return [...mentions];
}

function firstLeadingQuestTargetLine(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const candidate = stripTranscriptPrefix(line.trim());
    if (!candidate) continue;
    if (LEADING_QUEST_TARGET_RE.test(candidate)) return candidate;
    if (uniqueQuestMentions(candidate).length > 0) return null;
  }
  return null;
}

function stripTranscriptPrefix(line: string): string {
  const withoutIndex = line.replace(/^\[\d+\]\s+/, "");
  const withoutSpeaker = withoutIndex.replace(/^(?:leader|user|human|system|agent(?:\([^)]*\))?)\s*:\s*/i, "");
  return withoutSpeaker.replace(/^["']+/, "").trimStart();
}

function removeLineAt(lines: string[], index: number): string {
  const next = lines.slice();
  next.splice(index, 1);
  return next.join("\n").replace(/^\n+/, "");
}

function removeSingleThreadMarkerSeparator(marked: string): string {
  // Invisible characters a model put right after the marker belong to the marker, not the body.
  const body = trimLeadingInvisible(marked);
  if (body.startsWith("\r\n")) return body.slice(2);
  if (body.startsWith("\n") || body.startsWith("\r") || body.startsWith(" ") || body.startsWith("\t")) {
    return body.slice(1);
  }
  return body;
}
