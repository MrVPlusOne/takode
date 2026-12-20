export const REPLY_LANGUAGE_REMINDER_SOURCE = {
  sessionId: "system:reply-language-reminder",
  sessionLabel: "Reply Language",
} as const;
export const REPLY_LANGUAGE_REMINDER_TAG = "[Reply language reminder]";
const QUOTE_CHARS = 160;

/** The reminder a session gets with its next input after writing to the user in another language. */
export function formatReplyLanguageReminder(userLanguage: string, replyLanguage: string, quotedText: string): string {
  const quote = quotedText.replace(/\s+/g, " ").trim();
  return [
    `${REPLY_LANGUAGE_REMINDER_TAG} The user writes to you in ${userLanguage}, but your visible text last turn was in ${replyLanguage}:`,
    `> ${quote.length > QUOTE_CHARS ? `${quote.slice(0, QUOTE_CHARS)}…` : quote}`,
    `Write everything the user reads in ${userLanguage} again, starting with your next reply. Judge the language by the visible text you send, not by your thinking. If the user asked you to use ${replyLanguage}, carry on.`,
  ].join("\n");
}

/** The two languages a reminder names on its first line. Null for text in another shape. */
export function parseReplyLanguageReminder(content: string): { userLanguage: string; replyLanguage: string } | null {
  const match = content.match(/The user writes to you in (.+?), but your visible text last turn was in (.+?):/);
  return match ? { userLanguage: match[1]!, replyLanguage: match[2]! } : null;
}
