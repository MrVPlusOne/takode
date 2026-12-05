import { buildVisualDocument, type VisualBlock, type VisualTheme } from "../../shared/visual-block.js";

/**
 * The link that runs a visual in its own browser tab, where frames would share Takode's process
 * (Safari, every iPhone): a separate tab runs in its own process, so a visual that hangs there
 * can't freeze Takode.
 *
 * The whole visual document travels compressed in the URL's fragment, which the browser never
 * sends to the server: `/visual-page` is a public shell that writes it in place of itself, under
 * a sandbox that gives it an opaque origin. Nothing is stored, and the link needs no login, which
 * matters because Safari doesn't share the Home Screen app's login.
 *
 * The iPhone Home Screen app opens pages of its own origin inside itself, in its own process,
 * so there the link hands the page to Safari (`x-safari-https:`), and the page says how to get back.
 */
export async function visualPageUrl(
  block: Pick<VisualBlock, "html" | "title" | "external">,
  theme: VisualTheme,
): Promise<string> {
  const homeScreenApp = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const doc = buildVisualDocument({
    html: block.html,
    theme,
    mode: "live",
    assetBase: location.origin,
    frameId: "page",
    external: block.external,
    page: { title: block.title ?? "Visual", back: homeScreenApp ? "app" : "close" },
  });
  const url = `${location.origin}/visual-page#${await compress(doc)}`;
  return homeScreenApp ? `x-safari-${url}` : url;
}

/** Deflate-raw, then base64url: what the `/visual-page` shell decodes. */
async function compress(text: string): Promise<string> {
  const stream = new Response(text).body!.pipeThrough(new CompressionStream("deflate-raw"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
