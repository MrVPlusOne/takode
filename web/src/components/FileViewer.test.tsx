// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "../store.js";

const mockReadFileLinkText = vi.fn();
const mockGetSettings = vi.fn();
const mockUseFileMachine = vi.fn();
const mockDownloadFileLink = vi.fn();
const mockSavesThroughShareSheet = vi.fn(() => false);

vi.mock("../api/file-link-actions.js", async () => {
  const actual = await vi.importActual<typeof import("../api/file-link-actions.js")>("../api/file-link-actions.js");
  return {
    ...actual,
    readFileLinkText: (...args: unknown[]) => mockReadFileLinkText(...args),
    downloadFileLink: (...args: unknown[]) => mockDownloadFileLink(...args),
    savesThroughShareSheet: () => mockSavesThroughShareSheet(),
    // Files in FILES exist; anything else is missing.
    resolveFileLinkAction: async ({ path }: { path: string }) => ({
      absolutePath: path,
      requestedPath: path,
      exists: path in FILES,
      isFile: path in FILES,
      isDirectory: false,
      isImage: false,
      size: SIZES[path] ?? FILES[path]?.length,
      modifiedAt: 7,
      canRevealInFinder: false,
      platform: "linux",
    }),
  };
});
vi.mock("../api.js", async () => {
  const actual = await vi.importActual<typeof import("../api.js")>("../api.js");
  return { ...actual, api: { ...actual.api, getSettings: (...args: unknown[]) => mockGetSettings(...args) } };
});
vi.mock("../remote-hosts.js", async () => {
  const actual = await vi.importActual<typeof import("../remote-hosts.js")>("../remote-hosts.js");
  return { ...actual, useFileMachine: (...args: unknown[]) => mockUseFileMachine(...args) };
});

import { FileViewerHost, closeFileViewers, openFileViewer } from "./FileViewer.js";
import { setUiLogSink } from "../utils/ui-log-sink.js";
import { closeSecondaryViewers, setSecondaryViewTarget } from "../utils/secondary-view.js";

const FILES: Record<string, string> = {
  "/reports/briefing.md": "# Briefing\n\nSee [the details](notes/details.md).",
  "/reports/notes/details.md": "# Details\n\nNothing else.",
  "/home/coder/run.py": "print('hi')",
  "/data/model.bin": "",
  "/media/clip.mp4": "",
  "/media/long.mp4": "",
  "/media/voice.m4a": "",
};

/** Sizes the resolver reports where a file's text stands in for much larger content. */
const SIZES: Record<string, number> = {
  "/data/model.bin": 200 * 1024 * 1024,
  "/media/long.mp4": 124 * 1024 * 1024,
};

function popstateOnce(): Promise<void> {
  return new Promise((resolve) => window.addEventListener("popstate", () => resolve(), { once: true }));
}

/**
 * The viewer shows a linked Markdown file inside Takode. These tests cover how it behaves as a
 * stack of sheets: links in a viewed file open the next file above it, resolved beside the file
 * and through the same session, and the phone's back gesture closes only the top one.
 */
