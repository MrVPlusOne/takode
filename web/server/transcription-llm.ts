import { DEFAULT_TRANSCRIPTION_ENHANCEMENT_MODEL } from "../shared/transcription-models.js";
import type { TranscriptionConfig } from "./settings-manager.js";
import { logProviderTime } from "./transcription.js";
import { screenshotsNote } from "./transcription-prompts.js";
import type { DictationScreenshot } from "./transcription-screenshots.js";
const ENHANCEMENT_TIMEOUT_MS = 30_000;

/** Result from callEnhancementLLM — either the enhanced text or an error message. */
export type LLMCallResult = ({ ok: true; text: string } | { ok: false; error: string }) & {
  /** Set when the provider refused the request with its screenshots and it was made again without them. */
  screenshotsRefused?: true;
};

/** How long the flex tier may take before the request is also sent at the standard price. */
const FLEX_DEADLINE_MS = 4_000;

/**
 * Call an OpenAI-compatible chat completions API to enhance the transcript.
 * Returns the enhanced text on success, or an error message on failure.
 *
 * The request asks for OpenAI's flex tier, which bills the same model at Batch prices, half the standard
 * price, so the cleanup's output is unchanged. The cleanup was most of the key's spending (Dec 2026: about
 * 3 cents a dictation on GPT-5.5, nearly all context input). Sent back to back on the same dictations, flex
 * and standard both answered in a median 1.4 s. Flex can be slow or full at busy times, and cleanup is
 * already a slow step: when flex refuses (429 for no capacity, 400 from a provider or model without the
 * tier) or fails, the request goes to the default tier, and when it has not answered within
 * FLEX_DEADLINE_MS, the default tier gets it too and the first answer wins. Flex is not cancelled at the
 * deadline because long dictations take that long on either tier (3% of December's cleanups took over 4 s).
 *
 * `screenshots` go before the prompt. A provider or model that refuses them gets the same request without them.
 */
export async function callEnhancementLLM(
  prompt: string,
  config: TranscriptionConfig,
  apiKey: string,
  systemPrompt: string,
  requireComplete = false,
  screenshots: readonly DictationScreenshot[] = [],
): Promise<LLMCallResult> {
  const baseUrl = (config.baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
  const model = config.enhancementModel || DEFAULT_TRANSCRIPTION_ENHANCEMENT_MODEL;

  const userContent = screenshots.length
    ? [
        { type: "text", text: screenshotsNote(screenshots.length) },
        ...screenshots.map(({ dataUrl }) => ({
          type: "image_url",
          image_url: { url: dataUrl, detail: "high" },
        })),
        { type: "text", text: prompt },
      ]
    : prompt;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ENHANCEMENT_TIMEOUT_MS);
  // Each tier's request can be cancelled on its own once the other has answered.
  const flexStop = new AbortController();
  const standardStop = new AbortController();
  const send = async (flex: boolean) => {
    const startedAt = Date.now();
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userContent },
        ],
        max_completion_tokens: 512,
        reasoning_effort: "low",
        ...(flex ? { service_tier: "flex" } : {}),
      }),
      signal: AbortSignal.any([controller.signal, (flex ? flexStop : standardStop).signal]),
    });
    logProviderTime(`cleanup ${flex ? "flex" : "default"}`, res, startedAt);
    return { ok: res.ok, status: res.status, statusText: res.statusText, body: await res.text() };
  };
  const flex = send(true).then((reply) => {
    if (reply.status !== 429 && reply.status !== 400) return reply;
    throw new Error(`refused (${reply.status}): ${reply.body.slice(0, 200)}`);
  });
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const flexInTime = await Promise.race([
      flex.catch((err) => {
        if (controller.signal.aborted) throw err;
        if (flexStop.signal.aborted) return null; // the default tier answered first
        console.warn(`[transcription-enhancer] flex tier failed, using the default tier: ${err}`);
        return null;
      }),
      new Promise<"late">((resolve) => {
        deadlineTimer = setTimeout(() => resolve("late"), FLEX_DEADLINE_MS);
      }),
    ]);
    let res = flexInTime;
    if (res === null) res = await send(false);
    else if (res === "late") {
      console.warn(
        `[transcription-enhancer] flex tier slower than ${FLEX_DEADLINE_MS} ms, also asking the default tier`,
      );
      res = await Promise.any([flex, send(false)]).catch((err) => {
        throw err instanceof AggregateError ? err.errors.at(-1) : err;
      });
    }

    if (!res.ok) {
      const errorMsg = `API error ${res.status}: ${res.body.slice(0, 300) || res.statusText}`;
      console.warn(`[transcription-enhancer] ${errorMsg}`);
      if (screenshots.length) {
        console.warn("[transcription-enhancer] asking again without the screenshots");
        const result = await callEnhancementLLM(prompt, config, apiKey, systemPrompt, requireComplete);
        return { ...result, screenshotsRefused: true };
      }
      return { ok: false, error: errorMsg };
    }

    const json = JSON.parse(res.body) as {
      service_tier?: string;
      choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        completion_tokens_details?: { reasoning_tokens?: number };
      };
    };
    if (requireComplete && json.choices?.[0]?.finish_reason !== "stop")
      return { ok: false, error: "Voice edit did not finish. Your comment has been kept; try a shorter edit." };
    const text = json.choices?.[0]?.message?.content?.trim();
    if (json.usage) {
      const u = json.usage;
      const reasoning = u.completion_tokens_details?.reasoning_tokens ?? 0;
      console.log(
        `[transcription-enhancer] tokens: prompt=${u.prompt_tokens ?? "?"} completion=${u.completion_tokens ?? "?"} (reasoning=${reasoning}) tier=${json.service_tier ?? "?"}`,
      );
    }
    if (!text) return { ok: false, error: "Empty response from LLM" };
    return { ok: true, text };
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    console.warn("[transcription-enhancer] LLM call failed:", errorMsg);
    return { ok: false, error: errorMsg };
  } finally {
    clearTimeout(timeout);
    clearTimeout(deadlineTimer);
    flexStop.abort();
    standardStop.abort();
  }
}
