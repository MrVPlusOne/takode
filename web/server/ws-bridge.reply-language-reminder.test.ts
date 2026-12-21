import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockExecSync = vi.hoisted(() => vi.fn());
const mockExec = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execSync: mockExecSync, exec: mockExec }));

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WsBridge, type SocketData } from "./ws-bridge.js";
import { createClaudeSdkTestBackend, type ClaudeSdkTestBackend } from "./claude-sdk-test-helpers.js";
import { SessionStore } from "./session-store.js";
import { subscribeCurrentBrowser } from "./ws-bridge-current-browser-test-helpers.js";
import { REPLY_LANGUAGE_REMINDER_SOURCE } from "../shared/reply-language-reminder.js";

/**
 * A leader whose user writes Chinese drifted into English after a context compaction and kept
 * copying its own English replies for hours. These tests replay that through the real Claude
 * adapter: the English turn leaves a reminder that rides along with the leader's next input,
 * without a turn of its own, and shows in the thread the English text went to.
 */
describe("reply language reminder through the bridge", () => {
  let tempDir: string;
  let bridge: WsBridge;
  let cli: ClaudeSdkTestBackend;
  let browser: any;

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "reply-language-"));
    bridge = new WsBridge();
    bridge.store = new SessionStore(tempDir);
    bridge.launcher = {
      touchActivity: vi.fn(),
      touchUserMessage: vi.fn(),
      getSession: vi.fn(() => ({ isOrchestrator: true })),
    } as any;
    cli = createClaudeSdkTestBackend("leader").attach(bridge);
    browser = { data: { kind: "browser", sessionId: "leader" } as SocketData, send: vi.fn(), close: vi.fn() };
    bridge.handleBrowserOpen(browser, "leader");
    await subscribeCurrentBrowser(bridge, browser);
    bridge.handleBrowserMessage(
      browser,
      JSON.stringify({ type: "user_message", content: "刚才的 audit 有把前面几章类似的问题也修好吗？一共修了哪些？" }),
    );
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  // Other Takode reminders may reach Claude as prompts of their own; the herd event's prompt is the one checked.
  const herdPrompt = () => cli.promptTexts().find((text) => text.includes("1 event from 1 session"));
  const shownReminder = () =>
    bridge
      .getSession("leader")!
      .messageHistory.find(
        (entry) =>
          entry.type === "user_message" && entry.agentSource?.sessionId === REPLY_LANGUAGE_REMINDER_SOURCE.sessionId,
      );
  const promptUuid = (index: number) => (cli.userTurns.mock.calls[index]![0] as { uuid: string }).uuid;

  function turn(id: string, text: string, consumedPromptIndexes: number[]) {
    cli.message(
      JSON.stringify({
        type: "assistant",
        message: {
          id,
          type: "message",
          role: "assistant",
          model: "claude-opus",
          content: [{ type: "text", text }],
          stop_reason: "end_turn",
          usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        },
        parent_tool_use_id: null,
        session_id: "cli",
      }),
    );
    cli.message(
      JSON.stringify({
        type: "result",
        subtype: "success",
        result: "",
        is_error: false,
        stop_reason: "end_turn",
        total_cost_usd: 0,
        num_turns: 1,
        session_id: "cli",
        user_message_uuids: consumedPromptIndexes.map(promptUuid),
      }),
    );
  }

  it("sends the reminder with the next input after an English turn, and shows it in that thread", () => {
    turn(
      "a-1",
      "[thread:main:A:u1] The audit fixed the same kind of problem in four other episodes: two in episode 3, one in episode 7 and one in episode 9. Each now explains the missing step.\n\n{[(Thread Ready: main | 已答复)]}",
      [0],
    );
    // No turn of its own: no prompt reaches Claude with the reminder until the next input.
    expect(cli.promptTexts().some((text) => text.includes("[Reply language reminder]"))).toBe(false);

    bridge.injectUserMessage("leader", "1 event from 1 session", { sessionId: "herd-events", sessionLabel: "Herd" });

    expect(herdPrompt()).toMatch(
      /1 event from 1 session\n\n\[Reply language reminder\] The user writes to you in Chinese/,
    );
    expect(shownReminder()).toMatchObject({ threadKey: "main" });
    expect(bridge.getSession("leader")!.pendingReplyLanguageReminder).toBeNull();
  });

  it("sends nothing when the leader answers in the user's language", () => {
    turn(
      "a-1",
      "[thread:main:A:u1] 修好了。审读在另外四集里也找到了同样的问题：第 3 集两处，第 7 集和第 9 集各一处，现在都补上了缺的那一步。\n\n{[(Thread Ready: main | 已答复)]}",
      [0],
    );

    bridge.injectUserMessage("leader", "1 event from 1 session", { sessionId: "herd-events", sessionLabel: "Herd" });

    expect(herdPrompt()).toMatch(/1 event from 1 session$/);
  });

  it("shows the reminder in the thread that drifted, not in the quest thread of the input it rides on", () => {
    // The reported case: the leader wrote English in a thread that is not a quest's, then the user
    // answered in a quest's thread and the reminder showed there, next to the leader's Chinese reply.
    turn(
      "a-1",
      "[thread:main:A:u1] The audit fixed the same kind of problem in four other episodes: two in episode 3, one in episode 7 and one in episode 9.\n\n{[(Thread Ready: main | answered)]}",
      [0],
    );

    bridge.handleBrowserMessage(
      browser,
      JSON.stringify({
        type: "user_message",
        content: "走 coding 12B T15 吧，明天 cut 之前合进去。",
        threadKey: "q-7",
        questId: "q-7",
      }),
    );

    expect(shownReminder()).toMatchObject({ threadKey: "main" });
    expect(shownReminder()).not.toHaveProperty("questId");
  });

  it("still checks a turn after which Takode reminds the leader to answer, starting a turn of its own", () => {
    // Commentary that leaves the user's message unanswered makes Takode inject an outcome reminder
    // as the turn ends; the language check must judge the turn that ended, not the one that starts.
    turn(
      "a-1",
      "[thread:main:C] I've asked the worker to look into the audit and sent it the evidence. It will report what it finds, and I'll pass the result on.",
      [0],
    );

    expect(bridge.getSession("leader")!.pendingReplyLanguageReminder?.content).toContain(
      "The user writes to you in Chinese, but your visible text last turn was in English",
    );
  });
});
