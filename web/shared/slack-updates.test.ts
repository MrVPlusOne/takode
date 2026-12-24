import { describe, expect, it } from "vitest";
import {
  compareSlackTs,
  formatSlackUpdatesNotice,
  parseSlackChannelName,
  parseSlackMessages,
  parseSlackPermalinkOrigin,
  parseSlackSearchCursor,
  parseSlackSearchMessages,
  slackMarkdown,
  slackToolResultText,
} from "./slack-updates.js";

// Text as Slack's MCP `slack_read_thread` printed it, with
// a quoted line and a link inside a reply.
const THREAD_TEXT = [
  "=== THREAD PARENT MESSAGE ===",
  "From: Nora Quinn (U1NORAQ01)",
  "Time: 2026-03-02 09:00:00 PST",
  "Message TS: 1700000000.001001",
  "photo picnic  plan :thread:",
  "Reactions: thankyou2 (7)",
  "",
  "=== THREAD REPLIES (2 total) ===",
  "",
  "--- Reply 1 of 2 ---",
  "From: Jiayi Wei (U1JIAYI01)",
  "Time: 2026-03-03 10:05:00 PST",
  "Message TS: 1700000180.004004",
  "could we bring both kinds of bread?",
  "",
  "--- Reply 2 of 2 ---",
  "From: Omar Haddad (U1OMARH01)",
  "Time: 2026-03-03 10:10:00 PST",
  "Message TS: 1700000900.123457",
  "> could we bring both kinds of bread?",
  "sure, see <https://acme.slack.com/archives/C1PICNIC1/p1700000060002002|this>",
].join("\n");

// Text as `slack_read_channel` printed it: newest first, with reply counts.
const CHANNEL_TEXT = [
  "Channel: #picnic-plans (C1PICNIC2)",
  "",
  "=== Message from Priya Nair (U1PRIYA01) at 2026-03-03 10:08:00 PST === ",
  "Message TS: 1700000240.005005",
  "[Question] Who has the picnic basket? :thread:",
  "Thread: 7 replies (latest: 2026-03-03 11:00:00 PST)",
  "Reactions: thankyou2 (2)",
  "",
  "=== Message from Lena Fischer (U1LENAF01) at 2026-03-03 10:02:00 PST === ",
  "Message TS: 1700000120.003003",
  "Weather for the next picnic",
].join("\n");

describe("parseSlackMessages", () => {
  it("reads authors, times, timestamps and text from a thread, dropping reactions", () => {
    const messages = parseSlackMessages(THREAD_TEXT);
    expect(messages.map((message) => message.ts)).toEqual([
      "1700000000.001001",
      "1700000180.004004",
      "1700000900.123457",
    ]);
    expect(messages[0]).toEqual({
      ts: "1700000000.001001",
      author: "Nora Quinn",
      time: "2026-03-02 09:00:00 PST",
      text: "photo picnic  plan :thread:",
    });
    // Quoted lines and links are message text, not structure.
    expect(messages[2]!.text).toBe(
      "> could we bring both kinds of bread?\nsure, see <https://acme.slack.com/archives/C1PICNIC1/p1700000060002002|this>",
    );
  });

  it("reads channel messages and the channel name", () => {
    const messages = parseSlackMessages(CHANNEL_TEXT);
    expect(messages).toEqual([
      {
        ts: "1700000240.005005",
        author: "Priya Nair",
        time: "2026-03-03 10:08:00 PST",
        text: "[Question] Who has the picnic basket? :thread:",
        replies: 7,
      },
      {
        ts: "1700000120.003003",
        author: "Lena Fischer",
        time: "2026-03-03 10:02:00 PST",
        text: "Weather for the next picnic",
      },
    ]);
    expect(parseSlackChannelName(CHANNEL_TEXT)).toBe("#picnic-plans");
  });

  it("keeps a thread's reply count when Slack prints it before forwarded text", () => {
    // In a group DM read, the reply count sits between the message and
    // the forwarded message it carries, so it is not trailing metadata.
    const [forwarded] = parseSlackMessages(
      [
        "=== Message from Theo Grant (U1THEOG01) at 2026-03-04 12:00:00 PST === ",
        "Message TS: 1700001500.016016",
        "<@U1RUOXI01|Ruoxi Lin> 伞放在门口了",
        "Thread: 16 replies (latest: 2026-03-04 12:30:00 PST)",
        "Forwarded message from Kai Moreno: here is the packing list",
      ].join("\n"),
    );
    expect(forwarded).toEqual({
      ts: "1700001500.016016",
      author: "Theo Grant",
      time: "2026-03-04 12:00:00 PST",
      text: "<@U1RUOXI01|Ruoxi Lin> 伞放在门口了\nForwarded message from Kai Moreno: here is the packing list",
      replies: 16,
    });
  });
});

