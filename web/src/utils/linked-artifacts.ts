import { useEffect, useSyncExternalStore } from "react";
import type { ArtifactDetail } from "../../shared/artifact-library.js";
import { artifactApi } from "../api/artifacts.js";

/** Artifacts that links on this page point at, as last loaded; null when not found. */
const known = new Map<string, ArtifactDetail | null>();
const loadedAt = new Map<string, number>();
const listeners = new Set<() => void>();

/** A link shown again this soon after loading its artifact doesn't ask for it again. */
const FRESH_MS = 60_000;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function remember(id: string, detail: ArtifactDetail | null): void {
  known.set(id, detail);
  for (const listener of listeners) listener();
}

/** The linked artifact, by the ID in the link; undefined until it loads, null when not found. */
export function useLinkedArtifact(id: string): ArtifactDetail | null | undefined {
  useEffect(() => {
    if (Date.now() - (loadedAt.get(id) ?? 0) < FRESH_MS) return;
    loadedAt.set(id, Date.now());
    artifactApi.get(id).then(
      (detail) => remember(id, detail),
      (error: Error) => {
        console.warn(`[library] Artifact link preview failed for ${id}:`, error.message);
        loadedAt.delete(id);
        if (!known.has(id)) remember(id, null);
      },
    );
  }, [id]);
  return useSyncExternalStore(subscribe, () => known.get(id));
}

/** Records that the user copied parts of a draft, so links to it show it at once. */
export async function markArtifactCopied(id: string, version: number, parts: number[]): Promise<ArtifactDetail> {
  const detail = await artifactApi.markCopied(id, version, parts);
  for (const linked of known.keys()) if (id.startsWith(linked)) remember(linked, detail);
  return detail;
}

/** Whether every part of the draft's newest version was copied: the user has taken it to where it goes. */
export function isDraftCopied(artifact: ArtifactDetail | null | undefined): boolean {
  if (artifact?.kind !== "post") return false;
  const { copied, parts = 1 } = artifact.latest;
  return new Set(copied).size >= parts;
}
