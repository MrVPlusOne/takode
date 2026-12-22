import { describe, expect, it } from "vitest";
import { REPLY_LANGUAGE_REMINDER_SOURCE } from "../shared/reply-language-reminder.js";
import type { BrowserUserMessage } from "./bridge/adapter-browser-routing-message-types.js";
import {
  attachReplyLanguageReminder,
  checkReplyLanguage,
  measureLanguages,
  type ReplyLanguageSession,
} from "./reply-language-reminder.js";
import type { BrowserIncomingMessage } from "./session-types.js";

// History entries shaped like the ones the bridge stores: human messages carry no agentSource,
// herd events and Takode notices do, and assistant text has its thread marker already parsed off.
function human(content: string, extra: Record<string, unknown> = {}): BrowserIncomingMessage {
  return {
    type: "user_message",
    content,
    timestamp: 1,
    id: `user-${content.length}`,
    ...extra,
  } as BrowserIncomingMessage;
}

function herdEvent(): BrowserIncomingMessage {
  return {
    type: "user_message",
    content: "#12 | turn_end | ✓ turn complete",
    timestamp: 1,
    agentSource: { sessionId: "herd-events", sessionLabel: "Herd Events" },
  } as BrowserIncomingMessage;
}

/** A reminder as shown: in the thread whose text drifted. */
function reminderEntry(threadKey = "q-7"): BrowserIncomingMessage {
  return {
    type: "user_message",
    content: "[Reply language reminder] ...",
    timestamp: 1,
    agentSource: REPLY_LANGUAGE_REMINDER_SOURCE,
    threadKey,
    questId: threadKey,
  } as BrowserIncomingMessage;
}

function assistant(text: string, threadKey = "q-7"): BrowserIncomingMessage {
  return {
    type: "assistant",
    parent_tool_use_id: null,
    timestamp: 1,
    threadKey,
    questId: threadKey,
    message: { id: "m", type: "message", role: "assistant", model: "m", content: [{ type: "text", text }] },
  } as BrowserIncomingMessage;
}

const ENGLISH =
  "I've asked the worker to look into this and sent it the evidence. It will report what it finds in the quest thread, and I'll pass the result on to you.";
const CHINESE = "已经请负责的助手去查这个问题，并把证据都发给它了。它查清楚之后会在任务里汇报，我再转告你结果。";

/** A session whose latest turn started at the last entry before `turn` and wrote `turn`. */
function sessionWith(before: BrowserIncomingMessage[], turn: BrowserIncomingMessage[]): ReplyLanguageSession {
  return {
    id: "s1",
    messageHistory: [...before, ...turn],
    userMessageIdsThisTurn: [before.length - 1],
  };
}

describe("measureLanguages", () => {
  it("names the language by script, with English words inside Chinese counting less than the Chinese", () => {
    expect(measureLanguages(CHINESE).dominant).toBe("Chinese");
    expect(measureLanguages(ENGLISH).dominant).toBe("English");
    expect(measureLanguages("今日はいい天気ですね。散歩に行きましょう。").dominant).toBe("Japanese");
    expect(measureLanguages("오늘 날씨가 정말 좋네요").dominant).toBe("Korean");
  });
});