describe("parseSlackMessages, as Slack's tools print text since November 2026", () => {
  // In a group DM read, every line of a message's text, its reply count
  // and reactions come behind `> `, and a quote in the message itself as `> > `.
  it("reads the text without the tool's quoting, keeping the message's own quote", () => {
    const messages = parseSlackMessages(
      [
        "=== Message from Haoran Su (U1HAORS01) at 2026-03-05 13:00:00 PST === ",
        "Message TS: 1700001600.017017",
        "> <#C1EVRUN01>",
        "> Thread: 1 replies (latest: 2026-03-05 13:15:00 PST)",
        "> Reactions: 6-balloon (1)",
        "",
        "--- Reply 14 of 100 ---",
        "From: Theo Grant (U1THEOG01)",
        "Time: 2026-03-04 15:00:00 PST",
        "Message TS: 1700001300.014014",
        "> > 谁带水果？",
        "> 我带苹果。",
        ">",
        "> second paragraph",
      ].join("\n"),
    );
    expect(messages).toEqual([
      {
        ts: "1700001600.017017",
        author: "Haoran Su",
        time: "2026-03-05 13:00:00 PST",
        text: "<#C1EVRUN01>",
        replies: 1,
      },
      {
        ts: "1700001300.014014",
        author: "Theo Grant",
        time: "2026-03-04 15:00:00 PST",
        text: "> 谁带水果？\n我带苹果。\n\nsecond paragraph",
      },
    ]);
  });
});

describe("parseSlackSearchMessages", () => {
  // As a detailed `slack_search_public_and_private` search (`in:<#C…> is:thread`)
  // prints it for a group DM, participant lists shortened.
  const SEARCH_TEXT = [
    "# Search Results for: ",
    "",
    "## Messages (3 results)",
    "### Result 1 of 3",
    "Channel: Group DM (ID: C1GROUP01)",
    "Participants: Jiayi Wei (ID: U1JIAYI01), Mira Okafor (ID: U1MIRAO01)",
    "From: Mira Okafor (ID: U1MIRAO01) ",
    "Time: 2026-03-06 09:30:00 PST",
    "Message_ts: 1700001700.018018",
    "Reply count: 38",
    "Permalink: [link](https://acme.enterprise.slack.com/archives/C1GROUP01/p1700001700018018?thread_ts=1700001700.018018&cid=C1GROUP01)",
    "Text: ",
    "周六下雨就改到周日",
    "",
    "---",
    "",
    "### Result 2 of 3",
    "Channel: Group DM (ID: C1GROUP01)",
    "From: Tianle Xie (ID: U1TIANX01) ",
    "Time: 2026-03-06 09:40:00 PST",
    "Message_ts: 1700001900.020020",
    "Permalink: [link](https://acme.enterprise.slack.com/archives/C1GROUP01/p1700001900020020?thread_ts=1700001700.018018&cid=C1GROUP01)",
    "Text: ",
    "那要改plan吗?",
    "> quoted line",
    "",
    "---",
    "",
    "### Result 3 of 3",
    "Channel: Group DM (ID: C1GROUP01)",
    "From:  (ID: U00)  [BOT]",
    "Time: 2026-03-06 09:50:00 PST",
    "Message_ts: 1700002100.022022",
    "Permalink: [link](https://acme.enterprise.slack.com/archives/C1GROUP01/p1700002100022022?thread_ts=1700002000.021021&cid=C1GROUP01)",
    "Text: ",
    "Reminder: the picnic list closes on Friday.",
    "",
    "---",
    "",
  ].join("\n");

  it("reads each result, naming the thread a reply belongs to", () => {
    expect(parseSlackSearchMessages(SEARCH_TEXT)).toEqual([
      // A thread's first message names itself as the thread: it is no reply.
      {
        ts: "1700001700.018018",
        author: "Mira Okafor",
        time: "2026-03-06 09:30:00 PST",
        text: "周六下雨就改到周日",
        replies: 38,
      },
      {
        ts: "1700001900.020020",
        author: "Tianle Xie",
        time: "2026-03-06 09:40:00 PST",
        text: "那要改plan吗?\n> quoted line",
        threadTs: "1700001700.018018",
      },
      {
        ts: "1700002100.022022",
        author: "",
        time: "2026-03-06 09:50:00 PST",
        text: "Reminder: the picnic list closes on Friday.",
        threadTs: "1700002000.021021",
      },
    ]);
  });

  it("reads search text without the tool's quoting", () => {
    // A search result where each message showed
    // two quote bars: the tool quotes every line of a result's text.
    const [message] = parseSlackSearchMessages(
      [
        "### Result 1 of 1",
        "From: Haoran Su (ID: U1HAORS01) ",
        "Time: 2026-03-09 16:00:00 PST",
        "Message_ts: 1700003300.034034",
        "Permalink: [link](https://acme.enterprise.slack.com/archives/C1GROUP01/p1700003300034034?thread_ts=1700001200.013013&cid=C1GROUP01)",
        "Text: ",
        "> ```# Printed when the basket is empty.",
        '> MARKER = "BASKET_EMPTY"```',
        "",
        "---",
        "",
      ].join("\n"),
    );
    expect(message!.text).toBe('```# Printed when the basket is empty.\nMARKER = "BASKET_EMPTY"```');
  });

  it("finds the next page's cursor", () => {
    expect(parseSlackSearchCursor("For the next page of results use cursor `Q1VSUkVOVF9QQUdFOjI=`\n")).toBe(
      "Q1VSUkVOVF9QQUdFOjI=",
    );
    expect(parseSlackSearchCursor("End of results - No more pages available.\\n")).toBeNull();
  });
});

