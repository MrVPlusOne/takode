import { describe, expect, it } from "vitest";
import { buildFeedModel } from "../hooks/use-feed-model.js";
import type { ChatMessage, LeaderThreadResponseProjection, LeaderThreadResponseState } from "../types.js";
import { buildFeedSections } from "./message-feed-sections.js";
import { readyThreadResponseAppliesToTurn, resolveThreadResponses } from "./thread-response-presentation.js";

const THREAD_KEY = "q-2024";

function user(answerId: string, historyIndex: number): ChatMessage {
  return {
    id: `raw-${answerId}`,
    role: "user",
    content: answerId,
    timestamp: historyIndex,
    historyIndex,
    metadata: {
      leaderResponseCoverageVersion: 1,
      leaderUserMessageId: answerId,
      threadKey: THREAD_KEY,
      questId: THREAD_KEY,
      threadRefs: [{ threadKey: THREAD_KEY, questId: THREAD_KEY, source: "explicit" }],
    },
  };
}

function answer(input: { id: string; answerIds: string[]; historyIndex: number; content?: string }): ChatMessage {
  return {
    id: input.id,
    role: "assistant",
    content: input.content ?? input.id,
    timestamp: input.historyIndex,
    historyIndex: input.historyIndex,
    metadata: {
      leaderThreadRole: "answer",
      threadKey: THREAD_KEY,
      questId: THREAD_KEY,
      threadRefs: [{ threadKey: THREAD_KEY, questId: THREAD_KEY, source: "explicit" }],
      threadAnswer: {
        version: 2,
        answerUserMessageIds: input.answerIds,
        observedHistoryLength: input.historyIndex,
      },
    },
  };
}

function answerState(input: {
  id: string;
  answerIds: string[];
  referencedIds: string[];
  coveredAnswerIds?: string[];
  coveredIds?: string[];
  historyIndex: number;
  source?: "explicit" | "legacy";
}): LeaderThreadResponseState {
  return {
    version: 2,
    threadKey: THREAD_KEY,
    questId: THREAD_KEY,
    answerUserMessageIds: input.answerIds,
    referencedUserMessageIds: input.referencedIds,
    coveredAnswerUserMessageIds: input.coveredAnswerIds ?? input.answerIds,
    coveredUserMessageIds: input.coveredIds ?? input.referencedIds,
    currentMessageId: input.id,
    currentHistoryIndex: input.historyIndex,
    createdAt: input.historyIndex,
    updatedAt: input.historyIndex,
    source: input.source ?? "explicit",
  };
}

function projection(overrides: Partial<LeaderThreadResponseProjection> = {}): LeaderThreadResponseProjection {
  return {
    version: 2,
    threadKey: THREAD_KEY,
    cutoverHistoryIndex: 10,
    pendingMessageCount: 0,
    pendingMessages: [],
    ready: true,
    currentAnswers: [
      answerState({
        id: "a-current",
        answerIds: ["u1", "u2"],
        referencedIds: ["raw-u1", "raw-u2"],
        historyIndex: 14,
      }),
      answerState({ id: "b-current", answerIds: ["u3"], referencedIds: ["raw-u3"], historyIndex: 16 }),
    ],
    ...overrides,
  };
}

function sections(messages: ChatMessage[]) {
  return buildFeedSections(buildFeedModel(messages, true).turns, 30);
}

function validMessages(): ChatMessage[] {
  return [
    user("u1", 10),
    user("u2", 11),
    answer({ id: "a-old", answerIds: ["u1", "u2"], historyIndex: 13 }),
    answer({ id: "a-current", answerIds: ["u1", "u2"], historyIndex: 14 }),
    user("u3", 15),
    answer({
      id: "b-current",
      answerIds: ["u3"],
      historyIndex: 16,
      content: "Answer response\n\n{[(Quest Quiz: q-2024)]}",
    }),
  ];
}

