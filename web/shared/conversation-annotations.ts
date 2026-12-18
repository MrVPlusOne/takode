import { formatArtifactLink } from "./artifact-library.js";

/**
 * A saved user comment paired with the exact text selected from a conversation. The comment is
 * empty for a passage taken along without one (Ask in new thread): the message asks about it.
 */
export interface ConversationAnnotation {
  id: string;
  selectedText: string;
  comment: string;
  sourceMessageId?: string;
  reportSource?: import("./markdown-report.js").MarkdownReportSource;
  /** The slide of a slide deck the comment is on. */
  slide?: AnnotationSlide;
  /** The Library artifact the comment is on, when made in its artifact view rather than a message. */
  artifact?: AnnotationArtifact;
  /** A marked UI moment (see `shared/ui-log.ts`) the comment is about; `selectedText` just names it. */
  uiMoment?: AnnotationUiMoment;
  /** Rendered-text offsets within one source Markdown scope; text verifies the anchor after remounts. */
  sourceAnchor?: { scopeIndex: number; start: number; end: number; text: string };
  /**
   * The thread a comment in a session's main message box was made in. A leader's main view shows one
   * thread at a time in that one box, so an unsent comment shows (and is sent) only in its own thread.
   */
  threadKey?: string;
}

/** A comment's slide: its number (from 1) and title, and whether it is on the whole slide rather than a passage. */
export interface AnnotationSlide {
  number: number;
  title: string;
  /** Set when the comment is on the slide as a whole; `selectedText` then just names the slide. */
  whole?: boolean;
}

/** A comment's artifact: which one and which version, and its title for the agent to read. */
export interface AnnotationArtifact {
  id: string;
  version: number;
  title: string;
}

/** A marked UI moment: its ID (read with `takode ui moment <id>`) and how many elements the user pointed at. */
export interface AnnotationUiMoment {
  id: string;
  pointed: number;
}

/** The original composer payload when annotations accompany a question answer. */
export interface AnnotationMessage {
  content: string;
  annotations: ConversationAnnotation[];
}

export function readAnnotationMessage(value: unknown): AnnotationMessage | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || typeof (value as AnnotationMessage).content !== "string") {
    throw new Error("Invalid annotated answer.");
  }
  const message = value as AnnotationMessage;
  return { content: message.content, annotations: readConversationAnnotations(message.annotations) };
}

/** Validate attachment structure without changing the user's quotation or comment. */
export function readConversationAnnotations(value: unknown): ConversationAnnotation[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("Annotations must be an array.");
  const ids = new Set<string>();
  return value.map((entry) => {
    if (
      !entry ||
      typeof entry !== "object" ||
      typeof entry.id !== "string" ||
      !entry.id ||
      ids.has(entry.id) ||
      typeof entry.selectedText !== "string" ||
      !entry.selectedText.trim() ||
      typeof entry.comment !== "string" ||
      (entry.sourceMessageId !== undefined && typeof entry.sourceMessageId !== "string") ||
      (entry.threadKey !== undefined && (typeof entry.threadKey !== "string" || !entry.threadKey))
    )
      throw new Error("Each annotation needs a unique ID, selected text, and a comment string.");
    ids.add(entry.id);
    const anchor = entry.sourceAnchor;
    const report = entry.reportSource;
    if (
      report !== undefined &&
      (!report ||
        typeof report.sessionId !== "string" ||
        typeof report.reportId !== "string" ||
        typeof report.sourcePath !== "string" ||
        typeof report.sha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(report.sha256) ||
        (report.responsibleWorkerId !== undefined && typeof report.responsibleWorkerId !== "string"))
    ) {
      throw new Error("Invalid report source.");
    }
    const slide = entry.slide;
    if (
      slide !== undefined &&
      (!slide ||
        !Number.isSafeInteger(slide.number) ||
        slide.number < 1 ||
        typeof slide.title !== "string" ||
        (slide.whole !== undefined && typeof slide.whole !== "boolean"))
    ) {
      throw new Error("Invalid annotation slide.");
    }
    const artifact = entry.artifact;
    if (
      artifact !== undefined &&
      (!artifact ||
        typeof artifact.id !== "string" ||
        !artifact.id ||
        !Number.isSafeInteger(artifact.version) ||
        artifact.version < 1 ||
        typeof artifact.title !== "string")
    ) {
      throw new Error("Invalid annotation artifact.");
    }
    const moment = entry.uiMoment;
    if (
      moment !== undefined &&
      (!moment ||
        typeof moment.id !== "string" ||
        !/^um-[0-9a-f]{8}$/.test(moment.id) ||
        !Number.isSafeInteger(moment.pointed) ||
        moment.pointed < 0)
    ) {
      throw new Error("Invalid UI moment.");
    }
    if (
      anchor !== undefined &&
      (!anchor ||
        !Number.isSafeInteger(anchor.scopeIndex) ||
        anchor.scopeIndex < 0 ||
        !Number.isSafeInteger(anchor.start) ||
        anchor.start < 0 ||
        !Number.isSafeInteger(anchor.end) ||
        anchor.end <= anchor.start ||
        typeof anchor.text !== "string" ||
        anchor.text.length !== anchor.end - anchor.start)
    )
      throw new Error("Invalid annotation source anchor.");
    return {
      id: entry.id,
      selectedText: entry.selectedText,
      comment: entry.comment,
      ...(report
        ? {
            reportSource: {
              sessionId: report.sessionId,
              reportId: report.reportId,
              sourcePath: report.sourcePath,
              sha256: report.sha256,
              ...(report.responsibleWorkerId ? { responsibleWorkerId: report.responsibleWorkerId } : {}),
            },
          }
        : {}),
      ...(slide
        ? { slide: { number: slide.number, title: slide.title, ...(slide.whole ? { whole: true } : {}) } }
        : {}),
      ...(artifact ? { artifact: { id: artifact.id, version: artifact.version, title: artifact.title } } : {}),
      ...(moment ? { uiMoment: { id: moment.id, pointed: moment.pointed } } : {}),
      ...(entry.sourceMessageId !== undefined ? { sourceMessageId: entry.sourceMessageId } : {}),
      ...(anchor
        ? { sourceAnchor: { scopeIndex: anchor.scopeIndex, start: anchor.start, end: anchor.end, text: anchor.text } }
        : {}),
      ...(entry.threadKey !== undefined ? { threadKey: entry.threadKey } : {}),
    };
  });
}

