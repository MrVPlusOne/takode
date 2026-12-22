/**
 * One line of news per thread for a leader's Home: what is newest in each quest or thread, from
 * what agents already wrote. A quest's line is its latest phase note's summary (a finished quest's,
 * its debrief summary); a thread's is the leader's latest answer there. The leader's Waiting words
 * for the thread take its place while they are newer (`withNewerWaiting`).
 */
import type { QuestmasterTask } from "./quest-types.js";
import type { BrowserIncomingMessage } from "./session-types.js";
import { normalizeThreadKey } from "../shared/leader-projection.js";
import type { LeaderThreadStatus } from "../shared/thread-status-marker.js";

export interface HomeLine {
  text: string;
  /** When the news it tells is from. */
  at: number;
  /** Where it comes from; `waiting` is the leader's Thread Waiting status. */
  source: "note" | "debrief" | "answer" | "assistant" | "waiting";
}

const MAX_LINE = 160;

/** A quest's newest news, or null when nothing was written yet. */
export function questHomeLine(quest: QuestmasterTask): HomeLine | null {
  const record = quest as QuestmasterTask & { debriefTldr?: string; debrief?: string; completedAt?: number };
  if (record.status === "done") {
    const text = firstLine(record.debriefTldr ?? record.debrief ?? "");
    if (text) return { text, at: record.completedAt ?? 0, source: "debrief" };
  }
  const notes = (record.feedback ?? []).filter((entry) => entry.author === "agent" && entry.kind === "phase_summary");
  const note = notes.at(-1);
  const text = note ? firstLine(note.tldr ?? note.text) : "";
  return text ? { text, at: note!.ts, source: "note" } : null;
}

/**
 * A thread's line, or the leader's Thread Waiting words for the thread when they are newer than the
 * news the line tells, until newer news comes. Jiayi (Dec 1): after a new request, the line kept
 * telling the last finished one while the leader was at work on it. Ready words never take its
 * place: they are the leader's note on a result the line already tells (Jiayi chose Waiting only).
 */
export function withNewerWaiting(line: HomeLine | undefined, status: LeaderThreadStatus | null): HomeLine | undefined {
  if (status?.kind !== "waiting") return line;
  // A status is one plain line, often naming a session ("#3568 …"), which `firstLine` would take
  // for a heading.
  const text = clipped(status.summary.trim());
  if (!text || (line && line.at >= status.timestamp)) return line;
  return { text, at: status.timestamp, source: "waiting" };
}

/** The leader's latest answer in each of `threadKeys`, as a line. */
export function threadHomeLines(
  history: readonly BrowserIncomingMessage[],
  threadKeys: readonly string[],
): Record<string, HomeLine> {
  const wanted = new Set(threadKeys.map(normalizeThreadKey));
  const lines: Record<string, HomeLine> = {};
  // Counted, not `Object.keys(lines).length` per message: threads without an answer make this walk
  // the whole history, and a big leader's (50k messages, 350 threads) then blocked the server for
  // ~0.2 s on every Home load.
  let found = 0;
  for (let index = history.length - 1; index >= 0 && found < wanted.size; index--) {
    const message = history[index]!;
    if (message.type !== "assistant" || message.leaderThreadRole !== "answer" || !message.threadKey) continue;
    const key = normalizeThreadKey(message.threadKey);
    if (!wanted.has(key) || lines[key]) continue;
    const text = firstLine(
      (message.message?.content ?? []).map((block) => (block.type === "text" ? block.text : "")).join("\n"),
    );
    if (!text) continue;
    lines[key] = { text, at: typeof message.timestamp === "number" ? message.timestamp : 0, source: "answer" };
    found++;
  }
  return lines;
}

/** The first line of prose, without list markers, emphasis or link targets, kept short. */
export function firstLine(markdown: string): string {
  const line =
    markdown
      .split("\n")
      .map((candidate) => candidate.trim())
      .find((candidate) => candidate && !/^(#|```|\|)/.test(candidate)) ?? "";
  const plain = line
    .replace(/^[-*+]\s+|^\d+\.\s+/, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .trim();
  return clipped(plain);
}

function clipped(line: string): string {
  return line.length > MAX_LINE ? `${line.slice(0, MAX_LINE - 1).trimEnd()}…` : line;
}
