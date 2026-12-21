import { randomUUID } from "node:crypto";

/**
 * The whole quest store in the single-file format the store used until
 * November 2026, `JSON.stringify(store, null, 2)`: what whole-store backups and
 * the rollback export write. The store itself keeps one file per quest
 * (quest-store-dir.ts). Quests are frozen objects that stay the same between
 * reads, so each quest's serialized bytes are cached on the object and the
 * file is assembled from them: only quests that changed are serialized again,
 * and the bytes are identical to a whole-store stringify.
 */
const questBytes = new WeakMap<object, Buffer>();

/** Indentation of an element of the store's top-level `quests` array. */
const QUEST_INDENT = "    ";
const QUEST_SEPARATOR = Buffer.from(`,\n${QUEST_INDENT}`);

/**
 * The bytes of `JSON.stringify(store, null, 2)`, in order, built from cached
 * per-quest bytes. Only frozen quests are cached, since a mutable object could
 * change after its bytes were taken.
 */
export function questStoreFileChunks(store: { quests: readonly object[] }): Buffer[] {
  if (store.quests.length === 0) return [Buffer.from(JSON.stringify(store, null, 2))];
  // Render everything but the quests with a stand-in for the array's contents;
  // overriding an existing key keeps its position, so the layout is unchanged.
  const placeholder = `quests-${randomUUID()}`;
  const [head, tail] = JSON.stringify({ ...store, quests: [placeholder] }, null, 2).split(JSON.stringify(placeholder));
  const chunks: Buffer[] = [Buffer.from(head!)];
  store.quests.forEach((quest, index) => {
    if (index > 0) chunks.push(QUEST_SEPARATOR);
    chunks.push(serializedQuest(quest));
  });
  chunks.push(Buffer.from(tail!));
  return chunks;
}

function serializedQuest(quest: object): Buffer {
  const cached = questBytes.get(quest);
  if (cached) return cached;
  // Raw newlines only appear between JSON tokens (string newlines are escaped),
  // so re-indenting them nests the quest's lines inside the array.
  const bytes = Buffer.from(JSON.stringify(quest, null, 2).replaceAll("\n", `\n${QUEST_INDENT}`));
  if (Object.isFrozen(quest)) questBytes.set(quest, bytes);
  return bytes;
}