describe("FileViewer", () => {
  beforeEach(() => {
    useStore.getState().reset();
    window.history.replaceState(null, "", "#/session/s1");
    mockReadFileLinkText.mockReset();
    mockDownloadFileLink.mockReset();
    mockSavesThroughShareSheet.mockReturnValue(false);
    mockGetSettings.mockResolvedValue({ editorConfig: { editor: "none" } });
    mockUseFileMachine.mockReturnValue({ name: "devbox", settings: { claudeBinary: "", codexBinary: "" } });
    act(() => closeFileViewers());
    mockReadFileLinkText.mockImplementation(async ({ path }: { path: string }) => {
      if (!(path in FILES)) throw new Error("File not found");
      return { absolutePath: path, content: FILES[path] };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("opens a link in a viewed file above it, and the back gesture closes only the top file", async () => {
    // StrictMode runs mount effects twice, as the development app does; a viewer must still stay open.
    render(
      <StrictMode>
        <FileViewerHost />
      </StrictMode>,
    );
    act(() => openFileViewer({ path: "/reports/briefing.md", isRelative: false, sessionId: "s1" }));

    const briefing = await screen.findByRole("dialog", { name: "briefing.md" });
    fireEvent.click(await within(briefing).findByRole("link", { name: "the details" }));

    // The relative link resolves beside the viewed file and is read through the same session.
    const details = await screen.findByRole("dialog", { name: "details.md" });
    expect(await within(details).findByRole("heading", { name: "Details" })).toBeTruthy();
    expect(mockReadFileLinkText).toHaveBeenLastCalledWith(
      { path: "/reports/notes/details.md", isRelative: false, sessionId: "s1" },
      expect.any(AbortSignal),
    );

    const popped = popstateOnce();
    act(() => window.history.back());
    await act(async () => popped);
    expect(screen.queryByRole("dialog", { name: "details.md" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "briefing.md" })).toBeTruthy();
    expect(window.location.hash).toBe("#/session/s1");

    const poppedAgain = popstateOnce();
    act(() => window.history.back());
    await act(async () => poppedAgain);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes the top file with Escape and leaves the one below open", async () => {
    render(<FileViewerHost />);
    act(() => {
      openFileViewer({ path: "/reports/briefing.md", isRelative: false });
      openFileViewer({ path: "/reports/notes/details.md", isRelative: false });
    });
    await screen.findByRole("dialog", { name: "details.md" });

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "details.md" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "briefing.md" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Close file" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows why a file cannot be opened", async () => {
    render(<FileViewerHost />);
    act(() => openFileViewer({ path: "/reports/missing.md", isRelative: false }));

    const viewer = await screen.findByRole("dialog", { name: "missing.md" });
    expect((await within(viewer).findByRole("alert")).textContent).toBe(
      "Cannot open this: Nothing at /reports/missing.md",
    );
    fireEvent.click(within(viewer).getByRole("button", { name: "Close file" }));
  });

  // Open in VS Code opens on the user's own computer, so it works for another machine's files only
  // over Remote-SSH. Until that machine is set up, the button is grayed out and its tooltip says why.
  it("grays out Open in VS Code for a machine that isn't set up, and opens over SSH once it is", async () => {
    mockGetSettings.mockResolvedValue({ editorConfig: { editor: "vscode-local" } });
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    const view = render(<FileViewerHost />);
    act(() => openFileViewer({ path: "/home/coder/run.py", isRelative: false, line: 1 }));

    const viewer = await screen.findByRole("dialog", { name: "run.py" });
    const button = await within(viewer).findByRole("button", { name: "Open in VS Code" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.parentElement?.getAttribute("title")).toContain("VS Code can't reach devbox yet");
    fireEvent.click(button);
    expect(openSpy).not.toHaveBeenCalled();

    mockUseFileMachine.mockReturnValue({
      name: "devbox",
      settings: { claudeBinary: "", codexBinary: "", editorAccess: "ssh", sshHost: "devbox" },
    });
    view.rerender(<FileViewerHost />);
    fireEvent.click(within(viewer).getByRole("button", { name: "Open in VS Code" }));
    expect(openSpy).toHaveBeenCalledWith(
      "vscode://vscode-remote/ssh-remote+devbox/home/coder/run.py:1:1",
      "_blank",
      "noopener,noreferrer",
    );
    openSpy.mockRestore();
  });

  // Download saves the viewed file to the browser's device, read through the linking session so a
  // remote host's file comes from that host. It has no size limit on a desktop.
  it("downloads the viewed file through its session, showing progress when the page fetches it", async () => {
    let finish = () => {};
    mockDownloadFileLink.mockImplementation((_target, options: { onProgress: (fraction: number) => void }) => {
      options.onProgress(0.426);
      return new Promise<void>((resolve) => (finish = resolve));
    });
    render(<FileViewerHost />);
    act(() => openFileViewer({ path: "/data/model.bin", isRelative: false, sessionId: "s1" }));
    const viewer = await screen.findByRole("dialog", { name: "model.bin" });
    fireEvent.click(await within(viewer).findByRole("button", { name: "Download" }));
    expect(mockDownloadFileLink.mock.calls[0]![0]).toEqual({
      path: "/data/model.bin",
      isRelative: false,
      sessionId: "s1",
      version: `${200 * 1024 * 1024}-7`,
      size: 200 * 1024 * 1024,
      remote: false,
    });
    expect(within(viewer).getByRole("status").textContent).toBe("Downloading 42%…");
    await act(async () => finish());
    expect(within(viewer).queryByRole("status")).toBeNull();
  });

  /** jsdom plays nothing, so what the browser does with a video is set per test. */
  const stubPlay = (play: () => Promise<void>) => vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(play);

  // A linked video or audio file plays in the viewer as it streams, at once, through the linking
  // session, from a link the browser may keep while the file is unchanged.
  it("plays videos and audio in place", async () => {
    const play = stubPlay(async () => {});
    render(<FileViewerHost />);
    act(() => openFileViewer({ path: "/media/clip.mp4", isRelative: false, sessionId: "s1" }));
    const viewer = await screen.findByRole("dialog", { name: "clip.mp4" });
    const video = await waitFor(() => {
      const element = viewer.querySelector("video");
      if (!element) throw new Error("no video yet");
      return element;
    });
    // The start just past zero is what makes Safari draw the first picture before playing.
    expect(video.getAttribute("src")).toBe(
      "/api/fs/file-link/media?path=%2Fmedia%2Fclip.mp4&isRelative=0&sessionId=s1&v=0-7#t=0.001",
    );
    expect(play).toHaveBeenCalledTimes(1);
    expect(video.hasAttribute("controls")).toBe(true);
    expect(video.hasAttribute("playsinline")).toBe(true);
    expect(mockReadFileLinkText).not.toHaveBeenCalled();

    act(() => openFileViewer({ path: "/media/voice.m4a", isRelative: false, sessionId: "s1" }));
    const audioViewer = await screen.findByRole("dialog", { name: "voice.m4a" });
    await waitFor(() => expect(audioViewer.querySelector("audio[controls]")).toBeTruthy());
    play.mockRestore();
  });

  // A dead player says why: what the server answers (the file's machine is offline), or that this
  // browser can't play the format. Trying again goes on where it stopped. The UI log gets the
  // browser's own error code, since a phone's refusal can't be seen from here.
  it("says why a video doesn't play, and tries again from where it stopped", async () => {
    const play = stubPlay(async () => {});
    const events: unknown[] = [];
    setUiLogSink((event) => events.push(event));
    const fetchMock = vi.fn(async () => new Response("The file is on devbox, which is offline.", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      render(<FileViewerHost />);
      act(() => openFileViewer({ path: "/media/clip.mp4", isRelative: false, sessionId: "s1" }));
      const viewer = await screen.findByRole("dialog", { name: "clip.mp4" });
      const video = await waitFor(() => viewer.querySelector("video") ?? Promise.reject(new Error("no video yet")));
      Object.defineProperty(video, "error", { value: { code: 2 } });
      video.currentTime = 12;
      fireEvent.error(video);
      expect((await within(viewer).findByRole("alert")).textContent).toContain("devbox, which is offline");
      expect(events).toEqual([expect.objectContaining({ k: "media", what: "failed", code: 2 })]);

      fireEvent.click(within(viewer).getByRole("button", { name: "Try again" }));
      const again = viewer.querySelector("video")!;
      expect(again.getAttribute("src")).toMatch(/#t=12$/);
      fetchMock.mockResolvedValue(new Response("0", { status: 206 }));
      fireEvent.error(again);
      expect((await within(viewer).findByRole("alert")).textContent).toContain("can't play this .mp4 file");
    } finally {
      setUiLogSink(null);
      vi.unstubAllGlobals();
      play.mockRestore();
    }
  });

  // On a phone, Save goes through the share sheet, whose Save Video puts the video in the camera
  // roll. A slow fetch outlasts the tap's permission to open the sheet; then one more tap does it.
  it("saves a video to Photos on a phone, asking for another tap after a slow fetch", async () => {
    const play = stubPlay(async () => {});
    const { ShareNeedsTapError } = await import("../api/file-link-actions.js");
    mockSavesThroughShareSheet.mockReturnValue(true);
    let fetched = () => {};
    mockDownloadFileLink
      .mockImplementationOnce((_target, options: { onProgress: (fraction: number) => void }) => {
        options.onProgress(0.5);
        return new Promise<void>((_, reject) => (fetched = () => reject(new ShareNeedsTapError())));
      })
      .mockResolvedValueOnce(undefined);
    render(<FileViewerHost />);
    act(() => openFileViewer({ path: "/media/clip.mp4", isRelative: false, sessionId: "s1" }));
    const viewer = await screen.findByRole("dialog", { name: "clip.mp4" });

    fireEvent.click(await within(viewer).findByRole("button", { name: "Save to Photos" }));
    expect(within(viewer).getByRole("button", { name: "Downloading 50%" }).getAttribute("aria-disabled")).toBe("true");
    await act(async () => fetched());
    fireEvent.click(await within(viewer).findByRole("button", { name: "Tap to save" }));
    await within(viewer).findByRole("button", { name: "Save to Photos" });
    expect(mockDownloadFileLink).toHaveBeenCalledTimes(2);
    expect(within(viewer).queryByRole("button", { name: "Download" })).toBeNull();

    // Closing the viewer stops a download on its way.
    mockDownloadFileLink.mockImplementationOnce(() => new Promise(() => {}));
    fireEvent.click(within(viewer).getByRole("button", { name: "Save to Photos" }));
    const { signal } = mockDownloadFileLink.mock.calls[2]![1] as { signal: AbortSignal };
    expect(signal.aborted).toBe(false);
    act(() => closeFileViewers());
    expect(signal.aborted).toBe(true);
    play.mockRestore();
  });

  // Going back to the conversation closes the side panel. The film goes on from there when it is
  // opened again, or beside the conversation in a window of its own.
  it("goes on where a film was left, and moves it to its own window", async () => {
    const play = stubPlay(async () => {});
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const film = { path: "/media/clip.mp4", isRelative: false, sessionId: "s1" };
    const shown = async () => {
      const viewer = await screen.findByRole("dialog", { name: "clip.mp4" });
      return waitFor(() => viewer.querySelector("video") ?? Promise.reject(new Error("no video yet")));
    };
    render(<FileViewerHost />);
    act(() => openFileViewer(film));
    const video = await shown();
    Object.defineProperty(video, "duration", { value: 704 });
    video.currentTime = 206;
    act(() => closeFileViewers());

    act(() => openFileViewer(film));
    expect((await shown()).getAttribute("src")).toMatch(/#t=206$/);
    fireEvent.click(screen.getByRole("button", { name: "Open in new window" }));
    expect(String(open.mock.calls[0]![0])).toContain("#/media?path=%2Fmedia%2Fclip.mp4&session=s1&v=0-7");
    // The panel closes, so the film doesn't play twice.
    expect(screen.queryByRole("dialog")).toBeNull();
    localStorage.clear();
    open.mockRestore();
    play.mockRestore();
  });

  // A phone has no windows, so the film floats over Takode (picture in picture). It stops when its
  // element leaves the page, so the viewer stays, out of sight, until the film is closed or sent back.
  it("floats a film over Takode on a phone, and comes back with it", async () => {
    const play = stubPlay(async () => {});
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("pointer: coarse") }));
    const setMode = function (this: HTMLVideoElement, mode: string) {
      Object.assign(this, { webkitPresentationMode: mode });
      this.dispatchEvent(new Event("webkitpresentationmodechanged"));
    };
    const safari = { webkitSupportsPresentationMode: () => true, webkitSetPresentationMode: setMode };
    Object.assign(HTMLVideoElement.prototype, safari);
    try {
      render(<FileViewerHost />);
      act(() => openFileViewer({ path: "/media/clip.mp4", isRelative: false, sessionId: "s1" }));
      const button = await screen.findByRole("button", { name: "Play over Takode" });
      const video = document.querySelector("video") as HTMLVideoElement & typeof safari;
      let paused = false;
      Object.defineProperty(video, "paused", { get: () => paused });
      fireEvent.click(button);
      const layer = screen.getByTestId("file-viewer-backdrop");
      expect(layer.hasAttribute("inert")).toBe(true);
      // Following a session link closes viewers, not the floating film.
      act(() => closeFileViewers());
      expect(document.querySelector("video")).toBe(video);

      // Sent back to Takode, it plays on in the viewer.
      act(() => video.webkitSetPresentationMode("inline"));
      expect(layer.hasAttribute("inert")).toBe(false);
      expect(document.querySelector("video")).toBe(video);

      // Closed while floating, which pauses it, the viewer goes too.
      fireEvent.click(screen.getByRole("button", { name: "Play over Takode" }));
      paused = true;
      act(() => video.webkitSetPresentationMode("inline"));
      expect(document.querySelector("video")).toBeNull();
    } finally {
      for (const name of Object.keys(safari)) Reflect.deleteProperty(HTMLVideoElement.prototype, name);
      vi.unstubAllGlobals();
      play.mockRestore();
    }
  });

  // The Home Screen app's share sheet never opens for a large film, so Safari downloads it: a link,
  // since only a tap may leave the app, to a page that needs no login.
  it("sends a large film to Safari from the iPhone's Home Screen app", async () => {
    const play = stubPlay(async () => {});
    mockSavesThroughShareSheet.mockReturnValue(true);
    Object.defineProperty(navigator, "standalone", { value: true, configurable: true });
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ path: "/file-save/token" }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      render(<FileViewerHost />);
      act(() => openFileViewer({ path: "/media/long.mp4", isRelative: false, sessionId: "s1" }));
      const viewer = await screen.findByRole("dialog", { name: "long.mp4" });
      const link = await within(viewer).findByRole("link", { name: "Save in Safari" });
      expect(link.getAttribute("href")).toBe(`x-safari-${location.origin}/file-save/token`);
      expect(fetchMock.mock.calls[0]).toEqual([
        "/api/fs/file-link/save-page?path=%2Fmedia%2Flong.mp4&isRelative=0&sessionId=s1",
        { method: "POST" },
      ]);
      expect(within(viewer).queryByRole("button", { name: /Save/ })).toBeNull();
      // iOS says nothing when it doesn't open the link, so the viewer does, with the plain link to paste.
      vi.useFakeTimers();
      link.addEventListener("click", (event) => event.preventDefault());
      fireEvent.click(link);
      expect(within(viewer).queryByRole("alert")).toBeNull();
      act(() => vi.advanceTimersByTime(2_000));
      vi.useRealTimers();
      expect(within(viewer).getByRole("alert").textContent).toContain("Safari did not open");
      expect(within(viewer).getByRole("button", { name: "Copy link" })).toBeTruthy();
      act(() => closeFileViewers());

      // A smaller one goes through the share sheet; when that fails, the viewer says so and offers Safari.
      mockDownloadFileLink.mockRejectedValueOnce(new Error("The phone's share sheet did not open (AbortError)"));
      act(() => openFileViewer({ path: "/media/clip.mp4", isRelative: false, sessionId: "s1" }));
      const small = await screen.findByRole("dialog", { name: "clip.mp4" });
      fireEvent.click(await within(small).findByRole("button", { name: "Save to Photos" }));
      const alert = await within(small).findByRole("alert");
      expect(alert.textContent).toContain("Not saved. The phone's share sheet did not open");
      expect(await within(alert).findByRole("link", { name: "Save in Safari" })).toBeTruthy();
      act(() => closeFileViewers());
    } finally {
      Reflect.deleteProperty(navigator, "standalone");
      vi.unstubAllGlobals();
      play.mockRestore();
    }
  });

  // A Markdown file has what report cards have: Download (the file itself, from its machine) and
  // exports made from the file as the viewer renders it, all in the Download button's menu.
  it("offers Download and the report exports for a Markdown file", async () => {
    const fetchMock = vi.fn(async () => new Response("%PDF-"));
    vi.stubGlobal("fetch", fetchMock);
    const createObjectURL = vi.fn(() => "blob:export");
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
    try {
      render(<FileViewerHost />);
      act(() => openFileViewer({ path: "/reports/briefing.md", isRelative: false, sessionId: "s1" }));
      const viewer = await screen.findByRole("dialog", { name: "briefing.md" });
      await within(viewer).findByRole("heading", { name: "Briefing" });

      fireEvent.click(within(viewer).getByRole("button", { name: "Download or export" }));
      for (const name of ["Export as PDF (.pdf)", "Export as image (.png)", "Export as web page (.html)"]) {
        expect(screen.getByRole("button", { name })).toBeTruthy();
      }
      fireEvent.click(screen.getByRole("button", { name: "Download (.md)" }));
      expect(mockDownloadFileLink.mock.calls[0]![0]).toMatchObject({ path: "/reports/briefing.md", sessionId: "s1" });

      fireEvent.click(within(viewer).getByRole("button", { name: "Download or export" }));
      fireEvent.click(screen.getByRole("button", { name: "Export as PDF (.pdf)" }));
      await waitFor(() => expect(createObjectURL).toHaveBeenCalled());
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe("/api/exports/document");
      const body = JSON.parse(String(init.body)) as { html: string; format: string };
      expect(body.format).toBe("pdf");
      expect(body.html).toContain("<title>briefing.md</title>");
      expect(body.html).toContain("the details");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // On wide screens the app registers a secondary view area floating over the app: files open
  // there, stacked, with no backdrop of their own, and the area can dismiss them all at once.
  it("opens files in the secondary view area when one is available", async () => {
    const area = document.createElement("div");
    document.body.appendChild(area);
    act(() => setSecondaryViewTarget(area));
    try {
      render(<FileViewerHost />);
      act(() => {
        openFileViewer({ path: "/reports/briefing.md", isRelative: false });
        openFileViewer({ path: "/reports/notes/details.md", isRelative: false });
      });
      const details = await screen.findByRole("dialog", { name: "details.md" });
      expect(area.contains(details)).toBe(true);
      expect(details.getAttribute("aria-modal")).toBeNull();

      act(() => closeSecondaryViewers());
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      act(() => setSecondaryViewTarget(null));
      area.remove();
    }
  });
});