describe("slackToolResultText", () => {
  it("unwraps the JSON the tools return, from a string or content blocks", () => {
    const json = JSON.stringify({
      messages: THREAD_TEXT,
      pagination_info: "none",
    });
    expect(slackToolResultText(json)).toBe(THREAD_TEXT);
    expect(slackToolResultText([{ type: "text", text: json }])).toBe(THREAD_TEXT);
    expect(slackToolResultText("plain text")).toBe("plain text");
  });
});

describe("parseSlackPermalinkOrigin", () => {
  it("reads the workspace address from a search result's permalink", () => {
    // As `slack_search_public_and_private` returned it (text invented).
    const result = JSON.stringify({
      results: [
        "# Search Results for: ",
        "",
        "## Messages (1 results)",
        "### Result 1 of 1",
        "Channel: #picnic-food (ID: C1PICNIC3)",
        "Message_ts: 1700001400.015015",
        "Permalink: [link](https://acme.enterprise.slack.com/archives/C1PICNIC3/p1700001400015015?thread_ts=1700001100.012012&cid=C1PICNIC3)",
        "Text: ",
        "ok thanks",
      ].join("\n"),
      pagination_info: "",
    });
    expect(parseSlackPermalinkOrigin([{ type: "text", text: result }])).toBe("https://acme.enterprise.slack.com");
    expect(parseSlackPermalinkOrigin(JSON.stringify({ results: "## Messages (0 results)" }))).toBeNull();
    // Only Slack's own addresses become link targets.
    const elsewhere = JSON.stringify({ results: "Permalink: [link](https://example.com/archives/C1)" });
    expect(parseSlackPermalinkOrigin(elsewhere)).toBeNull();
  });
});

describe("compareSlackTs", () => {
  it("orders timestamps exactly, beyond double precision", () => {
    // These two differ only in the last microsecond digit, which doubles lose.
    expect(compareSlackTs("1700000900.123457", "1700000900.123456")).toBe(1);
    expect(compareSlackTs("1700000900.123457", "1700000900.123457")).toBe(0);
    expect(compareSlackTs("999999999.9", "1000000000.0")).toBeLessThan(0);
  });
});