describe("checkReplyLanguage", () => {
  it("keeps a reminder when a leader's turn is in English with a user who writes Chinese", () => {
    // The case that started this: after compaction a leader answered a herd event in English.
    const session = sessionWith([human("刚才的 audit 有修复前面几章的问题吗？"), herdEvent()], [assistant(ENGLISH)]);

    checkReplyLanguage(session, { checkTurn: true });

    expect(session.pendingReplyLanguageReminder).toEqual({
      content: expect.stringContaining(
        "The user writes to you in Chinese, but your visible text last turn was in English:",
      ),
      threadKey: "q-7",
      questId: "q-7",
    });
    expect(session.pendingReplyLanguageReminder!.content).toContain("> I've asked the worker to look into this");
  });

  it("leaves a turn in the user's language alone and clears a reminder it made stale", () => {
    const session = sessionWith([human("刚才的 audit 有修复前面几章的问题吗？"), herdEvent()], [assistant(CHINESE)]);
    session.pendingReplyLanguageReminder = { content: "old", threadKey: "q-7", questId: "q-7" };

    checkReplyLanguage(session, { checkTurn: true });

    expect(session.pendingReplyLanguageReminder).toBeNull();
  });

  it("does nothing for turns not written for the user", () => {
    const session = sessionWith([human("刚才的 audit 有修复前面几章的问题吗？"), herdEvent()], [assistant(ENGLISH)]);
    checkReplyLanguage(session, { checkTurn: false });
    expect(session.pendingReplyLanguageReminder).toBeUndefined();
  });

  it("reads Chinese with many English words as Chinese, and a short English aside doesn't switch it", () => {
    // Real messages from a Chinese-speaking user: code-mixed, then a short English correction.
    const session = sessionWith(
      [
        human("你叫 takode leader 去加上 6.3 的 proper support。可能需要升级 copilot/codex 的 cli"),
        human("deep brainstorm, I meant"),
      ],
      [assistant(ENGLISH)],
    );
    checkReplyLanguage(session, { checkTurn: true });
    expect(session.pendingReplyLanguageReminder?.content).toContain("writes to you in Chinese");
  });

  it("judges a needs-input reply by the answer, and a picked English option doesn't switch the language", () => {
    const answer = human("Narrate the rest of the season with your key?\n\nAnswer: First half only", {
      replyContext: { messageId: "needs-input-context-n-41", notificationId: "n-41", previewText: "Narrate?" },
    });
    const session = sessionWith(
      [human("先做前半段，先不用全部做完。这样我可以先试试效果"), answer],
      [assistant(ENGLISH)],
    );
    checkReplyLanguage(session, { checkTurn: true });
    expect(session.pendingReplyLanguageReminder?.content).toContain("writes to you in Chinese");
  });

  it("doesn't count an answer the user picked from the session's suggestions as their words", () => {
    // The suggested answers are the session's words: picking "Unlocked" says nothing about the
    // user's language, so it can't make a Chinese-writing user's thread English.
    const answer = human("Unlock the Mac, or sign in yourself?\n\nAnswer: Unlocked", {
      threadKey: "q-7",
      questId: "q-7",
      replyContext: { messageId: "needs-input-context-n-41", notificationId: "n-41", previewText: "Unlock?" },
    });
    const session = sessionWith([human("续期的事你先处理，有问题再找我"), answer], [assistant(ENGLISH)]);
    session.notifications = [
      { id: "n-41", questions: [{ prompt: "Unlock the Mac?", suggestedAnswers: ["Unlocked", "I'll sign in myself"] }] },
    ];
    checkReplyLanguage(session, { checkTurn: true });
    expect(session.pendingReplyLanguageReminder?.content).toContain("writes to you in Chinese");
  });

  it("ignores quoted text in the user's message and drafts, code and links in the reply", () => {
    // The user quotes an English passage and comments in Chinese; the leader answers in Chinese
    // around an English draft the user asked for.
    const user = human("> The course takes about ten hours.\n这句话改得更俏皮一点，给我几个英文版本");
    const reply = `给你三个版本，都比原来的更轻松：\n\n\`\`\`draft\ntitle: Tweet\n---\n${ENGLISH}\n\`\`\`\n\n链接在 [这里](https://example.com/a-long-english-path)。`;
    const session = sessionWith([user], [assistant(reply)]);
    checkReplyLanguage(session, { checkTurn: true });
    expect(session.pendingReplyLanguageReminder ?? null).toBeNull();
  });

  it("doesn't take the English titles of the commits, reports or passages a Chinese reply names as English prose", () => {
    // Real landing notices: one Chinese sentence, then links whose labels are English commit titles
    // (some with brackets), which made up most of the words.
    const links = [
      "- [fix(batches): don't fail an item whose backend is still starting when the running state is reverted](quest:q-7:delivery:d1:commit:abc)",
      "- [fix(attention): show a To read row's newest result age [and its order]](quest:q-7:delivery:d1:commit:def)",
      "- [How the landing queue decides which change to blame](<artifact:a1#What it does now>)",
    ].join("\n");
    const notice = sessionWith(
      [human("合入了告诉我一声"), herdEvent()],
      [assistant(`正式环境检查里修的几处已经合入，下次重启后生效：\n${links}`)],
    );
    checkReplyLanguage(notice, { checkTurn: true });
    expect(notice.pendingReplyLanguageReminder ?? null).toBeNull();

    const quoting = sessionWith(
      [human("他说了什么？")],
      [assistant(`他的回复在下面，大意是同意这个方案：\n\n> ${ENGLISH}`)],
    );
    checkReplyLanguage(quoting, { checkTurn: true });
    expect(quoting.pendingReplyLanguageReminder ?? null).toBeNull();
  });

  it("still reminds about English prose around links, quoting it with the links' labels", () => {
    const session = sessionWith(
      [human("合入了告诉我一声"), herdEvent()],
      [assistant(`The fix in [q-7](quest:q-7) has landed. ${ENGLISH}`)],
    );
    checkReplyLanguage(session, { checkTurn: true });
    expect(session.pendingReplyLanguageReminder?.content).toContain("> The fix in q-7 has landed.");
  });

  it("counts a message the user sent while the turn ran, once the turn took it up", () => {
    // A herd event opened the turn; the user's Chinese message joined it and is what it answers.
    const session = sessionWith(
      [human("Please send me the numbers for the last three runs when they are ready."), herdEvent()],
      [human("这几个数字用中文给我解释一下"), assistant(CHINESE)],
    );
    session.userMessageIdsThisTurn = [1, 2];
    checkReplyLanguage(session, { checkTurn: true });
    expect(session.pendingReplyLanguageReminder ?? null).toBeNull();
  });

  it("does not repeat a reminder the session didn't follow until the user writes again", () => {
    // After a reminder the session kept writing English (for example because the user asked for
    // English): no second reminder until the user's next message.
    const before = [
      human("刚才的 audit 有修复前面几章的问题吗？"),
      herdEvent(),
      reminderEntry(),
      assistant(ENGLISH),
      herdEvent(),
    ];
    const quiet = sessionWith(before, [assistant(ENGLISH)]);
    checkReplyLanguage(quiet, { checkTurn: true });
    expect(quiet.pendingReplyLanguageReminder).toBeUndefined();

    const afterUser = sessionWith([...before, assistant(ENGLISH), human("还是用中文吧，谢谢")], [assistant(ENGLISH)]);
    checkReplyLanguage(afterUser, { checkTurn: true });
    expect(afterUser.pendingReplyLanguageReminder?.content).toContain("writes to you in Chinese");
  });

  it("reminds again when the session drifts a second time after going back to the user's language", () => {
    const before = [
      human("刚才的 audit 有修复前面几章的问题吗？"),
      herdEvent(),
      reminderEntry(),
      assistant(CHINESE),
      herdEvent(),
    ];
    const session = sessionWith(before, [assistant(ENGLISH)]);
    checkReplyLanguage(session, { checkTurn: true });
    expect(session.pendingReplyLanguageReminder?.content).toContain("writes to you in Chinese");
  });
});

