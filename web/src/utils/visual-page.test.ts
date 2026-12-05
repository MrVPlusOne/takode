// @vitest-environment jsdom
import { Blob as NodeBlob } from "node:buffer";
import { afterEach, describe, expect, it } from "vitest";
import { createVisualRoutes } from "../../server/routes/visuals.js";
import type { VisualRenderer } from "../../server/visual-renderer.js";
import { visualPageUrl } from "./visual-page.js";

/**
 * Runs the server's `/visual-page` shell script against a URL's fragment, as a browser tab
 * would, and returns the document it writes in place of itself.
 */
async function openInShell(url: string): Promise<string> {
  const response = await createVisualRoutes({ renderer: {} as VisualRenderer }).request(
    "https://takode.example/visual-page",
  );
  const script = /<script>([\s\S]*)<\/script>/.exec(await response.text())![1]!;
  return new Promise((resolve, reject) => {
    const fakeDocument = {
      open: () => undefined,
      write: (html: string) => resolve(html),
      close: () => undefined,
      body: {
        set textContent(message: string) {
          reject(new Error(message));
        },
      },
    };
    // jsdom's Blob has no stream(); a browser's does, like Node's.
    new Function("location", "document", "Blob", script)({ hash: new URL(url).hash }, fakeDocument, NodeBlob);
  });
}

describe("visualPageUrl", () => {
  afterEach(() => {
    delete (navigator as Navigator & { standalone?: boolean }).standalone;
  });

  it("carries the whole visual document in the fragment, which the page shell writes out", async () => {
    // Round trip through the real shell: what the browser encodes is exactly what the tab shows,
    // as a page with a title bar and a way back, under the same content policy as a frame.
    const url = await visualPageUrl(
      { title: "Bug 1, step by step", html: '<svg id="race"></svg><script>step(1)</script>', external: [] },
      "dark",
    );
    expect(url.startsWith(`${location.origin}/visual-page#`)).toBe(true);
    const doc = await openInShell(url);
    expect(doc).toContain('<html class="dark" data-tk-mode="live">');
    expect(doc).toContain('<svg id="race"></svg><script>step(1)</script>');
    expect(doc).toContain("<b>Bug 1, step by step</b>");
    expect(doc).toContain(">Back to Takode</button>");
    expect(doc).toContain('http-equiv="Content-Security-Policy"');
  });

  it("hands the page to Safari from the iPhone Home Screen app, saying how to get back", async () => {
    // The Home Screen app would open a page of its own origin inside itself, in its process.
    (navigator as Navigator & { standalone?: boolean }).standalone = true;
    const url = await visualPageUrl({ title: "T", html: "<div></div>" }, "light");
    expect(url.startsWith(`x-safari-${location.origin}/visual-page#`)).toBe(true);
    const doc = await openInShell(url.slice("x-safari-".length));
    expect(doc).toContain("Tap ◀ Takode at the top left to go back.");
    expect(doc).not.toContain("Back to Takode</button>");
  });
});
