/** Maximum UTF-8 source size; reports are rejected whole, never shortened. */
export const MAX_MARKDOWN_REPORT_BYTES = 2 * 1024 * 1024;

export interface MarkdownReportSource {
  sessionId: string;
  reportId: string;
  sourcePath: string;
  sha256: string;
  /** Worker whose session context resolves the report's Takode `file:` links. */
  responsibleWorkerId?: string;
}

/** A shared draft or report: the Library version it shows, and the session that wrote it. */
export interface SharedArtifactMeta {
  artifactId: string;
  version: number;
  /** The session it was written in; its files resolve the draft's links and attachments. */
  sessionId: string;
  sessionNum?: number;
}

/** An immutable publication, independent of provider turns and answer coverage. */
export interface MarkdownReportMessage {
  type: "markdown_report";
  id: string;
  timestamp: number;
  content: string;
  source: MarkdownReportSource;
  threadKey: string;
  questId?: string;
  /** Present when the report is a guided review; `content` is then its Markdown version. */
  guidedReview?: import("./guided-review.js").GuidedReviewMeta;
  /**
   * Present when the report is a draft a leader shared from a worker (`takode artifact share`):
   * `content` is then the draft's blocks, shown as its normal card, and `source.sourcePath` its title.
   */
  sharedDraft?: SharedArtifactMeta;
  /**
   * Present when the report is another session's report a leader shared (`takode artifact share`):
   * shown as its normal report card, as the same Library artifact.
   */
  sharedReport?: SharedArtifactMeta;
  /** The library artifact this report is, added when sent to browsers. */
  artifacts?: import("./artifact-library.js").ArtifactMessageMarker[];
}

export function validateMarkdownReportContent(content: unknown): asserts content is string {
  if (typeof content !== "string" || !content.trim() || content.includes("\0")) {
    throw new Error("A report must contain non-empty UTF-8 Markdown text.");
  }
  if (new TextDecoder("utf-8", { ignoreBOM: true }).decode(new TextEncoder().encode(content)) !== content) {
    throw new Error("A report must contain valid UTF-8 text.");
  }
  if (new TextEncoder().encode(content).byteLength > MAX_MARKDOWN_REPORT_BYTES) {
    throw new Error("Markdown report exceeds 2 MiB; nothing was published.");
  }
}