describe("checkReplyLanguage across a leader's threads", () => {
  it("judges each thread by what the user wrote there", () => {
    // The user writes English in q-8 and Chinese in q-7: English is right in q-8 and a drift in q-7.
    const before = [
      human("这个结果什么时候能出来？", { threadKey: "q-7", questId: "q-7" }),
      human("Can you give me an update on the training data? I think last week's fixes should go in.", {
        threadKey: "q-8",
        questId: "q-8",
      }),
    ];
    const inEnglishThread = sessionWith(before, [assistant(ENGLISH, "q-8")]);
    checkReplyLanguage(inEnglishThread, { checkTurn: true });
    expect(inEnglishThread.pendingReplyLanguageReminder ?? null).toBeNull();

    const inChineseThread = sessionWith(before, [assistant(CHINESE, "q-8"), assistant(ENGLISH, "q-7")]);
    checkReplyLanguage(inChineseThread, { checkTurn: true });
    expect(inChineseThread.pendingReplyLanguageReminder).toMatchObject({ threadKey: "q-7", questId: "q-7" });
  });

  it("uses the user's latest words anywhere for a thread they haven't written in", () => {
    // A thread the leader opened itself (from a timer, say): the user's language is what they write elsewhere.
    const session = sessionWith(
      [human("这个结果什么时候能出来？", { threadKey: "q-7", questId: "q-7" }), herdEvent()],
      [assistant(ENGLISH, "q-9")],
    );
    checkReplyLanguage(session, { checkTurn: true });
    expect(session.pendingReplyLanguageReminder).toMatchObject({ threadKey: "q-9", questId: "q-9" });
  });

  it("doesn't hold a thread to what the user wrote there long ago when they write another language now", () => {
    // A leader's Main last had a message from the user weeks ago, in English; they write Chinese in
    // its quest threads. Chinese in Main is right, and English there is a drift like anywhere else.
    const DAY = 24 * 60 * 60_000;
    const before = [
      human("Yes, file it. I think the rules you just proposed make sense to me.", { timestamp: DAY }),
      human("这个结果什么时候能出来？", { threadKey: "q-7", questId: "q-7", timestamp: 20 * DAY }),
      herdEvent(),
    ];
    const chinese = sessionWith(before, [assistant(CHINESE, "main")]);
    checkReplyLanguage(chinese, { checkTurn: true });
    expect(chinese.pendingReplyLanguageReminder ?? null).toBeNull();

    // The same the other way round: English in Main drifts from the Chinese they write now.
    const wasChinese = [
      human("好，就按这个规则来", { timestamp: DAY }),
      human("这个结果什么时候能出来？", { threadKey: "q-7", questId: "q-7", timestamp: 20 * DAY }),
      herdEvent(),
    ];
    const english = sessionWith(wasChinese, [assistant(ENGLISH, "main")]);
    checkReplyLanguage(english, { checkTurn: true });
    expect(english.pendingReplyLanguageReminder?.content).toContain("writes to you in Chinese");
  });

  it("never asks for English from a session writing another language the user has also just written", () => {
    // The user mixes: a long English message, then a Chinese one, whose words are fewer.
    const inThread = sessionWith(
      [human(`${ENGLISH} ${ENGLISH}`), human("ok 我重启了，你看看你现在是什么模型呢")],
      [assistant(CHINESE)],
    );
    checkReplyLanguage(inThread, { checkTurn: true });
    expect(inThread.pendingReplyLanguageReminder ?? null).toBeNull();

    // A user who writes only English still gets a reminder sent about Chinese replies.
    const englishOnly = sessionWith([human(ENGLISH), herdEvent()], [assistant(CHINESE)]);
    checkReplyLanguage(englishOnly, { checkTurn: true });
    expect(englishOnly.pendingReplyLanguageReminder?.content).toContain("writes to you in English");
  });

  it("keeps a waiting reminder about one thread when the session writes the user's language in another", () => {
    const session = sessionWith([human("这个结果什么时候能出来？"), herdEvent()], [assistant(CHINESE, "q-8")]);
    session.pendingReplyLanguageReminder = { content: "old", threadKey: "q-7", questId: "q-7" };
    checkReplyLanguage(session, { checkTurn: true });
    expect(session.pendingReplyLanguageReminder).toEqual({ content: "old", threadKey: "q-7", questId: "q-7" });
  });

  it("holds back a repeat reminder only in the thread that already got one", () => {
    const before = [human("刚才的 audit 有修复前面几章的问题吗？"), herdEvent(), reminderEntry("q-7"), herdEvent()];
    const sameThread = sessionWith(before, [assistant(ENGLISH, "q-7")]);
    checkReplyLanguage(sameThread, { checkTurn: true });
    expect(sameThread.pendingReplyLanguageReminder).toBeUndefined();

    const otherThread = sessionWith(before, [assistant(ENGLISH, "q-8")]);
    checkReplyLanguage(otherThread, { checkTurn: true });
    expect(otherThread.pendingReplyLanguageReminder).toMatchObject({ threadKey: "q-8" });
  });
});

