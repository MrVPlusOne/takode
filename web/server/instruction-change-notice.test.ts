// Tests for telling a resumed Antigravity or Codex conversation how Takode's instructions
// changed: Antigravity keeps the instructions its conversation began with, so the
// launcher records newer ones as pending and the next input carries the change.
import { describe, expect, it, vi } from "vitest";
import { INSTRUCTION_CHANGE_NOTICE_SOURCE_ID } from "../shared/injected-event-message.js";
import {
  checkInstructionChange,
  codexInstructionChange,
  formatInstructionChangeNotice,
  recordAntigravityInstructions,
} from "./instruction-change-notice.js";

const BASE = ["# Takode", "", "## Timers", "Use takode timer.", "", "## Waiting", "Do not sleep."].join("\n");
const CHANGED = BASE.replace("Use takode timer.", "Use takode timer; never schedule.");

describe("recordAntigravityInstructions", () => {
  it("gives a new conversation the instructions, and lets a resumed one keep its own", () => {
    const info: Record<string, any> = {};
    recordAntigravityInstructions(info, BASE);
    expect(info).toEqual({ injectedSystemPrompt: BASE });
    // Resumed: Session Info keeps showing what the conversation holds.
    info.cliSessionId = "conv-1";
    recordAntigravityInstructions(info, CHANGED);
    expect(info.injectedSystemPrompt).toBe(BASE);
  });
});

describe("codexInstructionChange", () => {
  it("gives a resumed conversation the change, again with the next resume until it went in", () => {
    // `injectedSystemPrompt` is the last process's; the launcher records the new one after this call.
    const info: Record<string, any> = { cliSessionId: "thr-1", injectedSystemPrompt: BASE };
    const persist = vi.fn();
    expect(codexInstructionChange(info, CHANGED, persist)!.note).toContain("+Use takode timer; never schedule.");
    info.injectedSystemPrompt = CHANGED;
    // That start failed: the next one still compares with what the conversation follows.
    const again = codexInstructionChange(info, CHANGED, persist);
    expect(again!.note).toContain("-Use takode timer.");
    again!.added();
    expect(persist).toHaveBeenCalledOnce();
    expect(codexInstructionChange(info, CHANGED, persist)).toBeUndefined();
  });

  it("needs none for a new conversation, or when the instructions went back to what it follows", () => {
    expect(codexInstructionChange({ injectedSystemPrompt: BASE }, CHANGED, vi.fn())).toBeUndefined();
    const info = { cliSessionId: "thr-1", injectedSystemPrompt: CHANGED, codexConversationInstructions: BASE };
    expect(codexInstructionChange(info, BASE, vi.fn())).toBeUndefined();
    expect(info.codexConversationInstructions).toBeUndefined();
  });
});

describe("checkInstructionChange", () => {
  const input = (content: string) => ({ type: "user_message", content }) as never;

  it("adds the change to the next input and counts it as received once accepted", () => {
    const info = { cliSessionId: "conv-1", injectedSystemPrompt: BASE };
    const check = checkInstructionChange({ id: "s-1" }, input("next task"), info, CHANGED);

    expect(check!.message.deliveryContent).toMatch(/^next task\n\n\[Instructions changed\]/);
    expect(check!.message.deliveryContent).toContain("+Use takode timer; never schedule.");
    // The feed shows the note as Takode's chip.
    expect(check!.message.historyFollowUps?.[0]?.agentSource?.sessionId).toBe(INSTRUCTION_CHANGE_NOTICE_SOURCE_ID);
    expect(info.injectedSystemPrompt).toBe(BASE);

    check!.accept();
    expect(info.injectedSystemPrompt).toBe(CHANGED);
    expect(checkInstructionChange({ id: "s-1" }, input("later"), info, CHANGED)).toBeNull();
  });

  it("sends nothing to a conversation that has not begun, which gets the current instructions", () => {
    expect(checkInstructionChange({ id: "s-1" }, input("hi"), { injectedSystemPrompt: BASE }, CHANGED)).toBeNull();
  });

  it("sends the new instructions whole when the change is too large to show as one", () => {
    const after = Array.from({ length: 400 }, (_, i) => `Rule ${i}: something entirely new.`).join("\n");
    const notice = formatInstructionChangeNotice(BASE, after);
    expect(notice).toContain("These replace the Takode instructions you began with");
    expect(notice).toContain("Rule 399: something entirely new.");
  });
});