describe("explicit answer presentation", () => {
  it("keeps each current answer in its source turn and separates Quiz", () => {
    const result = resolveThreadResponses(sections(validMessages()), projection(), THREAD_KEY);

    expect(result?.currentResponses.map((item) => [item.response.currentMessageId, item.sourceTurnId])).toEqual([
      ["a-current", "raw-u2"],
      ["b-current", "raw-u3"],
    ]);
    expect(result?.currentResponses[0]?.referencedUserMessages).toEqual([
      { historyMessageId: "raw-u1", userMessageId: "u1", content: "u1" },
      { historyMessageId: "raw-u2", userMessageId: "u2", content: "u2" },
    ]);
    expect(result?.currentResponses[1]?.collapsedMessageEntry.msg.content).toBe("Answer response");
    expect(result?.currentResponses[1]?.collapsedMessageEntry).not.toBe(result?.currentResponses[1]?.messageEntry);
    expect(result?.currentResponses[1]?.messageEntry.msg.content).toContain("{[(Quest Quiz: q-2024)]}");
    expect(result?.quizGroups).toEqual([{ hostTurnId: "raw-u3", questIds: ["q-2024"] }]);
  });

  it("presents an answer that names no messages in its turn, even before any request", () => {
    // A leader relays a worker-scheduled report with [thread:q-N:A]: the thread has no
    // request, and the turn starts at the worker's herd event, before the answer. The
    // answer must still resolve and own its turn so a Ready collapse shows it.
    const herd: ChatMessage = {
      id: "herd-1",
      role: "user",
      content: "1 event from 1 session",
      timestamp: 5,
      historyIndex: 5,
      agentSource: { sessionId: "herd-events", sessionLabel: "Herd Events" },
      metadata: { threadKey: THREAD_KEY, questId: THREAD_KEY },
    };
    const unrequested = answer({ id: "briefing", answerIds: [], historyIndex: 7, content: "Today's briefing" });
    unrequested.metadata!.threadAnswer = {
      ...unrequested.metadata!.threadAnswer!,
      authoredThreadKey: THREAD_KEY,
      ownerGroups: [],
    };
    const feedSections = sections([herd, unrequested]);
    const result = resolveThreadResponses(
      feedSections,
      projection({
        cutoverHistoryIndex: 7,
        currentAnswers: [answerState({ id: "briefing", answerIds: [], referencedIds: [], historyIndex: 7 })],
      }),
      THREAD_KEY,
    );

    expect(result?.currentResponses).toHaveLength(1);
    const item = result!.currentResponses[0]!;
    expect(item.response.currentMessageId).toBe("briefing");
    expect(item.referencedUserMessages).toEqual([]);
    const turn = feedSections
      .flatMap((section) => section.turns)
      .find((candidate) => candidate.id === item.sourceTurnId);
    expect(turn).toBeDefined();
    expect(readyThreadResponseAppliesToTurn(turn!, result!)).toBe(true);
  });

  it("carries comments from a comment-only covered message into its preview", () => {
    // Comment-only requests are stored with empty content plus structured annotations
    // (metadata.annotations after history normalization); the preview needs those comments.
    const messages = validMessages();
    const annotations = [{ id: "c1", selectedText: "quoted answer text", comment: "Can this be fixed?" }];
    messages[4] = { ...messages[4]!, content: "", metadata: { ...messages[4]!.metadata, annotations } };

    const result = resolveThreadResponses(sections(messages), projection(), THREAD_KEY);

    expect(result?.currentResponses[1]?.referencedUserMessages).toEqual([
      { historyMessageId: "raw-u3", userMessageId: "u3", content: "", annotations },
    ]);
  });

  it("preserves marker-free response content and identity, including surrounding whitespace", () => {
    // Ready response resolution runs during feed renders. A marker-free answer must not be cloned
    // merely because parsing normalizes whitespace, or unrelated feed updates bypass memoization.
    const messages = validMessages();
    const exactContent = "\nAnswer response without a Quiz\n";
    messages.find((message) => message.id === "b-current")!.content = exactContent;

    const result = resolveThreadResponses(sections(messages), projection(), THREAD_KEY);
    const response = result?.currentResponses[1];

    expect(response?.collapsedMessageEntry).toBe(response?.messageEntry);
    expect(response?.collapsedMessageEntry.msg).toBe(response?.messageEntry.msg);
    expect(response?.collapsedMessageEntry.msg.content).toBe(exactContent);
  });

  it("collects and strips a Quiz carried only in current-answer text blocks", () => {
    const messages = validMessages();
    const current = messages.find((message) => message.id === "b-current")!;
    current.content = "";
    current.contentBlocks = [
      { type: "text", text: "Block-only answer\n\n{[(Quest Quiz: q-2024)]}" },
      { type: "tool_use", id: "preserved-tool", name: "Read", input: { file_path: "README.md" } },
    ];

    const result = resolveThreadResponses(sections(messages), projection(), THREAD_KEY);
    const presented = result?.currentResponses[1];

    expect(presented?.messageEntry.msg.contentBlocks).toEqual([
      { type: "text", text: "Block-only answer\n\n{[(Quest Quiz: q-2024)]}" },
      { type: "tool_use", id: "preserved-tool", name: "Read", input: { file_path: "README.md" } },
    ]);
    expect(presented?.collapsedMessageEntry.msg.content).toBe("Block-only answer");
    // The collapsed card shows the answer's prose; the tool call it went on to make is activity.
    expect(presented?.collapsedMessageEntry.msg.contentBlocks).toEqual([{ type: "text", text: "Block-only answer" }]);
    expect(result?.quizGroups).toEqual([{ hostTurnId: "raw-u3", questIds: ["q-2024"] }]);
  });

  it("keeps a Quiz with the earlier turn that actually contains its directive", () => {
    const messages = validMessages();
    messages.find((message) => message.id === "a-current")!.content += "\n\n{[(Quest Quiz: q-2024)]}";
    messages.find((message) => message.id === "b-current")!.content = "Later answer without a Quiz";

    const result = resolveThreadResponses(sections(messages), projection(), THREAD_KEY);

    expect(result?.quizGroups).toEqual([{ hostTurnId: "raw-u2", questIds: ["q-2024"] }]);
    expect(result?.currentResponses[0]?.collapsedMessageEntry.msg.content).toBe("a-current");
    expect(result?.currentResponses[1]?.collapsedMessageEntry.msg.content).toBe("Later answer without a Quiz");
  });

  it("supports partial supersession with effective coverage distinct from original references", () => {
    const messages = [
      user("u1", 10),
      user("u2", 11),
      answer({ id: "a-current", answerIds: ["u1", "u2"], historyIndex: 14 }),
      answer({ id: "b-current", answerIds: ["u2"], historyIndex: 16 }),
    ];
    const state = projection({
      currentAnswers: [
        answerState({
          id: "a-current",
          answerIds: ["u1", "u2"],
          referencedIds: ["raw-u1", "raw-u2"],
          coveredAnswerIds: ["u1"],
          coveredIds: ["raw-u1"],
          historyIndex: 14,
        }),
        answerState({ id: "b-current", answerIds: ["u2"], referencedIds: ["raw-u2"], historyIndex: 16 }),
      ],
    });

    const result = resolveThreadResponses(sections(messages), state, THREAD_KEY);
    expect(result?.currentResponses.map((item) => [item.response.currentMessageId, item.sourceTurnId])).toEqual([
      ["a-current", "raw-u2"],
      ["b-current", "raw-u2"],
    ]);
    expect(result?.currentResponses[0]?.referencedUserMessages).toEqual([
      { historyMessageId: "raw-u1", userMessageId: "u1", content: "u1" },
      { historyMessageId: "raw-u2", userMessageId: "u2", content: "u2" },
    ]);
    expect(result?.currentResponses[1]?.referencedUserMessages).toEqual([
      { historyMessageId: "raw-u2", userMessageId: "u2", content: "u2" },
    ]);
  });

  it("keeps fully superseded explicit rows paired with their original prompts in source chronology", () => {
    // The later answer owns coverage, but the earlier exact row remains part of
    // the collapsed answer set so a shorter lifecycle recap cannot displace it.
    const messages = [
      user("u1", 10),
      user("u2", 11),
      answer({ id: "answer-earlier", answerIds: ["u1", "u2"], historyIndex: 14, content: "Detailed answer" }),
      answer({ id: "answer-later", answerIds: ["u1", "u2"], historyIndex: 16, content: "Complementary answer" }),
    ];
    const state = projection({
      currentAnswers: [
        answerState({
          id: "answer-earlier",
          answerIds: ["u1", "u2"],
          referencedIds: ["raw-u1", "raw-u2"],
          coveredAnswerIds: [],
          coveredIds: [],
          historyIndex: 14,
        }),
        answerState({
          id: "answer-later",
          answerIds: ["u1", "u2"],
          referencedIds: ["raw-u1", "raw-u2"],
          historyIndex: 16,
        }),
      ],
    });

    const result = resolveThreadResponses(sections(messages), state, THREAD_KEY);

    expect(result?.currentResponses.map((item) => [item.response.currentMessageId, item.sourceTurnId])).toEqual([
      ["answer-earlier", "raw-u2"],
      ["answer-later", "raw-u2"],
    ]);
    expect(result?.currentResponses.map((item) => item.messageEntry.msg.content)).toEqual([
      "Detailed answer",
      "Complementary answer",
    ]);
    expect(result?.currentResponses[0]?.messageEntry.msg.id).toBe("answer-earlier");
    expect(result?.currentResponses[0]?.collapsedMessageEntry).toBe(result?.currentResponses[0]?.messageEntry);
    expect(result?.currentResponses[0]?.referencedUserMessages).toEqual([
      { historyMessageId: "raw-u1", userMessageId: "u1", content: "u1" },
      { historyMessageId: "raw-u2", userMessageId: "u2", content: "u2" },
    ]);
  });

  it("keeps overlapping answers chronological when later coverage points to an earlier prompt", () => {
    // References remain answer proof; neither answer moves back to an earlier
    // request just because that request owns its effective coverage.
    const messages = [
      user("u1", 10),
      user("u2", 11),
      answer({ id: "answer-earlier-group", answerIds: ["u1", "u2"], historyIndex: 14 }),
      answer({ id: "answer-later-u1", answerIds: ["u1"], historyIndex: 16 }),
    ];
    const state = projection({
      currentAnswers: [
        answerState({
          id: "answer-earlier-group",
          answerIds: ["u1", "u2"],
          referencedIds: ["raw-u1", "raw-u2"],
          coveredAnswerIds: ["u2"],
          coveredIds: ["raw-u2"],
          historyIndex: 14,
        }),
        answerState({ id: "answer-later-u1", answerIds: ["u1"], referencedIds: ["raw-u1"], historyIndex: 16 }),
      ],
    });

    expect(
      resolveThreadResponses(sections(messages), state, THREAD_KEY)?.currentResponses.map((item) => [
        item.response.currentMessageId,
        item.sourceTurnId,
      ]),
    ).toEqual([
      ["answer-earlier-group", "raw-u2"],
      ["answer-later-u1", "raw-u2"],
    ]);
  });

  it("fails closed for overlapping effective coverage or mismatched answer proof", () => {
    const overlap = projection({
      currentAnswers: [
        ...projection().currentAnswers,
        answerState({ id: "b-current", answerIds: ["u2"], referencedIds: ["raw-u2"], historyIndex: 16 }),
      ],
    });
    expect(resolveThreadResponses(sections(validMessages()), overlap, THREAD_KEY)).toBeNull();

    const mismatch = projection({
      currentAnswers: [
        { ...projection().currentAnswers[0]!, answerUserMessageIds: ["u9"] },
        projection().currentAnswers[1]!,
      ],
    });
    expect(resolveThreadResponses(sections(validMessages()), mismatch, THREAD_KEY)).toBeNull();

    const emptyLegacy = projection({
      currentAnswers: [
        answerState({
          id: "a-current",
          answerIds: ["u1", "u2"],
          referencedIds: ["raw-u1", "raw-u2"],
          coveredAnswerIds: [],
          coveredIds: [],
          historyIndex: 14,
          source: "legacy",
        }),
        projection().currentAnswers[1]!,
      ],
    });
    expect(resolveThreadResponses(sections(validMessages()), emptyLegacy, THREAD_KEY)).toBeNull();
  });

  it("retains current answer identity while an older request remains pending", () => {
    const messages = [...validMessages(), user("u4", 17)];
    const active = projection({
      ready: false,
      pendingMessageCount: 1,
      pendingMessages: [{ userMessageId: "u4", historyMessageId: "raw-u4", historyIndex: 17, askedAt: 17 }],
    });

    const result = resolveThreadResponses(sections(messages), active, THREAD_KEY);
    expect(result?.ready).toBe(false);
    expect(result?.currentResponses.map((item) => item.response.currentMessageId)).toEqual(["a-current", "b-current"]);
  });

  // The message is broadcast at once; the window with the state that counts it comes 50 to 700 ms later.
  it("keeps the answers while a request that just landed is not in the server's state yet", () => {
    const landed = [...validMessages(), user("u4", 17)];
    const before = resolveThreadResponses(sections(landed), projection(), THREAD_KEY);
    const after = resolveThreadResponses(
      sections(landed),
      projection({
        ready: false,
        pendingMessageCount: 1,
        pendingMessages: [{ historyMessageId: "raw-u4", userMessageId: "u4", historyIndex: 17, askedAt: 17 }],
      }),
      THREAD_KEY,
    );

    expect(before?.currentResponses.map((item) => item.response.currentMessageId)).toEqual(["a-current", "b-current"]);
    expect(before?.ready).toBe(false);
    // Nothing is laid out again when the server's state arrives.
    expect(before).toEqual(after);

    // One the state should have known about still means the state does not fit.
    const missed = validMessages();
    missed.splice(4, 0, user("u0", 14.5));
    missed.forEach((message, index) => {
      message.historyIndex = 10 + index;
    });
    expect(resolveThreadResponses(sections(missed), projection(), THREAD_KEY)).toBeNull();
  });

  it("accepts validated legacy rows but rejects commentary carrying legacy metadata", () => {
    const messages = validMessages();
    const legacy = messages.find((message) => message.id === "a-current")!;
    legacy.metadata = {
      ...legacy.metadata,
      leaderThreadRole: undefined,
      leaderUserMessage: true,
      threadAnswer: undefined,
      threadResponse: {
        logicalResponseId: "legacy",
        revisionId: "legacy-r1",
        revisionNumber: 1,
        batchId: "legacy-batch",
        batchObservedHistoryLength: 14,
        coveredUserMessageIds: ["raw-u1", "raw-u2"],
        contentHash: "legacy-hash",
      },
    };
    const legacyState = projection({
      currentAnswers: [
        answerState({
          id: "a-current",
          answerIds: ["u1", "u2"],
          referencedIds: ["raw-u1", "raw-u2"],
          historyIndex: 14,
          source: "legacy",
        }),
        projection().currentAnswers[1]!,
      ],
    });
    expect(resolveThreadResponses(sections(messages), legacyState, THREAD_KEY)).not.toBeNull();

    legacy.metadata = { ...legacy.metadata, leaderUserMessage: false, leaderThreadRole: "commentary" };
    expect(resolveThreadResponses(sections(messages), legacyState, THREAD_KEY)).toBeNull();
  });

  it("projects one Main answer into an associated quest without changing its stable identity", () => {
    const attachedMainUser: ChatMessage = {
      id: "raw-u25",
      role: "user",
      content: "Main request associated with q-2024",
      timestamp: 10,
      historyIndex: 10,
      metadata: {
        leaderResponseCoverageVersion: 1,
        leaderUserMessageId: "u25",
        threadKey: "main",
        threadRefs: [{ threadKey: THREAD_KEY, questId: THREAD_KEY, source: "backfill" }],
      },
    };
    const mainAnswer: ChatMessage = {
      id: "answer-main-u25",
      role: "assistant",
      content: "Main answer reused by the associated quest",
      timestamp: 11,
      historyIndex: 11,
      metadata: {
        leaderThreadRole: "answer",
        threadKey: "main",
        threadAnswer: { version: 2, answerUserMessageIds: ["u25"], observedHistoryLength: 11 },
      },
    };
    const state = projection({
      cutoverHistoryIndex: 10,
      currentAnswers: [
        {
          ...answerState({
            id: mainAnswer.id,
            answerIds: ["u25"],
            referencedIds: [attachedMainUser.id],
            coveredIds: [],
            coveredAnswerIds: [],
            historyIndex: 11,
          }),
          threadKey: "main",
          questId: undefined,
        },
      ],
    });

    const result = resolveThreadResponses(sections([attachedMainUser, mainAnswer]), state, THREAD_KEY);

    expect(result?.currentResponses).toHaveLength(1);
    expect(result?.currentResponses[0]).toMatchObject({
      sourceTurnId: attachedMainUser.id,
      response: { threadKey: "main", currentMessageId: mainAnswer.id },
    });
    expect(result?.currentResponses[0]?.messageEntry.msg.id).toBe(mainAnswer.id);
    expect(result?.currentResponses[0]?.collapsedMessageEntry.msg.id).toBe(mainAnswer.id);
    expect(result?.currentResponseMessageIds).toEqual(new Set([mainAnswer.id]));

    const conflictingRouteAnswer: ChatMessage = {
      ...mainAnswer,
      metadata: { ...mainAnswer.metadata, questId: THREAD_KEY },
    };
    expect(resolveThreadResponses(sections([attachedMainUser, conflictingRouteAnswer]), state, THREAD_KEY)).toBeNull();
    expect(
      resolveThreadResponses(
        sections([attachedMainUser, { ...mainAnswer, historyIndex: undefined }]),
        state,
        THREAD_KEY,
      ),
    ).toBeNull();
  });

  it("presents a joined thread's answer in the quest it was joined onto, beside the quest's own answers", () => {
    // The Scribe joins a thread (`topic:<handle>`) onto a quest: its request and answer gain a
    // backfill reference to the quest and keep their topic route. One such answer used to fail the
    // whole quest's presentation closed, so the collapsed cards fell back to rows that left out
    // other answers, and an unread answer left out never showed to be read.
    const topic = "topic:0a1b2c3d";
    const joined = [
      { threadKey: topic, source: "explicit" as const },
      { threadKey: THREAD_KEY, questId: THREAD_KEY, source: "backfill" as const },
    ];
    const joinedUser: ChatMessage = {
      id: "raw-u40",
      role: "user",
      content: "Asked in a thread later joined onto q-2024",
      timestamp: 20,
      historyIndex: 20,
      metadata: { leaderResponseCoverageVersion: 1, leaderUserMessageId: "u40", threadKey: topic, threadRefs: joined },
    };
    const topicAnswer: ChatMessage = {
      id: "answer-topic-u40",
      role: "assistant",
      content: "The joined thread's answer",
      timestamp: 21,
      historyIndex: 21,
      metadata: {
        leaderThreadRole: "answer",
        threadKey: topic,
        threadRefs: joined,
        threadAnswer: {
          version: 2,
          answerUserMessageIds: ["u40"],
          observedHistoryLength: 21,
          authoredThreadKey: topic,
          ownerGroups: [{ threadKey: topic, userMessageIds: ["u40"] }],
        },
      },
    };
    const state = projection({
      currentAnswers: [
        ...projection().currentAnswers,
        {
          ...answerState({
            id: topicAnswer.id,
            answerIds: ["u40"],
            referencedIds: [joinedUser.id],
            coveredIds: [],
            coveredAnswerIds: [],
            historyIndex: 21,
          }),
          threadKey: topic,
          questId: undefined,
        },
      ],
    });

    const result = resolveThreadResponses(sections([...validMessages(), joinedUser, topicAnswer]), state, THREAD_KEY);

    expect(result?.currentResponses.map((item) => item.response.currentMessageId)).toEqual([
      "a-current",
      "b-current",
      topicAnswer.id,
    ]);
    expect(result?.currentResponses[2]).toMatchObject({ sourceTurnId: joinedUser.id, response: { threadKey: topic } });
  });

  it("keeps canonical quest-owned answers chronological in another associated quest", () => {
    const ownerThreadKey = "q-2042";
    const selectedThreadKey = "q-2044";
    const prompts: ChatMessage[] = [
      {
        id: "raw-u37",
        role: "user",
        content: "Implement the approved behavior",
        timestamp: 10,
        historyIndex: 10,
        metadata: {
          leaderResponseCoverageVersion: 1,
          leaderUserMessageId: "u37",
          threadKey: ownerThreadKey,
          questId: ownerThreadKey,
          threadRefs: [
            { threadKey: ownerThreadKey, questId: ownerThreadKey, source: "explicit" },
            { threadKey: selectedThreadKey, questId: selectedThreadKey, source: "backfill" },
          ],
        },
      },
      {
        id: "raw-u38",
        role: "user",
        content: "Proceed with Work",
        timestamp: 11,
        historyIndex: 11,
        metadata: {
          leaderResponseCoverageVersion: 1,
          leaderUserMessageId: "u38",
          threadKey: ownerThreadKey,
          questId: ownerThreadKey,
          threadRefs: [
            { threadKey: ownerThreadKey, questId: ownerThreadKey, source: "explicit" },
            { threadKey: selectedThreadKey, questId: selectedThreadKey, source: "backfill" },
          ],
        },
      },
    ];
    const sourceRoute = {
      threadKey: ownerThreadKey,
      questId: ownerThreadKey,
      threadRefs: [{ threadKey: ownerThreadKey, questId: ownerThreadKey, source: "explicit" as const }],
    };
    const earlierAnswer: ChatMessage = {
      id: "earlier-design-answer",
      role: "assistant",
      content: "The approved design keeps every valid answer visible.",
      timestamp: 14,
      historyIndex: 14,
      metadata: {
        ...sourceRoute,
        leaderThreadRole: "answer",
        threadAnswer: { version: 2, answerUserMessageIds: ["u37", "u38"], observedHistoryLength: 12 },
      },
    };
    const canonicalAnswer: ChatMessage = {
      id: "approved-behavior-implemented",
      role: "assistant",
      content: "The approved behavior is now implemented.",
      timestamp: 16,
      historyIndex: 16,
      metadata: {
        ...sourceRoute,
        threadRefs: [
          ...sourceRoute.threadRefs,
          { threadKey: selectedThreadKey, questId: selectedThreadKey, source: "backfill" },
        ],
        leaderThreadRole: "answer",
        threadAnswer: { version: 2, answerUserMessageIds: ["u37", "u38"], observedHistoryLength: 12 },
      },
    };
    const state: LeaderThreadResponseProjection = {
      version: 2,
      threadKey: selectedThreadKey,
      cutoverHistoryIndex: 10,
      pendingMessageCount: 0,
      pendingMessages: [],
      ready: true,
      currentAnswers: [
        {
          version: 2,
          threadKey: ownerThreadKey,
          questId: ownerThreadKey,
          answerUserMessageIds: ["u37", "u38"],
          referencedUserMessageIds: ["raw-u37", "raw-u38"],
          coveredAnswerUserMessageIds: [],
          coveredUserMessageIds: [],
          currentMessageId: earlierAnswer.id,
          currentHistoryIndex: 14,
          createdAt: 14,
          updatedAt: 14,
          source: "explicit",
        },
        {
          version: 2,
          threadKey: ownerThreadKey,
          questId: ownerThreadKey,
          answerUserMessageIds: ["u37", "u38"],
          referencedUserMessageIds: ["raw-u37", "raw-u38"],
          coveredAnswerUserMessageIds: [],
          coveredUserMessageIds: [],
          currentMessageId: canonicalAnswer.id,
          currentHistoryIndex: 16,
          createdAt: 16,
          updatedAt: 16,
          source: "explicit",
        },
      ],
    };

    const result = resolveThreadResponses(
      sections([...prompts, earlierAnswer, canonicalAnswer]),
      state,
      selectedThreadKey,
    );

    expect(result?.currentResponses.map((item) => item.response.currentMessageId)).toEqual([
      earlierAnswer.id,
      canonicalAnswer.id,
    ]);
    expect(result?.currentResponses.map((item) => item.messageEntry.msg.content)).toEqual([
      "The approved design keeps every valid answer visible.",
      "The approved behavior is now implemented.",
    ]);
    expect(result?.currentResponses.every((item) => item.response.threadKey === ownerThreadKey)).toBe(true);
    expect(result?.currentResponses.every((item) => item.sourceTurnId === "raw-u38")).toBe(true);
  });

  it("requires complete original-prompt proof before projecting grouped Main prose", () => {
    const attachedMainUser: ChatMessage = {
      id: "raw-u25",
      role: "user",
      content: "Attached Main request",
      timestamp: 10,
      historyIndex: 10,
      metadata: {
        leaderResponseCoverageVersion: 1,
        leaderUserMessageId: "u25",
        threadKey: "main",
        threadRefs: [{ threadKey: THREAD_KEY, questId: THREAD_KEY, source: "backfill" }],
      },
    };
    const groupedMainAnswer: ChatMessage = {
      id: "answer-main-group",
      role: "assistant",
      content: "One Main answer covers both requests",
      timestamp: 12,
      historyIndex: 12,
      metadata: {
        leaderThreadRole: "answer",
        threadKey: "main",
        threadAnswer: { version: 2, answerUserMessageIds: ["u25", "u26"], observedHistoryLength: 12 },
      },
    };
    const state = projection({
      cutoverHistoryIndex: 10,
      currentAnswers: [
        {
          ...answerState({
            id: groupedMainAnswer.id,
            answerIds: ["u25", "u26"],
            referencedIds: [attachedMainUser.id, "raw-u26"],
            coveredAnswerIds: [],
            coveredIds: [],
            historyIndex: 12,
          }),
          threadKey: "main",
          questId: undefined,
        },
      ],
    });

    expect(resolveThreadResponses(sections([attachedMainUser, groupedMainAnswer]), state, THREAD_KEY)).toBeNull();

    const secondAssociatedMainUser: ChatMessage = {
      id: "raw-u26",
      role: "user",
      content: "Second associated Main request",
      timestamp: 11,
      historyIndex: 11,
      metadata: {
        leaderResponseCoverageVersion: 1,
        leaderUserMessageId: "u26",
        threadKey: "main",
        threadRefs: [{ threadKey: THREAD_KEY, questId: THREAD_KEY, source: "backfill" }],
      },
    };
    const result = resolveThreadResponses(
      sections([attachedMainUser, secondAssociatedMainUser, groupedMainAnswer]),
      state,
      THREAD_KEY,
    );

    expect(result?.currentResponses[0]?.response).toMatchObject({
      answerUserMessageIds: ["u25", "u26"],
      referencedUserMessageIds: ["raw-u25", "raw-u26"],
      coveredAnswerUserMessageIds: [],
      coveredUserMessageIds: [],
    });
  });

  it("names the home thread of an answered message the viewed tab does not show", () => {
    // An answer can quote a request that this tab only holds as proof. Its "open"
    // link must jump to the thread the request was sent in, not search this tab.
    const shownHere: ChatMessage = {
      id: "raw-u25",
      role: "user",
      content: "Attached Main request",
      timestamp: 10,
      historyIndex: 10,
      metadata: {
        leaderResponseCoverageVersion: 1,
        leaderUserMessageId: "u25",
        threadKey: "main",
        threadRefs: [{ threadKey: THREAD_KEY, questId: THREAD_KEY, source: "backfill" }],
      },
    };
    const proofOnly: ChatMessage = {
      id: "raw-u26",
      role: "user",
      content: "Main-only request",
      timestamp: 11,
      historyIndex: 11,
      metadata: { leaderResponseCoverageVersion: 1, leaderUserMessageId: "u26", threadKey: "main" },
    };
    const mainAnswer: ChatMessage = {
      id: "answer-main-group",
      role: "assistant",
      content: "One Main answer covers both requests",
      timestamp: 12,
      historyIndex: 12,
      metadata: {
        leaderThreadRole: "answer",
        threadKey: "main",
        threadAnswer: { version: 2, answerUserMessageIds: ["u25", "u26"], observedHistoryLength: 12 },
      },
    };
    const state = projection({
      cutoverHistoryIndex: 10,
      currentAnswers: [
        {
          ...answerState({
            id: mainAnswer.id,
            answerIds: ["u25", "u26"],
            referencedIds: [shownHere.id, proofOnly.id],
            coveredAnswerIds: [],
            coveredIds: [],
            historyIndex: 12,
          }),
          threadKey: "main",
          questId: undefined,
        },
      ],
    });

    const result = resolveThreadResponses(sections([shownHere, mainAnswer]), state, THREAD_KEY, true, [proofOnly]);

    expect(result?.currentResponses[0]?.referencedUserMessages).toEqual([
      { historyMessageId: "raw-u25", userMessageId: "u25", content: "Attached Main request" },
      { historyMessageId: "raw-u26", userMessageId: "u26", content: "Main-only request", homeThreadKey: "main" },
    ]);
  });

  it("fails closed when a projected Main answer loses its selected-thread association", () => {
    const detachedMainUser: ChatMessage = {
      id: "raw-u25",
      role: "user",
      content: "Detached Main request",
      timestamp: 10,
      historyIndex: 10,
      metadata: {
        leaderResponseCoverageVersion: 1,
        leaderUserMessageId: "u25",
        threadKey: "main",
      },
    };
    const mainAnswer: ChatMessage = {
      id: "answer-main-u25",
      role: "assistant",
      content: "Detached Main answer",
      timestamp: 11,
      historyIndex: 11,
      metadata: {
        leaderThreadRole: "answer",
        threadKey: "main",
        threadAnswer: { version: 2, answerUserMessageIds: ["u25"], observedHistoryLength: 11 },
      },
    };
    const currentAnswer = {
      ...answerState({
        id: mainAnswer.id,
        answerIds: ["u25"],
        referencedIds: [detachedMainUser.id],
        historyIndex: 11,
      }),
      threadKey: "main",
      questId: undefined,
    };

    expect(
      resolveThreadResponses(
        sections([detachedMainUser, mainAnswer]),
        projection({ cutoverHistoryIndex: 10, currentAnswers: [currentAnswer] }),
        THREAD_KEY,
      ),
    ).toBeNull();
    expect(
      resolveThreadResponses(
        sections([
          {
            ...detachedMainUser,
            metadata: {
              ...detachedMainUser.metadata,
              threadRefs: [{ threadKey: THREAD_KEY, questId: THREAD_KEY, source: "backfill" }],
            },
          },
          mainAnswer,
        ]),
        { ...projection({ cutoverHistoryIndex: 10, currentAnswers: [currentAnswer] }), threadKey: "q-9999" },
        "q-9999",
      ),
    ).toBeNull();
    expect(
      resolveThreadResponses(
        sections([
          {
            ...detachedMainUser,
            metadata: {
              ...detachedMainUser.metadata,
              threadRefs: [{ threadKey: THREAD_KEY, questId: THREAD_KEY, source: "backfill" }],
            },
          },
          {
            ...mainAnswer,
            metadata: {
              ...mainAnswer.metadata,
              leaderThreadRole: "response",
              threadAnswer: undefined,
              threadResponse: {
                logicalResponseId: "legacy",
                revisionId: "legacy-r1",
                revisionNumber: 1,
                batchId: "legacy-batch",
                batchObservedHistoryLength: 11,
                coveredUserMessageIds: [detachedMainUser.id],
                contentHash: "legacy-hash",
              },
            },
          },
        ]),
        projection({
          cutoverHistoryIndex: 10,
          currentAnswers: [{ ...currentAnswer, source: "legacy" }],
        }),
        THREAD_KEY,
      ),
    ).toBeNull();
  });

  it("keeps backfill visibility separate and preserves normal fallbacks", () => {
    const backfilledMain: ChatMessage = {
      id: "main-backfill",
      role: "user",
      content: "Main-owned context",
      timestamp: 17,
      historyIndex: 17,
      metadata: {
        leaderResponseCoverageVersion: 1,
        threadKey: "main",
        threadRefs: [{ threadKey: THREAD_KEY, questId: THREAD_KEY, source: "backfill" }],
      },
    };

    expect(
      resolveThreadResponses(sections([...validMessages(), backfilledMain]), projection(), THREAD_KEY),
    ).not.toBeNull();
    expect(
      resolveThreadResponses(sections(validMessages()), projection({ cutoverHistoryIndex: 12 }), THREAD_KEY),
    ).toBeNull();
    expect(resolveThreadResponses(sections(validMessages()), undefined, THREAD_KEY)).toBeNull();
    expect(resolveThreadResponses(sections(validMessages()), projection(), "all")).toBeNull();
  });
});