describe("slackMarkdown", () => {
  it("puts a code block's fences on lines of their own, keeping its first line", () => {
    // Slack opens and closes a code block mid-line; as Markdown, text after an
    // opening fence is its language and a closing fence must start a line.
    expect(slackMarkdown('```# Printed when empty.\nMARKER = "X"```')).toBe(
      ["```", "# Printed when empty.", 'MARKER = "X"', "```"].join("\n"),
    );
    expect(slackMarkdown("see ```a &lt;b&gt; <https://x.io|x>``` then\nmore")).toBe(
      ["see ", "```", "a <b> x", "```", " then", "more"].join("\n"),
    );
    // A fence never closed is just backticks.
    expect(slackMarkdown("three ``` ticks")).toBe("three ``` ticks");
  });

  it("turns links, mentions and channels into what Slack shows", () => {
    expect(
      slackMarkdown(
        "<@U1RUOXI01|Ruoxi Lin> see <https://ex.com/a_(b)|the doc> in <#C1EVRUN01|eval-runs> and <#C1EVRUN01>, <!here>",
      ),
    ).toBe("@Ruoxi Lin see [the doc](https://ex.com/a_%28b%29) in #eval-runs and #C1EVRUN01, @here");
    expect(slackMarkdown("<https://acme.example.com/d> or <https://x.io|https://x.io> to <!subteam^S1|@fv-team>")).toBe(
      "<https://acme.example.com/d> or <https://x.io> to @fv-team",
    );
    // Angle brackets that are not Slack markup stay as typed.
    expect(slackMarkdown("a <b> c")).toBe("a <b> c");
  });

  it("makes Slack's bold Markdown bold and decodes Slack's escapes, but not inside code", () => {
    expect(slackMarkdown("*Pro:* fast, 2*3*4, x &amp; y &gt; z")).toBe("**Pro:** fast, 2*3*4, x & y > z");
    expect(slackMarkdown("`*a* &gt; 3` and *b*")).toBe("`*a* > 3` and **b**");
  });
});

