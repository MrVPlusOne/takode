/** What phone alerts share: where one about several things opens, and how it names them. */

/** Opens the attention list, the Threads list (see `ATTENTION_LIST_HASH` in the frontend routing). */
export const ATTENTION_LIST_PATH = "/#/attention";

const MAX_NAMES = 5;

/** Up to five names, then how many more. */
export function nameList(names: string[]): string {
  const shown = names.slice(0, MAX_NAMES).join(", ");
  return names.length > MAX_NAMES ? `${shown}, and ${names.length - MAX_NAMES} more` : shown;
}
