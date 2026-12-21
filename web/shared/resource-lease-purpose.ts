/** Longest purpose the lease server accepts for a slot. */
export const MAX_LEASE_PURPOSE_LENGTH = 300;

/**
 * Default purpose for a slot held by a command: `<label>: <command>`, with the
 * command cut short so the whole purpose stays within the server's limit and
 * any command line, however long, can take a slot.
 */
export function commandLeasePurpose(label: string, command: string): string {
  const full = `${label}: ${command}`;
  if (full.length <= MAX_LEASE_PURPOSE_LENGTH) return full;
  return `${full.slice(0, MAX_LEASE_PURPOSE_LENGTH - 3)}...`;
}
