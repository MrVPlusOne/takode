/** How the UI names a session's backend. */
export function backendLabel(backendType: string | null | undefined): "Codex" | "Antigravity" | "Claude" {
  if (backendType === "codex") return "Codex";
  if (backendType === "antigravity") return "Antigravity";
  return "Claude";
}

/** The backend's badge image, shown next to session rows. */
export function backendLogo(backendType: string | null | undefined): string {
  if (backendType === "codex") return "/backend-logos/codex.svg";
  if (backendType === "antigravity") return "/backend-logos/antigravity.svg";
  return "/backend-logos/claude.svg";
}
