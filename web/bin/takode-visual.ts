import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseVisualBlock, visualSourceHash } from "../shared/visual-block.js";
import { apiPost } from "./takode-core.js";

export const VISUAL_HELP = `Usage: takode visual preview <file|-> [--out <dir>] [--json]

Render a visual block the way Takode will show it, before you publish it: at a phone's
and a desktop's message width, in dark and light theme. Writes four PNGs, plus sheet.png
with all four in one image, and prints checks (alt text, script errors, sideways scrolling
on phones, tiny text, colours that don't suit the dark or light theme, size, time). Look at
the sheet: does the picture explain its point at a glance? Fix what's wrong, preview again,
then put the same text in a \`\`\`visual fence.

<file> holds exactly what goes inside the fence: optional "title:" and "alt:" lines,
a "---" line, then the HTML. A file that contains a whole \`\`\`visual fence also works.
Rendering happens on the Takode server, so it works from any machine.
`;

interface PreviewRender {
  label: "phone" | "desktop";
  theme: "dark" | "light";
  status: string;
  width: number;
  height: number;
  settleMs: number;
  elementCount: number;
  detail?: string;
  screenshotPng?: string;
}

export async function handleVisual(base: string, args: string[]): Promise<void> {
  const [subcommand, ...rest] = args;
  if (subcommand !== "preview") throw new Error(VISUAL_HELP);
  let input: string | undefined;
  let outDir: string | undefined;
  let json = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === "--json") json = true;
    else if (arg === "--out") {
      outDir = rest[++i];
      if (!outDir) throw new Error("--out requires a directory.");
    } else if (!input && (arg === "-" || !arg.startsWith("--"))) input = arg;
    else throw new Error(VISUAL_HELP);
  }
  if (!input) throw new Error(VISUAL_HELP);
  const source = unwrapFence(input === "-" ? await readStdin() : await readFile(input, "utf8"));
  const result = (await apiPost(base, "/visuals/preview", { source })) as {
    renders: PreviewRender[];
    checks: Array<{ level: "ok" | "warn" | "error"; text: string }>;
  };
  const dir = resolve(outDir ?? join(tmpdir(), "takode-visual-preview", visualSourceHash(source)));
  await mkdir(dir, { recursive: true });
  const files: string[] = [];
  const tiles: SheetTile[] = [];
  for (const render of result.renders) {
    if (!render.screenshotPng) continue;
    const file = join(dir, `${render.label}-${render.theme}.png`);
    const png = Buffer.from(render.screenshotPng, "base64");
    await writeFile(file, png);
    files.push(file);
    tiles.push({ label: `${render.label} ${render.theme}`, png, width: render.width });
  }
  // One image of all four renders, so looking at every one costs a single read.
  let sheet: string | undefined;
  let sheetError: string | undefined;
  if (tiles.length) {
    try {
      sheet = join(dir, "sheet.png");
      await writeFile(sheet, await buildPreviewSheet(tiles));
    } catch (error) {
      sheet = undefined;
      sheetError = error instanceof Error ? error.message : String(error);
    }
  }
  if (json) {
    console.log(
      JSON.stringify({
        files,
        ...(sheet ? { sheet } : {}),
        checks: result.checks,
        renders: result.renders.map(({ screenshotPng: _png, ...render }) => render),
      }),
    );
    return;
  }
  const block = parseVisualBlock(source);
  const phone = result.renders.find((render) => render.label === "phone" && render.theme === "dark");
  console.log(
    `Preview of ${block.title ? `"${block.title}"` : "visual"}` +
      (phone?.status === "ok"
        ? ` (${phone.elementCount} elements, settled in ${Math.max(...result.renders.map((r) => r.settleMs))} ms)`
        : ""),
  );
  for (const render of result.renders) {
    const file = render.screenshotPng ? join(dir, `${render.label}-${render.theme}.png`) : "(no image)";
    console.log(`  ${`${render.label} ${render.theme}`.padEnd(14)} ${render.width}x${render.height}  ${file}`);
  }
  if (sheet) console.log(`  ${"all four".padEnd(14)} ${sheet}`);
  else if (sheetError) console.log(`  (couldn't make the one-image sheet: ${sheetError}; look at each image)`);
  console.log("Checks:");
  for (const check of result.checks) console.log(`  ${check.level.padEnd(5)} ${check.text}`);
  console.log(CONTENT_QUESTIONS);
}

/** The checks only a look at the picture can make; printed after every preview. */
const CONTENT_QUESTIONS = [
  "Now look at the images (the sheet shows all four) and ask:",
  "  - Can a reader answer the question this visual is for by pointing at the picture, without reading sentences?",
  "  - Would its labels read the same as bullet points? Then draw the real structure, or write prose instead.",
  '  - Imagine the user replies "boxes of text, not illustrative, do better". If you can already see a better picture, draw that one now.',
  "  - Is colour doing a job: mostly neutral, one or two accent hues that each mean something, words in ink?",
  "  - Is the phone version readable, and do both themes look right?",
].join("\n");

interface SheetTile {
  label: string;
  png: Buffer;
  /** The render's width in CSS pixels; its PNG is captured at up to twice that. */
  width: number;
}

const SHEET_GAP = 16;
const SHEET_LABEL = 22;

/**
 * All renders in one PNG, two to a row in the order given (the phone pair above the desktop pair),
 * each at its CSS size under a small label, so one look covers every width and theme.
 */
export async function buildPreviewSheet(tiles: SheetTile[]): Promise<Buffer> {
  const sharp = (await import("sharp")).default;
  const scaled = await Promise.all(
    tiles.map(async (tile) => {
      const { data, info } = await sharp(tile.png)
        .resize({ width: tile.width })
        .png()
        .toBuffer({ resolveWithObject: true });
      return { label: tile.label, png: data, width: info.width, height: info.height };
    }),
  );
  const rows: (typeof scaled)[] = [];
  for (let i = 0; i < scaled.length; i += 2) rows.push(scaled.slice(i, i + 2));
  const width = Math.max(
    ...rows.map((row) => row.reduce((sum, tile) => sum + tile.width, 0) + SHEET_GAP * (row.length + 1)),
  );
  const composites: Array<{ input: Buffer; left: number; top: number }> = [];
  const labels: string[] = [];
  let top = SHEET_GAP;
  for (const row of rows) {
    let left = SHEET_GAP;
    for (const tile of row) {
      labels.push(`<text x="${left}" y="${top + 15}">${tile.label}</text>`);
      composites.push({ input: tile.png, left, top: top + SHEET_LABEL });
      left += tile.width + SHEET_GAP;
    }
    top += SHEET_LABEL + Math.max(...row.map((tile) => tile.height)) + SHEET_GAP;
  }
  const height = top;
  const labelLayer = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="sans-serif" font-size="14" fill="#f2f2f2">${labels.join("")}</svg>`,
  );
  return sharp({ create: { width, height, channels: 4, background: "#6b6b6b" } })
    .composite([{ input: labelLayer, left: 0, top: 0 }, ...composites])
    .png()
    .toBuffer();
}

/** Accept a whole ```visual fence as well as its body. */
function unwrapFence(text: string): string {
  const match = /^\s*(`{3,}|~{3,})\s*visual\s*\n([\s\S]*?)\n\s*\1\s*$/.exec(text);
  return (match ? match[2]! : text).replace(/\s+$/, "");
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}
