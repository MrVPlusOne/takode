// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readSessionDraftWriteRequest, type SessionDraftsState } from "../shared/session-drafts.js";
import { applySessionDraftWrite } from "../server/bridge/session-drafts-controller.js";
import type { SessionNotification } from "../server/session-types.js";

// Draft sync between the user's browsers. "This tab" is the real store plus the
// real draft sync; the server is the real draft controller behind a mocked API;
// "another browser" writes to that server with its own client ID, and its
// broadcasts reach this tab the way the WebSocket handler delivers them.

const server = vi.hoisted(() => ({
  session: {
    id: "s1",
    notifications: [] as SessionNotification[],
    drafts: undefined as SessionDraftsState | undefined,
  },
  broadcasts: [] as Array<{ type: string; change: any }>,
  writes: [] as Array<{ sessionId: string; request: any; options: any }>,
  offline: false,
}));

vi.mock("./api/session-drafts.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api/session-drafts.js")>();
  return {
    ...actual,
    writeSessionDraft: vi.fn(async (sessionId: string, request: any, options: any = {}) => {
      server.writes.push({ sessionId, request, options });
      if (server.offline) throw new Error("offline");
      // Validated as the route validates it (a 400 there).
      const parsed = readSessionDraftWriteRequest(JSON.parse(JSON.stringify(request)));
      if ("error" in parsed) throw new actual.DraftWriteRejectedError(parsed.error);
      const result = applySessionDraftWrite(server.session, parsed, {
        broadcastToBrowsers: (_session, message) => server.broadcasts.push(message as any),
        persistSession: () => {},
      });
      if (!result.ok) throw new actual.DraftWriteRejectedError(result.error);
      return result.change;
    }),
  };
});

import { useStore } from "./store.js";
import { homeComposerDraftKey, sideComposerDraftKey } from "./draft-sync-bridge.js";
import {
  markGuidedReviewSent,
  setGuidedReviewAnswer,
  setGuidedReviewMessage,
  useGuidedReviewState,
} from "./guided-review-state.js";
import {
  DRAFT_SYNC_DELAY_MS,
  applyRemoteDraftChange,
  applySessionDraftsSnapshot,
  flushPendingDrafts,
  getDraftSyncClientId,
  resetDraftSyncForTests,
} from "./draft-sync.js";

const OTHER_BROWSER = "other-browser";

function needsInput(id: string, done = false): SessionNotification {
  return { id, category: "needs-input", summary: "Pick one", timestamp: 1, messageId: null, done };
}

/** Another browser writes a draft; the server broadcasts it and this tab receives it. */
function writeFromOtherBrowser(write: any) {
  const result = applySessionDraftWrite(
    server.session,
    { clientId: OTHER_BROWSER, write },
    { broadcastToBrowsers: (_s, message) => server.broadcasts.push(message as any), persistSession: () => {} },
  );
  if (!result.ok) throw new Error(result.error);
  applyRemoteDraftChange("s1", result.change);
  return result.change;
}

/** A page reload: the tab's memory is gone and the next subscribe delivers the server's drafts. */
function reload() {
  resetDraftSyncForTests();
  useStore.getState().reset();
  applySessionDraftsSnapshot("s1", server.session.drafts);
}

async function settle(ms = DRAFT_SYNC_DELAY_MS) {
  await vi.advanceTimersByTimeAsync(ms);
}

beforeEach(() => {
  vi.useFakeTimers();
  server.session = { id: "s1", notifications: [needsInput("n-1")], drafts: undefined };
  server.broadcasts = [];
  server.writes = [];
  server.offline = false;
  resetDraftSyncForTests();
  useStore.getState().reset();
  useGuidedReviewState.setState({ open: null, drafts: {}, reviewSessions: {} });
  localStorage.clear();
});

afterEach(() => {
  resetDraftSyncForTests();
  vi.useRealTimers();
});

