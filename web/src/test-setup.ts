// Setup file for jsdom-based tests
// Polyfills that must be available before any module import
import { afterAll, afterEach, vi } from "vitest";
import { resetThumbnailLoadMemoryForTest } from "./utils/image-thumbnail-load-memory.js";

// Guard against fake-timer leaks across test files. Some tests intentionally
// switch to fake timers; this ensures each test always starts from real timers
// even if a prior assertion fails before cleanup runs.
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  // Remembered thumbnail loads would let one test's images skip another test's loading state.
  resetThumbnailLoadMemoryForTest();
});

// Work a test left running, such as a session save into a folder the test already removed, can log
// after the file's last test. Vitest sends each log to the main process and fails the whole run when
// the file closes while one is on its way ("Closing rpc while onUserConsoleLog was pending"), though
// every test passed. This hook runs last, after the file's own, and each file has a console of its own.
afterAll(() => {
  // The streams under the console, because the server's logger keeps console methods from before.
  const { _stdout, _stderr } = console as unknown as Record<"_stdout" | "_stderr", { write: () => boolean }>;
  for (const stream of [_stdout, _stderr]) stream.write = () => true;
});

if (typeof window !== "undefined") {
  // A browser cancels a page's timers when the page closes; jsdom here runs on Node's timers, which go
  // on after it. One that sets state then, such as a "Copied" label's, fails the whole run with
  // "window is not defined".
  const timers = new Set<ReturnType<typeof setTimeout>>();
  for (const name of ["setTimeout", "setInterval"] as const) {
    const start = globalThis[name] as unknown as (...args: unknown[]) => ReturnType<typeof setTimeout>;
    Object.assign(globalThis, {
      [name]: (...args: unknown[]) => {
        const timer = start(...args);
        timers.add(timer);
        return timer;
      },
    });
  }
  afterAll(() => timers.forEach((timer) => clearTimeout(timer)));

  // findBy* queries and waitFor give up after one second by default. Large components (the new
  // session modal, Playground sections) can take longer than that to render and query while
  // several test runs share the machine, so wait longer for the expected state; passing tests
  // finish as soon as it appears. Loaded only for jsdom files to keep node files light.
  const { configure } = await import("@testing-library/react");
  configure({ asyncUtilTimeout: 5_000 });

  // jsdom cannot edit a contenteditable element as a browser does, so tests that type into chat
  // inputs (fireEvent.change on their text box) use the plain textarea, which stays a supported
  // Message Box setting. The Markdown box has its own tests, which choose it explicitly.
  const { setUnchosenChatTextBoxModeForTest } = await import("./components/chat-text-box-mode.js");
  setUnchosenChatTextBoxModeForTest("plain");

  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });

  // jsdom doesn't implement Element.scrollTo — polyfill as a no-op so
  // components that call el.scrollTo() (e.g. MessageFeed auto-scroll) don't crash.
  if (typeof Element.prototype.scrollTo !== "function") {
    Element.prototype.scrollTo = function () {};
  }

  // Node.js 22+ ships native localStorage that requires --localstorage-file.
  // Vitest may provide an invalid path, leaving a broken global that shadows
  // jsdom's working implementation. Polyfill when getItem is missing.
  if (typeof globalThis.localStorage === "undefined" || typeof globalThis.localStorage.getItem !== "function") {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, String(value));
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => {
        store.clear();
      },
      get length() {
        return store.size;
      },
      key: (index: number) => [...store.keys()][index] ?? null,
    };
    Object.defineProperty(globalThis, "localStorage", {
      value: storage,
      writable: true,
      configurable: true,
    });
  }
}
