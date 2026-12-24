import { useState } from "react";
import {
  COUNCIL_BACKEND_LABELS,
  COUNCIL_MESSAGE_SOURCE,
  COUNCIL_MESSAGE_TAG,
  type CouncilMemberView,
  type CouncilView,
} from "../../../shared/council.js";
import type { ChatMessage } from "../../types.js";
import { CouncilCard, CouncilFixtureContext, CouncilInHistory, CouncilsBelowContext } from "../CouncilCard.js";
import { MessageBubble } from "../MessageBubble.js";

const MINUTE = 60_000;

/** An answer that took `minutes`; the card shows only how long. */
const took = (minutes: number) => ({ at: 0, ms: minutes * MINUTE, chars: 20_000 });

/** Councils as `GET /api/councils/:id` shows them: in round one, merging without Gemini, done, and all from one provider. */
function playgroundCouncils(now: number): Record<string, CouncilView> {
  const member = (
    backend: CouncilMemberView["backend"],
    index: number,
    state: Partial<CouncilMemberView>,
  ): CouncilMemberView => ({
    key: backend,
    name: COUNCIL_BACKEND_LABELS[backend],
    backend,
    model: { claude: "fable", codex: "gpt-6.3-astra", antigravity: "gemini-4-neon" }[backend],
    effort: "xhigh",
    sessionId: `playground-council-${backend}`,
    sessionNum: 4241 + index,
    working: false,
    answers: {},
    ...state,
  });
  const council = (id: string, title: string, minutes: number, rest: Partial<CouncilView>): CouncilView => ({
    id,
    title,
    threadKey: "t-666",
    askerSessionId: "playground-council-asker",
    askerNum: 2851,
    phase: "answer",
    createdAt: now - minutes * MINUTE,
    members: [],
    ...rest,
  });
  return Object.fromEntries(
    [
      council("ac-answering", "Where Takode goes next", 14, {
        members: [
          member("claude", 0, { working: true, since: now - 14 * MINUTE }),
          member("codex", 1, { answers: { answer: took(12) } }),
          member("antigravity", 2, { working: true, since: now - 3 * MINUTE, replaced: true }),
        ],
      }),
      council("ac-merging", "One attention list or two, and which one the phone opens first", 41, {
        phase: "merge",
        merger: "claude",
        members: [
          member("claude", 0, {
            answers: { answer: took(17), critique: took(5) },
            working: true,
            since: now - 2 * MINUTE,
          }),
          member("codex", 1, { answers: { answer: took(5), critique: took(2) } }),
          member("antigravity", 2, {
            replaced: true,
            missing: { round: "answer", reason: "made no progress for 15 minutes twice" },
          }),
        ],
      }),
      council("ac-done", "Harder proof-repair tasks", 60, {
        phase: "done",
        merger: "claude",
        endedAt: now - 34 * MINUTE,
        members: [
          member("claude", 0, { answers: { answer: took(8), critique: took(3), merge: took(4) } }),
          member("codex", 1, { answers: { answer: took(5), critique: took(3) } }),
          member("antigravity", 2, { answers: { answer: took(7), critique: took(3) } }),
        ],
      }),
      council("ac-one-provider", "How to split the course into episodes", 6, {
        members: [
          member("codex", 0, { key: "practical", name: "Practical GPT-6.3 Astra", answers: { answer: took(5) } }),
          member("codex", 1, {
            key: "skeptical",
            name: "Skeptical GPT-6.3 Astra",
            working: true,
            since: now - 6 * MINUTE,
          }),
          member("codex", 2, {
            key: "exploratory",
            name: "Exploratory GPT-6.3 Astra",
            working: true,
            since: now - 6 * MINUTE,
          }),
        ],
      }),
    ].map((entry) => [entry.id, entry]),
  );
}

export function PlaygroundCouncilCards() {
  const [councils] = useState(() => playgroundCouncils(Date.now()));
  return (
    <CouncilFixtureContext.Provider value={councils}>
      <div className="space-y-3">
        {Object.values(councils).map(({ id, title, members }) => (
          <CouncilCard key={id} councilId={id} title={title} members={members} />
        ))}
      </div>
    </CouncilFixtureContext.Provider>
  );
}

/** While a council runs: a line where it was started, and its card at the end of the thread. */
export function PlaygroundRunningCouncil() {
  const [councils] = useState(() => playgroundCouncils(Date.now()));
  const council = councils["ac-answering"]!;
  return (
    <CouncilFixtureContext.Provider value={councils}>
      <CouncilsBelowContext.Provider value={[council.id]}>
        <div className="space-y-3">
          <CouncilInHistory councilId={council.id} title={council.title} members={council.members} />
          <CouncilCard councilId={council.id} atEnd />
        </div>
      </CouncilsBelowContext.Provider>
    </CouncilFixtureContext.Provider>
  );
}

/** The one message the session that asked gets, as the server words it, shortened. */
export function PlaygroundCouncilResultMessage() {
  const message: ChatMessage = {
    id: "playground-council-result",
    role: "user",
    content: [
      `${COUNCIL_MESSAGE_TAG} Harder proof-repair tasks: the merged answer is ready. It is for you to check and publish, not yet seen by the user.`,
      "",
      "- Claude (#4241): answered in 8m, final in 3m, merged in 4m",
      "- Codex (#4242): answered in 5m, final in 3m",
      "- Gemini (#4243): answered in 7m, final in 3m",
      "",
      "## How Codex's final ended",
      "",
      "I still rank mutation of correct proofs above mining failed ones, because its labels are certain.",
      "",
      "## Merged answer",
      "",
      "**Start with mutated proofs.** Three models answered this independently and then critiqued each other.",
    ].join("\n"),
    timestamp: Date.now() - 6_000,
    agentSource: { ...COUNCIL_MESSAGE_SOURCE },
  };
  return <MessageBubble message={message} sessionId="playground-council-asker" showTimestamp={false} />;
}
