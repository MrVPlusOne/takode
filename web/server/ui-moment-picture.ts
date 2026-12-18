import type { UiMoment } from "../shared/ui-log.js";

const INTERACTIVE_TAGS = new Set(["button", "a", "input", "textarea", "select", "summary"]);
const INTERACTIVE_ROLES = new Set(["button", "link", "tab", "menuitem", "option", "checkbox", "switch"]);

/**
 * Draws a marked moment as a standalone HTML page from its recorded boxes, colours and text, for
 * the server's headless Chrome to capture as a PNG. Nothing is laid out again: every element is
 * placed exactly where it was recorded, so the picture shows what was recorded, and nothing from
 * today's data fills what was not. A banner says it is a reconstruction, not a screenshot.
 * What the user pointed at is outlined and numbered; presses in the two minutes before are dots.
 */
export function buildUiMomentPictureHtml(moment: UiMoment): string {
  const { vw, vh, nodes } = moment.snapshot;
  const parts: string[] = [];
  nodes.forEach((node, index) => {
    const [x, y, w, h] = node.box;
    if (w <= 0 || h <= 0) return;
    const interactive = INTERACTIVE_TAGS.has(node.tag) || (node.role !== undefined && INTERACTIVE_ROLES.has(node.role));
    if (!node.bg && !node.text && !interactive) return;
    const style = [
      `left:${x}px`,
      `top:${y}px`,
      `width:${w}px`,
      `height:${h}px`,
      node.bg ? `background:${cssColour(node.bg)}` : "",
      node.fg ? `color:${cssColour(node.fg)}` : "",
      node.fs ? `font-size:${node.fs}px` : "",
      interactive ? "outline:1px dashed rgba(127,127,127,.55)" : "",
    ]
      .filter(Boolean)
      .join(";");
    parts.push(`<div class="n" data-i="${index}" style="${style}">${node.text ? escapeHtml(node.text) : ""}</div>`);
  });
  moment.pointed.forEach((index, order) => {
    const node = nodes[index];
    if (!node) return;
    const [x, y, w, h] = node.box;
    parts.push(
      `<div class="pointed" style="left:${x - 3}px;top:${y - 3}px;width:${w + 6}px;height:${h + 6}px"><span>${order + 1}</span></div>`,
    );
  });
  let press = 0;
  for (const event of moment.events) {
    if (event.k !== "press" || !event.g?.box) continue;
    const [x, y, w, h] = event.g.box;
    const [fx, fy] = event.g.at ?? [0.5, 0.5];
    press += 1;
    parts.push(
      `<div class="press" style="left:${Math.round(x + fx * w) - 9}px;top:${Math.round(y + fy * h) - 9}px">${press}</div>`,
    );
  }
  const theme = moment.context?.theme ?? "dark";
  const when = new Date(moment.createdAt).toISOString().replace("T", " ").slice(0, 19);
  const banner = `Reconstruction from recorded boxes, not a screenshot · ${moment.id} · ${when} UTC · ${moment.context?.device ?? "unknown device"} ${vw}×${vh} · red outlines: pointed at by the user · blue dots: presses in the 2 minutes before`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;background:${theme === "dark" ? "#1e1e1e" : "#f6f5f2"};color:${theme === "dark" ? "#ddd" : "#222"};font-family:system-ui,-apple-system,sans-serif}
.banner{font-size:12px;padding:6px 8px;background:#5b3b00;color:#ffe9b8}
.screen{position:relative;width:${vw}px;height:${vh}px;overflow:hidden}
.n{position:absolute;box-sizing:border-box;overflow:hidden;font-size:13px;line-height:1.25;white-space:pre-wrap;word-break:break-word}
.pointed{position:absolute;box-sizing:border-box;border:3px solid #ff3b30;border-radius:4px}
.pointed span{position:absolute;top:-12px;left:-12px;background:#ff3b30;color:#fff;font:bold 12px system-ui;border-radius:10px;padding:1px 6px}
.press{position:absolute;width:18px;height:18px;border-radius:9px;background:rgba(10,132,255,.8);color:#fff;font:bold 10px/18px system-ui;text-align:center}
</style></head><body><div class="banner">${escapeHtml(banner)}</div><div class="screen">${parts.join("")}</div></body></html>`;
}

/** Recorded colours come from the page's computed styles; anything else is dropped rather than injected. */
function cssColour(value: string): string {
  return /^(rgba?|color)\([\d\s.,%/a-z-]*\)$|^#[0-9a-f]{3,8}$/i.test(value) ? value : "transparent";
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
