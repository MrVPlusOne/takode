/**
 * The GitHub Copilot gateway for Antigravity sessions.
 *
 * Antigravity's Enterprise Gateway mode (`AGY_LLM_GATEWAY_*`, `openai` wire
 * protocol) sends OpenAI chat-completions requests to
 * `<gateway>/v1/chat/completions`. Copilot serves that API at
 * `/chat/completions` with the user's GitHub token, and its Gemini route
 * rejects two things Antigravity sends, so Takode serves the gateway itself
 * (`/api/antigravity/gateway`, reached through the node's API proxy from any
 * machine) and adapts each request:
 *
 * - the coordinator's `gh auth token` and Copilot's integration headers replace
 *   Antigravity's placeholder key, so no token reaches the agent's machine;
 * - background calls (titles, summaries) ask for `minimal` reasoning, which
 *   Copilot's Gemini models refuse; they get `low`;
 * - an object schema without `properties` in a tool's parameters (at any depth)
 *   makes Copilot's Gemini route answer a bare 400; it gets `properties: {}`;
 * - the session's chosen reasoning effort replaces the one Antigravity picks
 *   (its built-in entries fix one per model, and models it does not know get
 *   none), limited to the levels the model supports;
 * - Copilot's short bursts of 429 are retried, and a refused token is read again once.
 * - a streamed answer Copilot is slow to start gets its headers within 15 s, so
 *   agy's 60 s header timeout never throws it away (`answerWithinHeaderTimeout`).
 * - an answer Copilot leaves silent for nearly 5 minutes is given up (`stopWhenSilent`),
 *   so the session's turn continues differently instead of Antigravity resending it without end;
 * - images `read_file` read, which this protocol drops from tool results, are added
 *   back (`antigravity-gateway-images.ts`);
 * - every request is kept within Copilot's 5 MiB body limit (`COPILOT_MAX_REQUEST_BYTES`).
 *
 * Antigravity sessions are offered only Copilot's Google (Gemini) models: Antigravity
 * is Google's agent, and pairing it with other vendors' models makes no sense to the
 * user. (Copilot's Claude models also work on this path; its GPT models answer only
 * the Responses API, and MAI models failed.)
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getEnrichedPath } from "./path-resolver.js";

export const COPILOT_API_BASE = "https://api.githubcopilot.com";
// The GitHub Copilot CLI's integration id, which accepts a `gh` token. Since December 2026
// Copilot serves only legacy GPT-4o models to `gh` tokens under VS Code's `vscode-chat` id,
// so Gemini requests there fail with `model_not_supported`.
const COPILOT_HEADERS = { "Copilot-Integration-Id": "copilot-developer-cli" };
const TOKEN_TTL_MS = 10 * 60_000;
const MODELS_TTL_MS = 10 * 60_000;
/** The vendor whose Copilot models Antigravity sessions are offered. */
const ANTIGRAVITY_VENDOR = "Google";
const RATE_LIMIT_RETRIES = 4;
const MAX_RETRY_WAIT_MS = 10_000;
/** How long the model list may take; a stale list keeps serving meanwhile. */
const MODELS_FETCH_TIMEOUT_MS = 10_000;

/** A Copilot model Antigravity sessions can use, shaped like the model pickers' entries. */
export interface AntigravityModelInfo {
  value: string;
  label: string;
  contextWindow?: number;
  supportedReasoningLevels?: Array<{ effort: string }>;
}

let cachedToken: { value: string; at: number } | null = null;
let cachedModels: { models: AntigravityModelInfo[]; at: number } | null = null;
// One read of each at a time, shared by the requests that wait for it.
let tokenRequest: Promise<string> | null = null;
let modelsRequest: Promise<AntigravityModelInfo[]> | null = null;

/** The coordinator's GitHub token for Copilot, re-read every 10 minutes and after Copilot refused it. */
export async function copilotToken(): Promise<string> {
  if (cachedToken && Date.now() - cachedToken.at < TOKEN_TTL_MS) return cachedToken.value;
  tokenRequest ??= readToken().finally(() => {
    tokenRequest = null;
  });
  return tokenRequest;
}

async function readToken(): Promise<string> {
  const { stdout } = await promisify(execFile)("gh", ["auth", "token"], {
    env: { ...process.env, PATH: getEnrichedPath() },
    timeout: 15_000,
  });
  const value = stdout.trim();
  if (!value) throw new Error("`gh auth token` printed no token; sign in with `gh auth login`");
  cachedToken = { value, at: Date.now() };
  return value;
}

/**
 * The Copilot models Antigravity sessions can use: Google's chat models that
 * serve chat completions with tools. A list older than 10 minutes is answered
 * at once and refreshed behind it, so a slow Copilot never holds up model
 * requests or launches; an unreachable Copilot keeps the last list.
 */