describe("composer draft sync", () => {
  it("saves a draft after a pause in typing, so it survives a reload and shows in another browser", async () => {
    useStore.getState().setComposerDraft("s1", { text: "Started on desktop", images: [] });
    expect(server.writes).toHaveLength(0);

    await settle();

    expect(server.session.drafts?.composer?.draft).toEqual({ text: "Started on desktop" });
    expect(server.writes[0]?.request.clientId).toBe(getDraftSyncClientId());
    reload();
    expect(useStore.getState().composerDrafts.get("s1")?.text).toBe("Started on desktop");
  });

  it("sends steady typing at a bounded rate rather than per keystroke", async () => {
    // 30 keystrokes, 50 ms apart: 1.5 s of continuous typing.
    for (let i = 1; i <= 30; i++) {
      useStore.getState().setComposerDraft("s1", { text: "x".repeat(i), images: [] });
      await vi.advanceTimersByTimeAsync(50);
    }
    await settle();

    expect(server.writes.length).toBeLessThanOrEqual(3);
    expect(server.session.drafts?.composer?.draft.text).toBe("x".repeat(30));
  });

  it("does not send images that are still uploading, and keeps them when another browser's draft arrives", async () => {
    useStore.getState().setComposerDraft("s1", { text: "hi", images: [] });
    await settle();
    const image = { id: "img", name: "a.png", mediaType: "image/png", base64: "AAAA", status: "uploading" as const };
    useStore.getState().setComposerDraft("s1", { text: "hi", images: [image] });
    await settle();
    expect(server.writes).toHaveLength(1);

    writeFromOtherBrowser({ kind: "composer", draft: { text: "hi from phone" } });

    expect(useStore.getState().composerDrafts.get("s1")).toMatchObject({ text: "hi from phone", images: [image] });
  });

  it("shares an uploaded image by its server reference, with the agent path set by the server", async () => {
    const imageId = "1791000000000-7-a1b2c3";
    const uploaded = {
      id: "local-img",
      name: "desk.png",
      mediaType: "image/png",
      base64: "AAAA",
      status: "ready" as const,
      prepared: { imageRef: { imageId, media_type: "image/png" }, path: "/browser/claimed/path.png" },
    };
    useStore.getState().setComposerDraft("s1", { text: "look", images: [uploaded] });
    await settle();

    const syncedImage = server.session.drafts?.composer?.draft.images?.[0];
    expect(syncedImage?.imageRef).toEqual({ imageId, media_type: "image/png" });
    // The browser's path is replaced by the one image preparation derives.
    expect(syncedImage?.path).toMatch(new RegExp(`/s1/${imageId}\\.`));
    expect(syncedImage?.path).not.toBe("/browser/claimed/path.png");

    // Another device (simulated by a reload) gets the image as ready to send, without local bytes.
    reload();
    expect(useStore.getState().composerDrafts.get("s1")?.images).toEqual([
      {
        id: `synced-${imageId}`,
        name: "desk.png",
        mediaType: "image/png",
        base64: "",
        status: "ready",
        prepared: { imageRef: { imageId, media_type: "image/png" }, path: syncedImage?.path },
      },
    ]);
  });

  it("removes an image everywhere when another browser removes it, keeping this tab's own copy otherwise", async () => {
    const imageId = "1791000000000-8-d4e5f6";
    const ref = { imageId, media_type: "image/png" };
    const local = {
      id: "local-img",
      name: "desk.png",
      mediaType: "image/png",
      base64: "AAAA",
      status: "ready" as const,
      prepared: { imageRef: ref, path: "/p.png" },
    };
    useStore.getState().setComposerDraft("s1", { text: "two images", images: [local] });
    await settle();

    // The phone adds a second image: this tab keeps its own copy (with local bytes) and gains the new one.
    const phoneImage = {
      imageRef: { imageId: "1791000000000-9-0a0b0c", media_type: "image/jpeg" },
      name: "phone.jpg",
      path: "",
    };
    writeFromOtherBrowser({
      kind: "composer",
      draft: { text: "two images", images: [{ imageRef: ref, name: "desk.png", path: "" }, phoneImage] },
    });
    expect(
      useStore
        .getState()
        .composerDrafts.get("s1")
        ?.images.map((image) => image.id),
    ).toEqual(["local-img", "synced-1791000000000-9-0a0b0c"]);

    // The phone removes the desktop image: it disappears here too.
    writeFromOtherBrowser({ kind: "composer", draft: { text: "two images", images: [phoneImage] } });
    expect(
      useStore
        .getState()
        .composerDrafts.get("s1")
        ?.images.map((image) => image.id),
    ).toEqual(["synced-1791000000000-9-0a0b0c"]);
  });

  it("clears synced images everywhere when the message is sent", async () => {
    const image = {
      id: "local-img",
      name: "desk.png",
      mediaType: "image/png",
      base64: "AAAA",
      status: "ready" as const,
      prepared: { imageRef: { imageId: "1791000000000-3-abcdef", media_type: "image/png" }, path: "/p.png" },
    };
    useStore.getState().setComposerDraft("s1", { text: "", images: [image] });
    await settle();
    expect(server.session.drafts?.composer?.draft.images).toHaveLength(1);

    useStore.getState().clearComposerDraft("s1");
    await vi.advanceTimersByTimeAsync(0);

    expect(server.session.drafts?.composer).toBeUndefined();
  });

  it("clears the draft everywhere at once when the message is sent", async () => {
    useStore.getState().setComposerDraft("s1", { text: "about to send", images: [] });
    await settle();

    useStore.getState().clearComposerDraft("s1");
    await vi.advanceTimersByTimeAsync(0);

    expect(server.session.drafts?.composer).toBeUndefined();
    expect(server.broadcasts.at(-1)?.change).toMatchObject({ kind: "composer", draft: null });
  });

  it("shows another browser's edits live and ignores echoes of its own writes", async () => {
    writeFromOtherBrowser({ kind: "composer", draft: { text: "typed on the phone" } });
    expect(useStore.getState().composerDrafts.get("s1")?.text).toBe("typed on the phone");

    useStore.getState().setComposerDraft("s1", { text: "typed on the phone, then desktop", images: [] });
    await settle();
    // The server echoes this tab's own write; it must not disturb the tab.
    useStore.getState().setComposerDraft("s1", { text: "typed on the phone, then desktop, more", images: [] });
    applyRemoteDraftChange("s1", server.broadcasts.at(-1)!.change);
    expect(useStore.getState().composerDrafts.get("s1")?.text).toBe("typed on the phone, then desktop, more");
  });

  it("keeps this tab's unsent edit over a concurrent change, then the last write the server receives wins", async () => {
    useStore.getState().setComposerDraft("s1", { text: "desktop edit", images: [] });
    // The phone's change arrives while the desktop edit is still waiting to be sent.
    writeFromOtherBrowser({ kind: "composer", draft: { text: "phone edit" } });
    expect(useStore.getState().composerDrafts.get("s1")?.text).toBe("desktop edit");

    await settle();

    // The desktop write reached the server last, so it wins everywhere.
    expect(server.session.drafts?.composer?.draft.text).toBe("desktop edit");
    expect(useStore.getState().composerDrafts.get("s1")?.text).toBe("desktop edit");
  });

  it("adopts a concurrent change the server received after this tab's write", async () => {
    useStore.getState().setComposerDraft("s1", { text: "desktop edit", images: [] });
    await vi.advanceTimersByTimeAsync(DRAFT_SYNC_DELAY_MS - 1);
    // Hold the desktop write in flight, let the phone write land after it, then finish.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const api = await import("./api/session-drafts.js");
    const original = vi.mocked(api.writeSessionDraft).getMockImplementation()!;
    vi.mocked(api.writeSessionDraft).mockImplementationOnce(async (...args) => {
      const change = await original(...args);
      await gate;
      return change;
    });
    await vi.advanceTimersByTimeAsync(1);
    writeFromOtherBrowser({ kind: "composer", draft: { text: "phone edit, later" } });
    expect(useStore.getState().composerDrafts.get("s1")?.text).toBe("desktop edit");

    release();
    await vi.advanceTimersByTimeAsync(0);

    expect(useStore.getState().composerDrafts.get("s1")?.text).toBe("phone edit, later");
  });

  it("retries while offline and keeps the local draft over the snapshot on reconnect", async () => {
    server.offline = true;
    useStore.getState().setComposerDraft("s1", { text: "written offline", images: [] });
    await settle();
    expect(server.session.drafts).toBeUndefined();

    // Reconnect delivers a snapshot without the draft; the unsent local edit stays.
    applySessionDraftsSnapshot("s1", server.session.drafts);
    expect(useStore.getState().composerDrafts.get("s1")?.text).toBe("written offline");

    server.offline = false;
    await settle(5000);
    expect(server.session.drafts?.composer?.draft.text).toBe("written offline");
  });

  it("flushes pending drafts with keepalive when the page is hidden", async () => {
    useStore.getState().setComposerDraft("s1", { text: "switching apps", images: [] });

    flushPendingDrafts({ keepalive: true });
    await vi.advanceTimersByTimeAsync(0);

    expect(server.writes[0]?.options).toEqual({ keepalive: true });
    expect(server.session.drafts?.composer?.draft.text).toBe("switching apps");
  });

  it("moves report comments the previous build saved in this browser into the synced draft", async () => {
    localStorage.setItem("cc-server-id", "server-one");
    const reportSource = {
      sessionId: "worker",
      reportId: "report-fixture",
      sourcePath: "/tmp/report.md",
      sha256: "a".repeat(64),
      responsibleWorkerId: "worker",
    };
    localStorage.setItem(
      "server-one:report-comment-draft:s1",
      JSON.stringify({
        text: "Follow up",
        reportRecipientSessionId: "worker",
        annotations: [{ id: "c1", selectedText: "one hour", comment: "Why?", reportSource }],
      }),
    );

    applySessionDraftsSnapshot("s1", undefined);
    await settle();

    expect(localStorage.getItem("server-one:report-comment-draft:s1")).toBeNull();
    expect(server.session.drafts?.composer?.draft).toMatchObject({
      text: "Follow up",
      annotations: [expect.objectContaining({ id: "c1" })],
    });
    // The old build's recipient choice is retired: comments go to the session showing the report.
    expect(server.session.drafts?.composer?.draft).not.toHaveProperty("reportRecipientSessionId");
  });
});

