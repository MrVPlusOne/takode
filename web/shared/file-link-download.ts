/** The largest file the page fetches itself to save it, so it can show progress; browsers download larger ones on their own. */
export const MAX_PAGE_SAVE_BYTES = 500 * 1024 * 1024;

/**
 * The largest file a phone saves through its share sheet. An iPhone copies the whole file through
 * memory first: films of up to 18 MB were saved, and with one of 124 MB the sheet never opened.
 */
export const MAX_SHARE_SHEET_BYTES = 50 * 1024 * 1024;

/** Names a linked file's current contents, so a browser can keep what it fetched until the file changes. */
export function fileLinkVersion(file: { size?: number; modifiedAt?: number }): string {
  return `${file.size ?? 0}-${Math.trunc(file.modifiedAt ?? 0)}`;
}
