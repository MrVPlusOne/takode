import { type TriggerMissed, watchModelRequest } from "../antigravity-request-size.js";

/** One answer Copilot streams back, in chat-completions events. */
export interface FakeAnswer {
  text?: string;
  /** A `read_file` tool call, which continues the turn. */
  toolCall?: boolean;
  promptTokens?: number;
  /** Usage reported twice, with the finish event and on its own, as Copilot can. */
  usageTwice?: boolean;
}

/** The event stream Copilot sends for `answer`. */
export function answerEvents(answer: FakeAnswer): string {
  const events: object[] = [];
  if (answer.text) events.push({ choices: [{ index: 0, delta: { role: "assistant", content: answer.text } }] });
  if (answer.toolCall) {
    events.push({
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [{ index: 0, id: "c1", function: { name: "read_file", arguments: '{"Path":"a.png"}' } }],
          },
        },
      ],
    });
  }
  const promptTokens = answer.promptTokens ?? 1000;
  const usage = { prompt_tokens: promptTokens, completion_tokens: 10, total_tokens: promptTokens + 10 };
  events.push({
    choices: [{ index: 0, delta: {}, finish_reason: answer.toolCall ? "tool_calls" : "stop" }],
    ...(answer.usageTwice ? { usage } : {}),
  });
  events.push({ choices: [], usage });
  return `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`;
}

/**
 * A model request of `bytes` and its answer through the gateway's watch, as the gateway
 * route passes them; returns the event stream Antigravity receives.
 */
export async function gatewayExchange(
  sessionId: string,
  body: Record<string, any>,
  bytes: number,
  answer: FakeAnswer = {},
  onTriggerMissed?: (missed: TriggerMissed) => void,
): Promise<string> {
  const watched = new Response(answerEvents(answer)).body!.pipeThrough(
    watchModelRequest(sessionId, body, bytes, onTriggerMissed),
  );
  return new Response(watched).text();
}

/** The prompt tokens a passed-through event stream reports (its last report). */
export function reportedPromptTokens(stream: string): number | undefined {
  let reported: number | undefined;
  for (const line of stream.split("\n")) {
    if (!line.startsWith("data: {")) continue;
    const usage = JSON.parse(line.slice(6)).usage;
    if (usage) reported = usage.prompt_tokens;
  }
  return reported;
}