describe("side column draft sync", () => {
  // A leader's side column has a message box per conversation, plus one for the side chat not
  // started yet; each keeps its own draft, shared like the main box's and apart from it.
  const side = (place: string) => sideComposerDraftKey("s1", place);

  it("shares each side message box's draft apart from the main one, across browsers and reloads", async () => {
    useStore.getState().setComposerDraft("s1", { text: "main box", images: [] });
    useStore.getState().setComposerDraft(side("q-7"), { text: "beside q-7", images: [] });
    await settle();

    expect(server.session.drafts?.composer?.draft).toEqual({ text: "main box" });
    expect(server.session.drafts?.sideComposers).toEqual({
      "q-7": expect.objectContaining({ draft: { text: "beside q-7" } }),
    });
    reload();
    expect(useStore.getState().composerDrafts.get(side("q-7"))?.text).toBe("beside q-7");
    expect(useStore.getState().composerDrafts.get("s1")?.text).toBe("main box");

    // The phone starts typing a new side chat; it shows here live, in this column's new side chat.
    writeFromOtherBrowser({ kind: "side-composer", place: "new", draft: { text: "a question on the side" } });
    expect(useStore.getState().composerDrafts.get(side("new"))?.text).toBe("a question on the side");
  });

  it("clears a side draft everywhere when its message is sent, and drops ones sent elsewhere on reconnect", async () => {
    useStore.getState().setComposerDraft(side("topic:aaaa0001"), { text: "sending this", images: [] });
    useStore.getState().setComposerDraft(side("q-7"), { text: "sent from the phone later", images: [] });
    await settle();
    useStore.getState().clearComposerDraft(side("topic:aaaa0001"));
    await vi.advanceTimersByTimeAsync(0);
    expect(server.session.drafts?.sideComposers).not.toHaveProperty("topic:aaaa0001");

    // The phone sends the q-7 side message while this tab is away; the next subscribe drops it here.
    applySessionDraftWrite(
      server.session,
      { clientId: OTHER_BROWSER, write: { kind: "side-composer", place: "q-7", draft: null } },
      { broadcastToBrowsers: () => {}, persistSession: () => {} },
    );
    applySessionDraftsSnapshot("s1", server.session.drafts);
    expect(useStore.getState().composerDrafts.has(side("q-7"))).toBe(false);
  });

  it("keeps the drafts of message boxes that start a new thread across reconnects and reloads", async () => {
    // Regression: the server refused the Home box's place and the unstarted artifact chat's place,
    // so the next subscribe (an iPhone app switch reconnects) took their drafts for sent elsewhere
    // and erased them, images included.
    const home = homeComposerDraftKey("s1");
    const artifactChat = side("artifact:0f1e2d3c-4b5a-4968-8776-655443322110");
    const image = {
      id: "local-img",
      name: "copied.png",
      mediaType: "image/png",
      base64: "AAAA",
      status: "ready" as const,
      prepared: { imageRef: { imageId: "1791000000000-5-c0ffee", media_type: "image/png" }, path: "/p.png" },
    };
    useStore.getState().setComposerDraft(home, { text: "first thing I copied", images: [image] });
    useStore.getState().setComposerDraft(artifactChat, { text: "a question on this report", images: [] });
    await settle();
    expect(Object.keys(server.session.drafts?.sideComposers ?? {}).sort()).toEqual([
      "artifact:0f1e2d3c-4b5a-4968-8776-655443322110",
      "home",
    ]);

    // Back from another app: the connection resubscribes and the server sends its drafts.
    applySessionDraftsSnapshot("s1", server.session.drafts);
    expect(useStore.getState().composerDrafts.get(home)?.text).toBe("first thing I copied");
    expect(useStore.getState().composerDrafts.get(home)?.images).toHaveLength(1);
    expect(useStore.getState().composerDrafts.get(artifactChat)?.text).toBe("a question on this report");

    reload();
    expect(useStore.getState().composerDrafts.get(home)?.text).toBe("first thing I copied");
    expect(useStore.getState().composerDrafts.get(home)?.images).toHaveLength(1);
    expect(useStore.getState().composerDrafts.get(artifactChat)?.text).toBe("a question on this report");
  });

  it("starts a draft over on the server even before this tab has loaded the session's drafts", async () => {
    // A new thread starts empty, also with a leader this tab is not subscribed to yet: the old
    // unsent draft is dropped on the server, and the subscribe that follows doesn't bring it back.
    applySessionDraftWrite(
      server.session,
      {
        clientId: OTHER_BROWSER,
        write: { kind: "side-composer", place: "new", draft: { text: "", annotations: [passage("old")] } },
      },
      { broadcastToBrowsers: () => {}, persistSession: () => {} },
    );
    const staleSnapshot = structuredClone(server.session.drafts);

    useStore.getState().replaceComposerDraft(side("new"), null);
    // The subscribe's snapshot, taken before the write, arrives while it is on its way.
    applySessionDraftsSnapshot("s1", staleSnapshot);
    await vi.advanceTimersByTimeAsync(0);

    expect(server.session.drafts?.sideComposers?.new).toBeUndefined();
    expect(useStore.getState().composerDrafts.has(side("new"))).toBe(false);

    // Starting over with a passage replaces the old draft the same way.
    applySessionDraftWrite(
      server.session,
      {
        clientId: OTHER_BROWSER,
        write: { kind: "side-composer", place: "new", draft: { text: "old text", annotations: [passage("old")] } },
      },
      { broadcastToBrowsers: () => {}, persistSession: () => {} },
    );
    resetDraftSyncForTests();
    useStore.getState().reset();
    useStore.getState().replaceComposerDraft(side("new"), { text: "", images: [], annotations: [passage("fresh")] });
    applySessionDraftsSnapshot("s1", server.session.drafts);
    await settle();
    expect(server.session.drafts?.sideComposers?.new?.draft).toEqual({ text: "", annotations: [passage("fresh")] });
    expect(useStore.getState().composerDrafts.get(side("new"))?.annotations).toEqual([passage("fresh")]);
  });
});

