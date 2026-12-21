/**
 * Dry run of the recovery of archived session histories that were saved as empty (server/session-history-recovery.ts):
 * reports what each archived session would get, writing nothing.
 * `bun scripts/recover-archived-session-histories.ts <options.json>`, where the options file holds
 * `{ sessionsDirectory, snapshotDirectories, transcriptDirectories }`. Applying happens only at server start, from a
 * `request.json` in the sessions folder's `history-recovery/` folder with the same snapshot and transcript folders.
 */
import { readFile } from "node:fs/promises";
import { SessionStore } from "../server/session-store.js";
import { recoverArchivedSessionHistories, summarize } from "../server/session-history-recovery.js";

const [optionsFile] = process.argv.slice(2);
if (!optionsFile) throw new Error("Usage: recover-archived-session-histories.ts <options.json>");
const options = JSON.parse(await readFile(optionsFile, "utf8"));
const results = await recoverArchivedSessionHistories({
  store: new SessionStore(options.sessionsDirectory),
  snapshotDirectories: options.snapshotDirectories ?? [],
  transcriptDirectories: options.transcriptDirectories ?? [],
  apply: false,
});
console.log(JSON.stringify(summarize(results), null, 1));