/**
 * Format the agent-facing user message; attachment identity stays in structured metadata.
 * Report comments name only the report's source file, which is what the agent can open, and
 * only once per run of consecutive comments on the same report (and slide, for a deck); report
 * and session IDs and the digest stay in `reportSource`. A comment on a whole slide quotes nothing.
 */
export function formatAnnotatedMessage(content: string, annotations?: readonly ConversationAnnotation[]): string {
  if (!annotations?.length) return content;
  const comments = annotations
    .map((annotation, index) => {
      const target = annotationTarget(annotation);
      const header =
        target && target.key !== annotationTarget(annotations[index - 1])?.key ? `On ${target.text}:\n` : "";
      // A slide or UI moment as a whole is named by the header; there is no passage to quote.
      const quote =
        annotation.slide?.whole || annotation.uiMoment
          ? ""
          : annotation.selectedText
              .split("\n")
              .map((line) => `> ${line}`)
              .join("\n") + "\n";
      // A passage taken along without a comment is just quoted; the message says what to do with it.
      return annotation.comment.trim()
        ? `${header}${quote}[comment ${index + 1}] ${annotation.comment}`
        : `${header}${quote}`.trimEnd();
    })
    .join("\n\n");
  return content.trim() ? `${comments}\n\n---\n${content}` : comments;
}

/**
 * What a comment is on, as the agent reads it (a report, one slide of a deck, a Library artifact
 * by its title and link, or a marked UI moment with the command that reads it), and a key telling
 * targets apart.
 */
function annotationTarget(annotation: ConversationAnnotation | undefined): { text: string; key: string } | null {
  const moment = annotation?.uiMoment;
  if (moment) {
    const pointed = moment.pointed ? `, ${moment.pointed} element${moment.pointed === 1 ? "" : "s"} pointed at` : "";
    return {
      text: `UI moment ${moment.id}${pointed} (read it with \`takode ui moment ${moment.id}\`)`,
      key: JSON.stringify(["ui-moment", moment.id]),
    };
  }
  const artifact = annotation?.artifact;
  if (artifact) {
    return {
      text: formatArtifactLink(artifact.title, artifact.id, artifact.version),
      key: JSON.stringify(["artifact", artifact.id, artifact.version]),
    };
  }
  const report = annotation?.reportSource;
  if (!report) return null;
  const slide = annotation.slide;
  return {
    text: slide
      ? `slide ${slide.number}${slide.title ? ` ("${slide.title}")` : ""} of report ${report.sourcePath}`
      : `report ${report.sourcePath}`,
    key: JSON.stringify([report.sessionId, report.reportId, slide?.number]),
  };
}