export async function listAntigravityModels(fetchImpl: typeof fetch = fetch): Promise<AntigravityModelInfo[]> {
  if (!cachedModels) return refreshModels(fetchImpl);
  if (Date.now() - cachedModels.at >= MODELS_TTL_MS) void refreshModels(fetchImpl);
  return cachedModels.models;
}

function refreshModels(fetchImpl: typeof fetch): Promise<AntigravityModelInfo[]> {
  modelsRequest ??= fetchModels(fetchImpl).finally(() => {
    modelsRequest = null;
  });
  return modelsRequest;
}

async function fetchModels(fetchImpl: typeof fetch): Promise<AntigravityModelInfo[]> {
  try {
    const response = await fetchImpl(`${COPILOT_API_BASE}/models`, {
      headers: { Authorization: `Bearer ${await copilotToken()}`, ...COPILOT_HEADERS },
      signal: AbortSignal.timeout(MODELS_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Copilot answered ${response.status}`);
    const models = antigravityModelsFromCatalog(await response.json());
    cachedModels = { models, at: Date.now() };
    return models;
  } catch (err) {
    console.warn("[antigravity-gateway] Could not list Copilot models:", err instanceof Error ? err.message : err);
    // The last list stays; it is asked for again in a minute rather than by every request.
    if (cachedModels) cachedModels.at = Date.now() - MODELS_TTL_MS + 60_000;
    return cachedModels?.models ?? [];
  }
}

/** The usable models in Copilot's `/models` answer. */
export function antigravityModelsFromCatalog(catalog: unknown): AntigravityModelInfo[] {
  const data = (catalog as { data?: unknown })?.data;
  if (!Array.isArray(data)) return [];
  const models: AntigravityModelInfo[] = [];
  for (const model of data) {
    const caps = model?.capabilities;
    if (model?.vendor !== ANTIGRAVITY_VENDOR || model?.model_picker_enabled !== true) continue;
    if (!Array.isArray(model.supported_endpoints) || !model.supported_endpoints.includes("/chat/completions")) continue;
    if (caps?.type !== "chat" || caps?.supports?.tool_calls !== true) continue;
    const levels: unknown = caps.supports.reasoning_effort;
    const contextWindow = caps.limits?.max_context_window_tokens;
    models.push({
      value: String(model.id),
      label: typeof model.name === "string" ? model.name : String(model.id),
      ...(typeof contextWindow === "number" ? { contextWindow } : {}),
      ...(Array.isArray(levels)
        ? { supportedReasoningLevels: levels.map((effort) => ({ effort: String(effort) })) }
        : {}),
    });
  }
  return models;
}

/**
 * The largest request body Copilot's chat completions take: exactly 5 MiB, measured
 * December 8, 2026 (5,242,880 bytes answered, one byte more refused with 413 "Request
 * Entity Too Large"). Antigravity sends its whole conversation with every request and
 * retries nothing on a 413, so a conversation past it failed every message after.
 */
export const COPILOT_MAX_REQUEST_BYTES = 5 * 1024 * 1024;

const LEFT_OUT_TOOL_OUTPUT =
  "This tool output is left out to keep the request within Copilot's size limit; run the tool again if you need it.";

/**
 * The request within `maxBytes`: when its text alone is larger (images the gateway adds
 * already give way, see `antigravity-gateway-images.ts`), the oldest tool outputs are
 * replaced with a note until it fits. The same request when it fits.
 */
export function withinRequestLimit(
  body: Record<string, any>,
  maxBytes = COPILOT_MAX_REQUEST_BYTES,
): Record<string, any> {
  let excess = Buffer.byteLength(JSON.stringify(body)) - maxBytes;
  if (excess <= 0 || !Array.isArray(body.messages)) return body;
  let shortened = 0;
  const messages = body.messages.map((message: any) => {
    if (excess <= 0 || message?.role !== "tool") return message;
    const saved =
      Buffer.byteLength(JSON.stringify(message.content ?? null)) -
      Buffer.byteLength(JSON.stringify(LEFT_OUT_TOOL_OUTPUT));
    if (saved <= 0) return message;
    excess -= saved;
    shortened++;
    return { ...message, content: LEFT_OUT_TOOL_OUTPUT };
  });
  console.warn(
    `[antigravity-gateway] Left out the ${shortened} oldest tool outputs to keep a request within Copilot's ${maxBytes} bytes`,
  );
  return { ...body, messages };
}

/** Reasoning levels from lowest to highest, for fitting a choice into what a model supports. */
const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

/**
 * The effort a request asks for: the session's choice (lowered to the highest
 * level the model supports, when it supports fewer), or Antigravity's own,
 * with `minimal` raised to `low`, which Copilot's Gemini models refuse.
 */
export function gatewayReasoningEffort(
  requested: unknown,
  sessionEffort: string | null | undefined,
  supported: string[] | undefined,
): string | undefined {
  // Antigravity's background calls (titles, summaries) keep their low effort.
  const wanted =
    requested === "minimal" ? "low" : sessionEffort || (typeof requested === "string" ? requested : undefined);
  if (!wanted || !supported?.length || supported.includes(wanted)) return wanted;
  const rank = EFFORT_ORDER.indexOf(wanted);
  // A level Takode does not know cannot be fitted; the model's default applies.
  if (rank < 0) return undefined;
  const known = supported
    .filter((level) => EFFORT_ORDER.includes(level))
    .sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b));
  return known.filter((level) => EFFORT_ORDER.indexOf(level) <= rank).pop() ?? known[0];
}

/** Adapt one chat-completions request body from Antigravity for Copilot (see the module comment). */
export function adaptGatewayRequest(
  body: Record<string, any>,
  sessionEffort: string | null | undefined,
  supportedEfforts: string[] | undefined,
): Record<string, any> {
  const next = { ...body };
  const effort = gatewayReasoningEffort(body.reasoning_effort, sessionEffort, supportedEfforts);
  if (effort) next.reasoning_effort = effort;
  else delete next.reasoning_effort;
  if (Array.isArray(body.tools)) {
    next.tools = body.tools.map((tool: any) => {
      const parameters = tool?.function?.parameters;
      const fixed = withObjectProperties(parameters);
      return fixed === parameters ? tool : { ...tool, function: { ...tool.function, parameters: fixed } };
    });
  }
  return next;
}

/** `schema` with `properties: {}` added to every object schema that lacks it; the same value when none does. */
function withObjectProperties(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    const items = schema.map(withObjectProperties);
    return items.some((item, index) => item !== schema[index]) ? items : schema;
  }
  if (!schema || typeof schema !== "object") return schema;
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    next[key] = withObjectProperties(value);
    if (next[key] !== value) changed = true;
  }
  if (next.type === "object" && next.properties === undefined) {
    next.properties = {};
    changed = true;
  }
  return changed ? next : schema;
}