function passage(id: string) {
  return { id, selectedText: `passage ${id}`, comment: "" };
}

describe("needs-input draft sync", () => {
  it("shares answers across browsers and reloads", async () => {
    useStore.getState().setNeedsInputDraftAnswer("s1", "n-1", "0", "yes");
    await settle();

    reload();
    expect(useStore.getState().needsInputDrafts.get("s1")?.get("n-1")).toEqual({ "0": "yes" });

    writeFromOtherBrowser({ kind: "needs-input", notificationId: "n-1", answers: { "0": "yes", "1": "from phone" } });
    expect(useStore.getState().needsInputDrafts.get("s1")?.get("n-1")).toEqual({ "0": "yes", "1": "from phone" });
  });

  it("clears the draft on submit and drops drafts of prompts resolved elsewhere", async () => {
    server.session.notifications = [needsInput("n-1"), needsInput("n-2")];
    useStore.getState().setNeedsInputDraftAnswer("s1", "n-1", "0", "yes");
    useStore.getState().setNeedsInputDraftAnswer("s1", "n-2", "0", "maybe");
    await settle();

    useStore.getState().clearNeedsInputDraft("s1", "n-1");
    await vi.advanceTimersByTimeAsync(0);
    expect(server.session.drafts?.needsInput?.["n-1"]).toBeUndefined();

    // n-2 is answered on another device; this tab's next snapshot drops its copy.
    server.session.notifications = [needsInput("n-1", true), needsInput("n-2", true)];
    const { getSessionDraftsSnapshot } = await import("../server/bridge/session-drafts-controller.js");
    applySessionDraftsSnapshot("s1", getSessionDraftsSnapshot(server.session));
    expect(useStore.getState().needsInputDrafts.get("s1")).toBeUndefined();
  });
});

