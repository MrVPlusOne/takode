import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HISTORY_WINDOW_SECTION_TURN_COUNT, HISTORY_WINDOW_VISIBLE_SECTION_COUNT } from "../shared/history-window.js";
import { CliLauncher } from "./cli-launcher.js";
import { SessionStore, type PersistedSession } from "./session-store.js";
import { WsBridge } from "./ws-bridge.js";

const ID = "damaged";

const HISTORY = [
  { type: "user_message", id: "m1", content: "hello", timestamp: 1000 },
  { type: "result", data: { type: "result", subtype: "success", uuid: "r1" } },
  { type: "user_message", id: "m2", content: "and more", timestamp: 2000 },
];

/**
 * An unarchived session whose saved history is damaged when Takode starts. One such session used to keep the
 * whole server from starting (newer format), or was shown cut short and saved over (older format).
 */
describe("a session whose history cannot be read", () => {
  let dir: string;
  let store: SessionStore;
  let bridge: WsBridge;
  let launcher: CliLauncher;
  let log: string;
  let whole: Buffer;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "unreadable-history-"));
    log = join(dir, `${ID}.history.jsonl`);
    await new SessionStore(dir).saveImmediate({
      id: ID,
      state: { session_id: ID, backend_type: "claude-sdk", cwd: "/test" },
      messageHistory: HISTORY,
      pendingMessages: ['{"type":"user_message","content":"waiting"}'],
      pendingPermissions: [],
      lastReadAt: 1500,
    } as unknown as PersistedSession);
    whole = await readFile(log);
    await writeFile(log, whole.subarray(0, 40));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});

    store = new SessionStore(dir);
    bridge = new WsBridge();
    bridge.store = store;
    launcher = new CliLauncher(3456);
    launcher.setStore(store);
    await bridge.restoreFromDisk();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  /** Open the session in a browser: the socket, with what it was sent so far. */
  async function open() {
    const send = vi.fn();
    const socket = { data: { kind: "browser", sessionId: ID }, send, close: vi.fn(), readyState: 1 } as never;
    bridge.handleBrowserOpen(socket, ID);
    await bridge.handleBrowserMessage(
      socket,
      JSON.stringify({
        type: "session_subscribe",
        last_seq: 0,
        history_window_section_turn_count: HISTORY_WINDOW_SECTION_TURN_COUNT,
        history_window_visible_section_count: HISTORY_WINDOW_VISIBLE_SECTION_COUNT,
      }),
    );
    const messages = () => send.mock.calls.map(([text]) => JSON.parse(text as string));
    return { socket, messages };
  }

  it("says so when it is opened, takes no input or process, and is never saved over", async () => {
    const saved = [await readFile(log), await readFile(join(dir, `${ID}.json`))];
    const { socket, messages } = await open();
    // Last, after a complete subscribe without messages: before that, a browser only shows that it is loading.
    expect(messages().find(({ type }) => type === "history_window_sync")?.messages ?? []).toEqual([]);
    const types = messages().map(({ type }) => type);
    expect(types.indexOf("error")).toBeGreaterThan(types.lastIndexOf("state_snapshot"));
    expect(types).toContain("state_snapshot");
    expect(messages().find(({ type }) => type === "error").message).toContain("could not read this session's history");

    await bridge.handleBrowserMessage(socket, JSON.stringify({ type: "user_message", content: "lost?" }));
    expect(messages().at(-1)).toMatchObject({
      type: "error",
      message: expect.stringMatching(/^Your message was not sent.*lost\?$/s),
    });
    expect(bridge.injectUserMessage(ID, "a timer")).toBe("dropped");
    expect(await launcher.relaunch(ID)).toEqual({ ok: false, error: expect.stringContaining("is incomplete") });
    const session = bridge.getSession(ID)!;
    expect(session.messageHistory).toEqual([]);
    bridge.persistSessionById(ID);
    await store.flushAll();
    expect([await readFile(log), await readFile(join(dir, `${ID}.json`))]).toEqual(saved);
  });

  // Not only its messages: everything else that was saved comes back too, for browsers that had it open already.
  it("works as before once it is opened with its history whole again", async () => {
    const early = await open();
    await writeFile(log, whole);
    const { messages } = await open();
    expect(messages().find(({ type }) => type === "history_window_sync").messages).toHaveLength(3);
    const session = bridge.getSession(ID)!;
    expect(session).toMatchObject({ searchDataOnly: false, messageHistory: HISTORY, lastReadAt: 1500 });
    expect(session.unreadableHistory).toBeUndefined();
    expect(session.pendingMessages).toHaveLength(1);
    expect(session.browserSockets.has(early.socket)).toBe(true);
    expect(store.unreadableHistory(ID)).toBeUndefined();

    expect(bridge.injectUserMessage(ID, "a timer")).not.toBe("dropped");
    await store.flushAll();
    const later = (await new SessionStore(dir).load(ID))!;
    expect(later.messageHistory.slice(0, 3)).toEqual(HISTORY);
    expect(JSON.stringify([later.messageHistory, later.pendingMessages])).toContain("a timer");
  });
});
