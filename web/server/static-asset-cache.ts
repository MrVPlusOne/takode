const LEADER_PROFILE_PORTRAIT_ASSET_RE = /(?:^|\/)leader-profile-portraits\/.+\.v\d+\.[^/]+\.(?:webp|png|jpe?g)$/i;
// Scenic background paintings carry a version in their name and get a new one when repainted.
const SCENIC_ASSET_RE = /(?:^|\/)scenic\/[^/]+\.v\d+\.webp$/i;
// Vite names build output in assets/ after a hash of its content, so a name never changes meaning.
const CONTENT_HASHED_BUILD_ASSET_RE = /(?:^|\/)assets\/[^/]+-[A-Za-z0-9_-]{8}\.[A-Za-z0-9]+$/;
const APP_PICTURE_RE = /(?:^|\/)(?:app-logo(?:-night)?|logo(?:-codex)?|icon-\d+)\.(?:png|svg)$/;

export function getStaticAssetCacheControl(filePath: string): string | null {
  const normalizedPath = filePath.replaceAll("\\", "/");
  if (normalizedPath === "index.html" || normalizedPath.endsWith("/index.html")) {
    return "no-store";
  }
  if (
    LEADER_PROFILE_PORTRAIT_ASSET_RE.test(normalizedPath) ||
    SCENIC_ASSET_RE.test(normalizedPath) ||
    CONTENT_HASHED_BUILD_ASSET_RE.test(normalizedPath)
  ) {
    return "public, max-age=31536000, immutable";
  }
  // The app's own pictures keep their names when they change. Without a word the browser fetched the
  // logo, 50 KB, at every start.
  if (APP_PICTURE_RE.test(normalizedPath)) return "public, max-age=86400, stale-while-revalidate=2592000";
  return null;
}