describe("formatSlackUpdatesNotice", () => {
  const thread = {
    channelId: "C1",
    threadTs: "1.000001",
    label: "picnic plan",
    messages: [{ ts: "2.000001", author: "Omar Haddad", time: "10:10 PST", text: "line one\nline two" }],
    omitted: 2,
    threadKey: "q-12",
  };

  it("names each conversation and explains the format in a session's first notice", () => {
    const notice = formatSlackUpdatesNotice(
      [
        { ...thread, introduce: true },
        {
          channelId: "D1",
          label: "@Eli Novak",
          messages: [{ ts: "3.000001", author: "Eli Novak", time: "10:20 PST", text: "sent" }],
          omitted: 0,
          introduce: true,
        },
      ],
      { explain: true },
    );
    const lines = notice.split("\n");
    expect(lines[0]).toBe("[Slack updates] 4 new messages in Slack conversations you read.");
    expect(lines[1]).toContain("`slack_read_thread`");
    expect(notice).toContain(
      '`C1/1.000001`: thread "picnic plan", read in q-12\n\n**Omar Haddad** 10:10 PST\n> line one\n> line two',
    );
    expect(notice).toContain("+2 newer messages not shown.");
    expect(notice).toContain('`D1`: direct messages "@Eli Novak"');
  });

  it("links each conversation's first new message in Slack when given the workspace address", () => {
    const notice = formatSlackUpdatesNotice(
      [
        { ...thread, omitted: 0, introduce: false },
        {
          channelId: "D1",
          label: "DM",
          messages: [{ ts: "3.000001", author: "Eli Novak", time: "10:20 PST", text: "sent" }],
          omitted: 0,
          introduce: false,
        },
        // Only an oversized message waiting: the thread itself is linked.
        { ...thread, threadTs: "5.000001", messages: [], omitted: 1, introduce: false },
      ],
      { explain: false, linkOrigin: "https://acme.slack.com" },
    );
    expect(notice).toContain(
      "`C1/1.000001` · [Open in Slack](https://acme.slack.com/archives/C1/p2000001?thread_ts=1.000001&cid=C1)",
    );
    expect(notice).toContain("`D1` · [Open in Slack](https://acme.slack.com/archives/D1/p3000001)");
    expect(notice).toContain("`C1/5.000001` · [Open in Slack](https://acme.slack.com/archives/C1/p5000001)");
  });

  it("groups replies under their thread and gives each date and time zone once", () => {
    // Jiayi (Nov 21): with many replies in one thread, every line repeated the
    // thread ID, the date and the time zone. A reply now follows the message
    // that started its thread (or one `In thread` line naming it), and a time
    // carries its date and zone only when they change.
    const at = (clock: string, date = "2026-03-07") => `${date} ${clock} PST`;
    const update = {
      channelId: "C7",
      label: "Group DM",
      messages: [
        { ts: "30.000001", author: "Cleo Ito", time: at("21:20:00"), text: "older thread", threadTs: "5.000001" },
        { ts: "10.000001", author: "Ada Park", time: at("21:10:00"), text: "why?", replies: 1 },
        { ts: "20.000001", author: "Ben Ortiz", time: at("21:12:00"), text: "no idea", threadTs: "10.000001" },
        {
          ts: "40.000001",
          author: "Ben Ortiz",
          time: at("00:04:00", "2026-03-08"),
          text: "reverted",
          threadTs: "10.000001",
        },
        { ts: "50.000001", author: "Ada Park", time: at("00:05:00", "2026-03-08"), text: "thanks", replies: 4 },
      ],
      omitted: 0,
      introduce: false,
    };
    expect(formatSlackUpdatesNotice([update], { explain: false })).toBe(
      [
        "[Slack updates] 5 new messages in Slack conversations you read.",
        "",
        "`C7`",
        "",
        // Its replies follow, so Slack's earlier reply count is left out.
        "**Ada Park** 2026-03-07 21:10 PST · thread `C7/10.000001`",
        "> why?",
        "",
        "↳ **Ben Ortiz** 21:12",
        "> no idea",
        "",
        "↳ **Ben Ortiz** 2026-03-08 00:04 PST",
        "> reverted",
        "",
        "In thread `C7/5.000001`:",
        "",
        "↳ **Cleo Ito** 2026-03-07 21:20 PST",
        "> older thread",
        "",
        "**Ada Park** 2026-03-08 00:05 PST · 4 replies in thread `C7/50.000001`",
        "> thanks",
      ].join("\n"),
    );
    // When the first new message is a reply, the feed's link opens it in its thread.
    const replyFirst = { ...update, messages: [update.messages[2]!] };
    expect(formatSlackUpdatesNotice([replyFirst], { explain: false, linkOrigin: "https://acme.slack.com" })).toContain(
      "[Open in Slack](https://acme.slack.com/archives/C7/p20000001?thread_ts=10.000001&cid=C7)",
    );
  });

  it("gives a date once across conversations, and again when the time zone changes", () => {
    const message = (ts: string, time: string) => ({ ts, author: "Eli Novak", time, text: "hi" });
    const notice = formatSlackUpdatesNotice(
      [
        {
          channelId: "D1",
          label: "DM",
          messages: [message("1.000001", "2026-03-07 09:00:00 PST")],
          omitted: 0,
          introduce: false,
        },
        {
          channelId: "C1",
          threadTs: "2.000001",
          label: "eval",
          messages: [message("3.000001", "2026-03-07 09:05:00 PST"), message("4.000001", "2026-03-07 12:06:00 EST")],
          omitted: 0,
          introduce: false,
        },
      ],
      { explain: false },
    );
    expect(notice).toContain("**Eli Novak** 2026-03-07 09:00 PST");
    expect(notice).toContain("**Eli Novak** 09:05\n");
    expect(notice).toContain("**Eli Novak** 2026-03-07 12:06 EST");
  });

  it("carries only the conversation ID and new messages in a repeated update", () => {
    // Before/after: the first notice of a thread names it; a repeat is the
    // header line, the ID and the messages, nothing else.
    expect(formatSlackUpdatesNotice([{ ...thread, omitted: 0, introduce: false }], { explain: false })).toBe(
      [
        "[Slack updates] 1 new message in Slack conversations you read.",
        "",
        "`C1/1.000001`",
        "",
        "**Omar Haddad** 10:10 PST",
        "> line one",
        "> line two",
      ].join("\n"),
    );
  });

  it("shows a message once quoted, with its code block complete", () => {
    // Slack's tool quoted each line again and the code
    // block opened mid-line, so the message showed two quote bars, lost its
    // first line and ended with stray backticks.
    const [message] = parseSlackSearchMessages(
      [
        "### Result 1 of 1",
        "From: Haoran Su (ID: U1HAORS01) ",
        "Time: 2026-03-09 16:00:00 PST",
        "Message_ts: 1700003300.034034",
        "Permalink: [link](https://acme.slack.com/archives/C1/p1700003300034034?thread_ts=1.000001&cid=C1)",
        "Text: ",
        "> ```# Printed when empty.",
        '> MARKER = "X"```',
      ].join("\n"),
    );
    const notice = formatSlackUpdatesNotice(
      [{ channelId: "C1", label: "Group DM", messages: [message!], omitted: 0, introduce: false }],
      { explain: false },
    );
    expect(notice.split("\n").slice(-7)).toEqual([
      "In thread `C1/1.000001`:",
      "",
      "↳ **Haoran Su** 2026-03-09 16:00 PST",
      "> ```",
      "> # Printed when empty.",
      '> MARKER = "X"',
      "> ```",
    ]);
  });
});
