import { afterAll, describe, expect, it, vi } from "vitest";

// A cold Chrome start can take seconds on a busy machine (as on CI runners). Here the start is
// slowed by delaying the creation of Chrome's profile folder, which happens before Chrome is spawned,
// so Chrome itself starts normally afterwards. A Chrome slow to open its DevTools port is simulated
// by reading its DevToolsActivePort file as empty until portDelayMs after the profile was made.
const slowStart = vi.hoisted(() => ({ delayMs: 0, portDelayMs: 0, profileMadeAt: 0 }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    mkdtemp: (async (prefix: string) => {
      if (prefix.includes("takode-visual-chrome-")) {
        await new Promise((resolve) => setTimeout(resolve, slowStart.delayMs));
        slowStart.profileMadeAt = Date.now();
      }
      return actual.mkdtemp(prefix);
    }) as typeof actual.mkdtemp,
    readFile: (async (...args: Parameters<typeof actual.readFile>) => {
      const path = String(args[0]);
      if (path.endsWith("DevToolsActivePort") && Date.now() - slowStart.profileMadeAt < slowStart.portDelayMs)
        return "";
      return actual.readFile(...args);
    }) as typeof actual.readFile,
  };
});

const { findChrome, VisualRenderer } = await import("./visual-renderer.js");
const chrome = await findChrome().catch(() => null);

describe.skipIf(!chrome)("VisualRenderer cold start", () => {
  const settleBudgetMs = 2500;
  const renderer = new VisualRenderer({ assetBase: "http://127.0.0.1:9", settleBudgetMs, memoryLimitMb: 1200 });
  afterAll(() => renderer.close());

  // The start alone outlasts a render's whole limit (its settle budget plus 8 s of slack), yet the
  // visual itself is fine, so it must render instead of being reported (and cached) as a timeout.
  it("does not count Chrome's start against the first visual's time limit", async () => {
    slowStart.delayMs = settleBudgetMs + 8000 + 500;
    const result = await renderer.render({
      source: 'alt: One box.\n---\n<div class="tk-box">A</div>',
      width: 400,
      theme: "dark",
      snapshot: true,
    });
    expect(result.status).toBe("ok");
    expect(result.snapshotHtml).toContain("tk-box");
  }, 45_000);

  // On a loaded CI runner Chrome itself took over 10 s to open its DevTools port, and the renderer
  // gave up after a fixed 10 s although its start budget is 30 s. Here the port file reads as empty
  // for 11 s after the profile is made; the first render must still succeed.
  it("waits for a Chrome that is slow to open its DevTools port", async () => {
    slowStart.delayMs = 0;
    slowStart.portDelayMs = 11_000;
    const slowPortRenderer = new VisualRenderer({
      assetBase: "http://127.0.0.1:9",
      settleBudgetMs,
      memoryLimitMb: 1200,
    });
    try {
      const result = await slowPortRenderer.render({
        source: 'alt: One box.\n---\n<div class="tk-box">B</div>',
        width: 400,
        theme: "dark",
        snapshot: true,
      });
      expect(result.status).toBe("ok");
      expect(result.snapshotHtml).toContain("tk-box");
    } finally {
      slowStart.portDelayMs = 0;
      await slowPortRenderer.close();
    }
  }, 45_000);
});