/**
 * Send an adapted request to Copilot and return its answer, streamed as it
 * arrives. Rate limits (429) are retried after Copilot's `Retry-After`, or
 * after 1, 2, 4 and 8 seconds.
 */
export async function forwardToCopilot(
  body: Record<string, any>,
  options: { signal?: AbortSignal; fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {},
): Promise<Response> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const payload = JSON.stringify(body);
  let tokenRetried = false;
  for (let attempt = 0; ; attempt++) {
    const token = await copilotToken();
    const response = await fetchImpl(`${COPILOT_API_BASE}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: body.stream ? "text/event-stream" : "application/json",
        ...COPILOT_HEADERS,
      },
      body: payload,
      signal: options.signal,
      // Bun's fetch gives up after 300 s without data; `stopWhenSilent` decides when Copilot has stalled.
      timeout: false,
    } as RequestInit);
    // A token revoked or rotated within the cache time: read it again, once.
    if ((response.status === 401 || response.status === 403) && !tokenRetried) {
      tokenRetried = true;
      if (cachedToken?.value === token) cachedToken = null;
      await response.body?.cancel();
      continue;
    }
    if (response.status !== 429 || attempt >= RATE_LIMIT_RETRIES) {
      const headers = new Headers();
      const contentType = response.headers.get("content-type");
      if (contentType) headers.set("Content-Type", contentType);
      return new Response(response.body, { status: response.status, headers });
    }
    await response.body?.cancel();
    const retryAfter = Number(response.headers.get("retry-after"));
    await untilAborted(
      sleep(
        Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, MAX_RETRY_WAIT_MS)
          : 1000 * 2 ** attempt,
      ),
      options.signal,
    );
  }
}

/** `wait`, cut short by an abort (an interrupted turn), which rejects. */
function untilAborted(wait: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (!signal) return wait;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    wait.then(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, reject);
  });
}

/** How long Copilot may send nothing before the gateway gives its answer up as stalled. */
export const COPILOT_SILENCE_LIMIT_MS = 280_000;

/** The abort reason of a Copilot answer that sent nothing for `COPILOT_SILENCE_LIMIT_MS`. */
export class CopilotAnswerStalled extends Error {
  constructor(limitMs: number) {
    super(`Copilot sent nothing for ${Math.round(limitMs / 1000)} s; the answer stalled`);
  }
}

/**
 * Copilot's answer to `send`, given up once Copilot sends nothing for `limitMs`.
 *
 * Copilot streams a Gemini model's reasoning summaries and text as they come but
 * a tool call only once it is completely written, and it drops an answer that
 * stays silent for about 5 minutes (measured December 20, 2026; some silent
 * answers instead stayed open for over 20 minutes). A tool call that writes a
 * long file at high effort can take longer, so its answer never arrives, however
 * often Antigravity sends it again. Before Copilot's limit, the request is
 * aborted with `CopilotAnswerStalled` and `onStall` called, so the session can
 * be told and continue differently. The limit covers the wait for headers too.
 */
export async function stopWhenSilent(
  send: (signal: AbortSignal) => Promise<Response>,
  signal: AbortSignal,
  options: { onStall: () => void; limitMs?: number },
): Promise<Response> {
  const limitMs = options.limitMs ?? COPILOT_SILENCE_LIMIT_MS;
  const stall = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => clearTimeout(timer);
  const restart = () => {
    stop();
    timer = setTimeout(() => {
      options.onStall();
      stall.abort(new CopilotAnswerStalled(limitMs));
    }, limitMs);
  };
  signal.addEventListener("abort", stop, { once: true });
  restart();
  let response: Response;
  try {
    response = await send(AbortSignal.any([signal, stall.signal]));
  } catch (err) {
    stop();
    throw err;
  }
  if (!response.body) {
    stop();
    return response;
  }
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          stop();
          controller.close();
        } else {
          restart();
          controller.enqueue(value);
        }
      } catch (err) {
        stop();
        controller.error(err);
      }
    },
    cancel(reason) {
      stop();
      return reader.cancel(reason);
    },
  });
  return new Response(body, { status: response.status, headers: response.headers });
}

/** A failed model request Copilot answered after the gateway had already sent Antigravity its headers. */
export class LateCopilotFailure extends Error {
  constructor(
    message: string,
    /** Copilot's HTTP status, or null when no answer came. */
    readonly status: number | null,
  ) {
    super(message);
  }
}

/** How long a streamed request may wait for Copilot before the gateway answers Antigravity itself. */
const HEADER_DEADLINE_MS = 15_000;
const KEEP_ALIVE_MS = 15_000;
const KEEP_ALIVE = new TextEncoder().encode(": waiting for the model\n\n");

/**
 * Copilot's streamed answer for Antigravity, which never runs into agy's wait
 * for response headers. agy drops a request with no headers after 60 s and
 * retries it from scratch, while Copilot can take longer than that to start a
 * long, high-effort answer; every such request was thrown away and retried until
 * agy gave up. So when Copilot has not answered within 15 s, the gateway answers
 * 200 with an event stream at once, kept alive with SSE comments until Copilot's
 * stream starts. A failure after that (an error status, no answer) breaks the
 * stream with a `LateCopilotFailure`: agy retries a broken stream like a failed
 * request, with its usual backoff, while an error event in the stream made it
 * re-send at once without counting attempts. Fast answers, errors included,
 * pass through unchanged.
 */
export async function answerWithinHeaderTimeout(
  pending: Promise<Response>,
  options: { deadlineMs?: number; keepAliveMs?: number; onHeld?: () => void } = {},
): Promise<Response> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), options.deadlineMs ?? HEADER_DEADLINE_MS);
  });
  const early = await Promise.race([pending, deadline]).finally(() => clearTimeout(timer));
  if (early) return early;
  options.onHeld?.();

  let keepAlive: ReturnType<typeof setInterval> | undefined;
  let upstream: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(KEEP_ALIVE);
      keepAlive = setInterval(() => controller.enqueue(KEEP_ALIVE), options.keepAliveMs ?? KEEP_ALIVE_MS);
    },
    async pull(controller) {
      if (!upstream) {
        const response = await pending.catch(
          (err) => new LateCopilotFailure(err instanceof Error ? err.message : String(err), null),
        );
        clearInterval(keepAlive);
        if (response instanceof LateCopilotFailure) throw response;
        if (!response.ok || !response.body) {
          const text = await response.text().catch(() => "");
          throw new LateCopilotFailure(`Copilot answered ${response.status}: ${text.slice(0, 500)}`, response.status);
        }
        upstream = response.body.getReader();
      }
      const { done, value } = await upstream.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel(reason) {
      clearInterval(keepAlive);
      // The request's abort signal also stops Copilot's answer; this releases one already started.
      if (upstream) return upstream.cancel(reason);
      pending.then((response) => response.body?.cancel(reason)).catch(() => {});
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

/** For tests: forget the cached token and model list. */
export function resetAntigravityGatewayCachesForTest(): void {
  cachedToken = null;
  cachedModels = null;
  tokenRequest = null;
  modelsRequest = null;
}
