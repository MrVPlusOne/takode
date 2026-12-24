/**
 * The largest file the page fetches itself to save it, as a phone's share sheet needs. Larger ones
 * can't be saved on a phone; other browsers download them on their own.
 */
export const MAX_PAGE_SAVE_BYTES = 500 * 1024 * 1024;

/** Names a linked file's current contents, so a browser can keep what it fetched until the file changes. */
export function fileLinkVersion(file: { size?: number; modifiedAt?: number }): string {
  return `${file.size ?? 0}-${Math.trunc(file.modifiedAt ?? 0)}`;
}
