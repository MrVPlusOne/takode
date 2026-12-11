import { execFileSync } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";
import { findChrome, VisualRenderer } from "./visual-renderer.js";

// These drive a real headless Chrome; machines without one skip them.
const chrome = await findChrome().catch(() => null);

describe.skipIf(!chrome)("VisualRenderer with a real Chrome", () => {
  // No helper libraries are needed: the visuals below use the kit or plain scripts.
  const renderer = new VisualRenderer({ assetBase: "http://127.0.0.1:9", settleBudgetMs: 2500, memoryLimitMb: 1200 });
  afterAll(() => renderer.close());

  it("draws a kit visual and returns its script-free snapshot", async () => {
    const result = await renderer.render({
      source:
        'alt: Two boxes.\n---\n<div class="tk-flow"><div class="tk-box">A</div><div class="tk-box">B</div></div><script>document.body.dataset.ran = "1"</script>',
      width: 400,
      theme: "dark",
      snapshot: true,
    });
    expect(result.status).toBe("ok");
    expect(result.elementCount).toBeGreaterThanOrEqual(3);
    expect(result.contentWidth).toBeLessThanOrEqual(402);
    // The snapshot is what the script left behind, without the script.
    expect(result.snapshotHtml).toContain("tk-box");
    expect(result.snapshotHtml).not.toContain("<script");
  }, 30_000);

  // On a Mac, a Chrome that looks for the user's keychain (there is none under a test's
  // disposable HOME) pops up "Keychain Not Found" dialogs and can rewrite the login keychain.
  it("runs Chrome without the user's keychain or password store", async () => {
    await renderer.render({ source: "<p>x</p>", width: 400, theme: "dark" });
    // This renderer's Chrome, a child of this process: a Takode server on the same machine runs its own.
    const browser = execFileSync("ps", ["-A", "-o", "ppid=,args="], { encoding: "utf-8" })
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.startsWith(`${process.pid} `) && line.includes("--remote-debugging-port=0"));
    expect(browser).toContain("--use-mock-keychain");
    expect(browser).toContain("--password-store=basic");
  }, 30_000);

  it("finds fixed colours that don't suit the theme, and none in kit shapes", async () => {
    // A hand-styled pastel box glares on the dark theme, and fixed dark text (here also in
    // SVG) nearly vanishes on it. The same content in kit shapes follows either theme.
    const fixed =
      'alt: x\n---\n<div style="background:#f1f5f9;color:#0f172a">Lint</div>' +
      '<div style="background:color-mix(in srgb, #dcfce7 90%, transparent)">All pass</div>' +
      '<p style="color:#0f172a">dark text</p><svg viewBox="0 0 100 20"><text x="0" y="14" fill="#1e1b4b">svg text</text></svg>';
    const dark = await renderer.render({ source: fixed, width: 400, theme: "dark" });
    expect(dark.brightBoxes?.count).toBe(2);
    expect(dark.brightBoxes?.example).toBe('#f1f5f9 behind "Lint"');
    // Faint: the pastel box's theme-coloured (light) text, and both fixed dark texts.
    expect(dark.faintText?.count).toBe(3);
    expect(dark.faintText?.example).toMatch(/^#eeeeee on #[0-9a-f]{6} in "All pass"$/);
    // The light theme has no glare to report, and that dark text reads fine on it.
    const light = await renderer.render({ source: fixed, width: 400, theme: "light" });
    expect(light.brightBoxes?.count).toBe(0);
    expect(light.faintText?.count).toBe(0);

    const kit =
      'alt: x\n---\n<div class="tk-flow tk-down"><div class="tk-steps"><div class="tk-step"><b>Lint</b> <code>coqchk</code></div></div>' +
      '<div class="tk-grid"><div class="tk-box" data-tone="good">All pass</div><div class="tk-box" data-tone="warn">Slow</div></div></div>';
    for (const theme of ["dark", "light"] as const) {
      const result = await renderer.render({ source: kit, width: 400, theme });
      expect([result.brightBoxes?.count, result.faintText?.count]).toEqual([0, 0]);
    }
  }, 30_000);

  it("judges SVG text against the shape drawn behind it, and ignores small bright accents", async () => {
    // A light pastel band behind dark SVG text glares on the dark theme (the text itself reads
    // fine on it); a theme-coloured label on its own tinted pill, below the first screen, is fine;
    // a small bright badge is an accent, not a light box.
    const source =
      'alt: x\n---\n<svg viewBox="0 0 300 40" width="300"><rect width="300" height="40" fill="#f1f5f9"/><text x="10" y="25" fill="#0f172a">pastel band</text></svg>' +
      '<div style="height:1200px"></div><svg viewBox="0 0 300 80" width="300">' +
      '<rect width="200" height="30" rx="15" fill="color-mix(in srgb, var(--tk-good) 30%, var(--tk-card))"/><text x="10" y="20" fill="var(--tk-fg)">on a pill</text>' +
      '<circle cx="250" cy="20" r="12" fill="var(--tk-warn)"/><text x="250" y="25" text-anchor="middle" fill="var(--tk-bg)">1</text></svg>';
    const dark = await renderer.render({ source, width: 400, theme: "dark" });
    expect(dark.brightBoxes).toEqual({ count: 1, example: '#f1f5f9 behind "pastel band"' });
    expect(dark.faintText?.count).toBe(0);
  }, 30_000);

  it("makes prefers-color-scheme follow Takode's theme, in stylesheets and matchMedia", async () => {
    // Agents write natural HTML themed with the media query; the server's Chrome always reports
    // light, which made dark-theme stills and previews glare.
    const source =
      "alt: x\n---\n<style>p{background:#fff;color:#111}@media (prefers-color-scheme: dark){p{background:#222;color:#eee}}</style>" +
      "<p>themed</p><i id=\"mm\"></i><script>document.getElementById('mm').textContent = 'dark:' + matchMedia('(prefers-color-scheme: dark)').matches</script>";
    const dark = await renderer.render({ source, width: 400, theme: "dark", snapshot: true });
    expect(dark.brightBoxes?.count).toBe(0);
    expect(dark.snapshotHtml).toContain("dark:true");
    const light = await renderer.render({ source, width: 400, theme: "light", snapshot: true });
    expect(light.snapshotHtml).toContain("dark:false");
  }, 30_000);

  it("blocks loads from outside and reports them, so a visual can't depend on other sites", async () => {
    const result = await renderer.render({
      source:
        'alt: x\n---\n<img src="https://images.example/x.png"><script>fetch("https://data.example/a.json").catch(() => {})</script>',
      width: 400,
      theme: "dark",
    });
    expect(result.errors.join("\n")).toContain("Blocked https://images.example/x.png (img-src)");
    expect(result.errors.join("\n")).toContain("Blocked https://data.example/a.json (connect-src)");
  }, 30_000);

  it("numbers marks, writes their key once and shows a note on tap", async () => {
    // Two marks drawn on an SVG and one in HTML, each with its note. The kit numbers them in
    // order and writes the key under the drawing, so a still picture or an export carries every
    // note. A tap shows that mark's note (the visual's own load handler taps the second mark
    // after the kit has numbered it, and copies the popover's text into the page).
    const source =
      'alt: x\n---\n<div style="max-width:560px"><svg viewBox="0 0 200 60"><circle class="tk-mark" data-tone="bad" cx="30" cy="30" data-note="Script writes the files"/>' +
      '<circle class="tk-mark" cx="150" cy="30" data-note="Checker trusts them"/></svg><p>See <span class="tk-mark" data-note="Inline note"></span></p><p id="out"></p></div>' +
      "<script>addEventListener('load', function () { document.querySelectorAll('.tk-mark')[1].dispatchEvent(new MouseEvent('click', { bubbles: true })); document.getElementById('out').textContent = 'pop:' + document.querySelector('.tk-pop').textContent; });</script>";
    const result = await renderer.render({ source, width: 400, theme: "dark", snapshot: true });
    expect(result.status).toBe("ok");
    const still = result.snapshotHtml!;
    expect(still).toContain("pop:2. Checker trusts them");
    // The popover itself is left out of the still picture; the key is in it, inside the wrapper.
    expect(still).not.toContain('class="tk-pop"');
    const key = /<ol class="tk-key"[^>]*>([\s\S]*?)<\/ol>/.exec(still)?.[1] ?? "";
    expect(
      key
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    ).toBe("1 Script writes the files 2 Checker trusts them 3 Inline note");
    expect(key).toContain('data-tone="bad"');
    expect(still).toMatch(/<\/ol><\/div>$/);

    // Showing the still picture runs the kit again: it must not number the marks or write the key twice.
    const again = await renderer.render({ source: `alt: x\n---\n${still}`, width: 400, theme: "dark", snapshot: true });
    expect(again.snapshotHtml!.match(/class="tk-key"/g)).toHaveLength(1);
    expect(again.snapshotHtml!.match(/class="tk-mark-n"/g)).toHaveLength(2);
  }, 30_000);

  it("reports an endless loop as a timeout and keeps rendering afterwards", async () => {
    const looping = await renderer.render({ source: "<script>while (true) {}</script>", width: 400, theme: "dark" });
    expect(looping.status).toBe("timeout");
    // A stuck page must not hold the queue: the next visual renders normally.
    const next = await renderer.render({ source: "<p>after</p>", width: 400, theme: "light", snapshot: true });
    expect(next.status).toBe("ok");
  }, 60_000);

  it("stops a visual that eats memory and reports it as crashed", async () => {
    const result = await renderer.render({
      source:
        '<p id="m"></p><script>const keep=[];(function grow(){for(let i=0;i<40;i++)keep.push(new Float64Array(4e6).fill(i));setTimeout(grow,0)})()</script>',
      width: 400,
      theme: "dark",
      snapshot: true,
    });
    // Either the memory cap or Chrome itself ends it; it is never shown.
    expect(["crashed", "timeout"]).toContain(result.status);
  }, 60_000);
});