describe("attachReplyLanguageReminder", () => {
  function pendingSession(): ReplyLanguageSession {
    return {
      id: "s1",
      messageHistory: [],
      pendingReplyLanguageReminder: { content: "[Reply language reminder] note", threadKey: "q-7", questId: "q-7" },
    };
  }

  it("rides along with the next input in the thread the drift was in, and is dropped once accepted", () => {
    const session = pendingSession();
    const attached = attachReplyLanguageReminder(session, {
      type: "user_message",
      content: "#12 | turn_end",
      agentSource: { sessionId: "herd-events" },
    } as BrowserUserMessage)!;

    expect(attached.message.deliveryContent).toBe("#12 | turn_end\n\n[Reply language reminder] note");
    expect(attached.message.historyFollowUps).toEqual([
      {
        content: "[Reply language reminder] note",
        agentSource: REPLY_LANGUAGE_REMINDER_SOURCE,
        threadKey: "q-7",
        questId: "q-7",
      },
    ]);
    expect(session.pendingReplyLanguageReminder).not.toBeNull();
    attached.accept();
    expect(session.pendingReplyLanguageReminder).toBeNull();
  });

  it("waits for a later input when this one is Takode's own message or carries images", () => {
    const session = pendingSession();
    const system = { type: "user_message", content: "x", agentSource: { sessionId: "system:compaction-recovery" } };
    expect(attachReplyLanguageReminder(session, system as BrowserUserMessage)).toBeNull();
    const withImage = { type: "user_message", content: "看图", imageRefs: [{ imageId: "i", media_type: "image/png" }] };
    expect(attachReplyLanguageReminder(session, withImage as BrowserUserMessage)).toBeNull();
    expect(session.pendingReplyLanguageReminder).not.toBeNull();
  });
});