describe("guided review answer sync", () => {
  // A reload also clears this tab's review state; the snapshot brings the answers back.
  function reloadWithReviews() {
    useGuidedReviewState.setState({ drafts: {}, reviewSessions: {} });
    reload();
  }

  it("shares answers across browsers and reloads", async () => {
    setGuidedReviewAnswer("s1", "review-1", 0, "Cap at 2");
    await settle();

    reloadWithReviews();
    expect(useGuidedReviewState.getState().drafts["review-1"]).toEqual({ answers: { "0": "Cap at 2" } });

    writeFromOtherBrowser({
      kind: "guided-review",
      reviewId: "review-1",
      draft: { answers: { "0": "Cap at 2", "2": "Why?" } },
    });
    expect(useGuidedReviewState.getState().drafts["review-1"]?.answers).toEqual({ "0": "Cap at 2", "2": "Why?" });
  });

  it("shares the message about the whole review like the answers, even with no answer", async () => {
    // The message alone is a draft worth keeping; clearing it clears the draft.
    setGuidedReviewMessage("s1", "review-1", "Draft comments for me to post");
    await settle();
    reloadWithReviews();
    expect(useGuidedReviewState.getState().drafts["review-1"]).toEqual({
      answers: {},
      message: "Draft comments for me to post",
    });
    setGuidedReviewMessage("s1", "review-1", "");
    await settle();
    expect(server.session.drafts?.guidedReviews?.["review-1"]).toBeUndefined();
  });

  it("keeps answers a share moved to another session when their old session clears them", () => {
    // Sharing a review moves its unsent answers from the publishing worker ("s1") to the sharing
    // leader. The two changes come from different sessions in either order; the answers survive both.
    const moved = { revision: 5, clientId: "takode-server", updatedAt: 1 };
    applyRemoteDraftChange("leader", {
      kind: "guided-review",
      reviewId: "review-1",
      draft: { answers: { "0": "Keep" } },
      ...moved,
    });
    applyRemoteDraftChange("s1", { kind: "guided-review", reviewId: "review-1", draft: null, ...moved, revision: 6 });
    expect(useGuidedReviewState.getState().drafts["review-1"]).toEqual({ answers: { "0": "Keep" } });
    expect(useGuidedReviewState.getState().reviewSessions["review-1"]).toBe("leader");
  });

  it("marks a sent review everywhere and refuses changes to it afterwards", async () => {
    setGuidedReviewAnswer("s1", "review-1", 0, "Keep");
    setGuidedReviewMessage("s1", "review-1", "Make the changes");
    markGuidedReviewSent("s1", "review-1", 123);
    flushPendingDrafts();
    await vi.advanceTimersByTimeAsync(0);
    expect(server.session.drafts?.guidedReviews?.["review-1"]?.draft).toEqual({
      answers: { "0": "Keep" },
      message: "Make the changes",
      sentAt: 123,
    });

    // A stale browser cannot reopen it, and this tab no longer changes it locally either.
    expect(() =>
      writeFromOtherBrowser({ kind: "guided-review", reviewId: "review-1", draft: { answers: { "0": "Change" } } }),
    ).toThrow("These review answers were already sent.");
    setGuidedReviewAnswer("s1", "review-1", 0, "Change");
    expect(useGuidedReviewState.getState().drafts["review-1"]?.answers["0"]).toBe("Keep");

    reloadWithReviews();
    expect(useGuidedReviewState.getState().drafts["review-1"]?.sentAt).toBe(123);
  });
});
