import type { ContentBlock } from "../session-types.js";

export interface ScreenFrame {
  id: string;
  label: string;
  timestamp: number;
  threadKey: string;
}

type Picture = ScreenFrame & { image: string };
type Session = { isGenerating: boolean; generationStartedAt: number | null };
type Watcher = (frame: ScreenFrame | null) => void;

// Keep one picture only while its turn is running. Neither the picture nor the
// subscribers belong in saved history, projections or the user's conversation.
const turns = new WeakMap<Session, { started: number; calls: Map<string, string>; picture: Picture | null }>();
const watchers = new WeakMap<Session, Set<Watcher>>();

export function currentPicture(session: Session): Picture | null {
  const turn = turns.get(session);
  return session.isGenerating && turn && turn.started === session.generationStartedAt ? turn.picture : null;
}

export function watchScreen(session: Session, watch: Watcher) {
  const set = watchers.get(session) ?? new Set<Watcher>();
  watchers.set(session, set);
  set.add(watch);
  watch(metadata(currentPicture(session)));
  return () => {
    set.delete(watch);
  };
}

function metadata(picture: Picture | null): ScreenFrame | null {
  if (!picture) return null;
  const { image, ...frame } = picture;
  return frame;
}

export function clearScreen(session: Session) {
  if (turns.delete(session)) watchers.get(session)?.forEach((watch) => watch(null));
}

/** Only Codex's computer-use tools produce these surfaces. An arbitrary image or shell result is never a screen. */
export function observeScreen(session: Session, blocks: ContentBlock[], threadKey: string, timestamp: number) {
  if (!session.isGenerating || session.generationStartedAt === null) return;
  let turn = turns.get(session);
  if (turn && turn.started !== session.generationStartedAt) {
    clearScreen(session);
    turn = undefined;
  }
  for (const block of blocks) {
    if (block.type === "tool_use" && /^mcp:(node_repl|cua_repl):js$/.test(block.name)) {
      if (!turn) {
        turn = { started: session.generationStartedAt, calls: new Map<string, string>(), picture: null };
        turns.set(session, turn);
      }
      // The leader can switch threads before the result comes back.
      turn.calls.set(block.id, threadKey);
    }
    if (block.type !== "tool_result" || !turn) continue;
    const sourceThread = turn.calls.get(block.tool_use_id);
    if (!turn.calls.delete(block.tool_use_id) || block.is_error || !sourceThread) continue;
    const result = readSurface(block.content);
    if (result === undefined) continue;
    turn.picture = result && { ...result, id: block.tool_use_id, timestamp, threadKey: sourceThread };
    const frame = metadata(turn.picture);
    watchers.get(session)?.forEach((watch) => watch(frame));
  }
}

// A browser action can carry a frame only in toolSurface. Native window
// captures instead return an MCP image alongside the app identity.
function readSurface(content: unknown) {
  if (typeof content !== "string" || !content.includes("codex/toolSurface")) return;
  let result;
  try {
    result = JSON.parse(content);
    // Some Codex versions wrap image-bearing MCP results in a single text block.
    const only = result?.content?.length === 1 ? result.content[0] : null;
    if (!result?._meta && only?.type === "text" && typeof only.text === "string") result = JSON.parse(only.text);
  } catch {
    // Text output may quote a metadata field without being an MCP result.
    return;
  }
  const surface = result?._meta?.["codex/toolSurface"];
  if (surface?.kind !== "browserUse" && surface?.kind !== "computerUse") return;
  if (surface.sessionEnded || surface.openTabIds?.length === 0) return null;
  const block = Array.isArray(result.content)
    ? result.content.findLast((item: { type?: string }) => item?.type === "image")
    : null;
  const image = surface.screenshot?.url ?? (block && `data:${block.mimeType};base64,${block.data}`);
  if (typeof image !== "string" || !/^data:image\/(jpeg|png|webp);base64,[a-zA-Z0-9+/]+=*$/.test(image)) return;
  if (surface.kind === "browserUse") return { label: surface.browserFamily === "chrome" ? "Chrome" : "Browser", image };
  const appId = surface.app?.appId;
  return { label: (typeof appId === "string" && appId.split(".").pop()) || "App", image };
}
