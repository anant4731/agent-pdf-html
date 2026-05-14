import type { DetectedComponent, GeneratedCode } from "./claude";

/**
 * One detected component used as a *reference* for the unified output.
 * No per-component generated code anymore — the model produces a single
 * unified page; the cropped image is shown only so the user can see what
 * the model used to inform that output.
 */
export type AnalyzedComponent = DetectedComponent & {
  croppedImage: string; // data URL of the crop
  croppedWidth: number;
  croppedHeight: number;
  /** sampled background hex of this component's bbox, if measured */
  measuredBackgroundHex?: string;
  /** sampled dominant hex of this component's bbox, if measured */
  measuredDominantHex?: string;
  /** estimated corner radius in source-image pixels */
  measuredCornerRadiusPx?: number;
  /** present iff this component was passed an image token in the prompt */
  imageToken?: string;
};

/**
 * Lightweight summary of measurements + extraction surfaced to the UI so
 * the user can see what we sampled and which page we matched.
 */
export type GroundingSummary = {
  pageBackgroundHex: string;
  paletteHex: string[];
  suggestedFontStacks: string[];
  matchedPageNumber: number; // 1-based
  pdfPageCount: number;
  embeddedImageCount: number;
  hasTextLayer: boolean;
  imageTokensReplaced: number;
};

/**
 * Per-iteration record for the visual-diff refinement loop. The first
 * record is the initial render (no refinement was applied — score is just
 * the initial fidelity). Subsequent records reflect the result AFTER each
 * refinement pass.
 */
export type RefinementIteration = {
  iteration: number; // 0 = initial generation, 1..N = refinement passes
  /** 0..1 pixel-match score for the render produced at this step. */
  score: number;
  diffPixels: number;
  totalPixels: number;
  /** elapsed ms relative to the start of the refinement loop */
  elapsedMs: number;
  /** "initial" | "refined" | "skipped" | "errored" */
  outcome: "initial" | "refined" | "skipped" | "errored";
  /** human-readable reason if we stopped on this iteration */
  note?: string;
  /** Optional data URL of the diff overlay (latest only, to keep payload small). */
  diffOverlay?: string;
  /** Optional data URL of the rendered preview at this iteration. */
  renderedPreview?: string;
};

export type RefinementSummary = {
  enabled: boolean;
  iterations: RefinementIteration[];
  /** Best score observed across all iterations (the chosen output's score). */
  bestScore: number;
  /** Iteration index that produced the chosen output. */
  bestIteration: number;
  /** Why the loop ended: "target_met" | "max_iterations" | "renderer_unavailable" | "errored" | "disabled" */
  stopReason:
    | "target_met"
    | "max_iterations"
    | "renderer_unavailable"
    | "errored"
    | "disabled";
};

/**
 * Public URL paths to the on-disk content.html / css/page.css files,
 * along with metadata about where they were written. Surfaced in the
 * UI so the user can copy the absolute URL into the Reader Workbench's
 * "Page path" field.
 */
export type SavedPage = {
  contentUrlPath: string; // e.g. "/generated/my-book/page_1/content.html"
  cssUrlPath: string; // e.g. "/generated/my-book/page_1/css/page.css"
  basePath: string; // e.g. "/generated/my-book/page_1"
};

export type AnalyzeResponse = {
  imageWidth: number;
  imageHeight: number;
  fullImage: string; // data URL of the (re-encoded PNG) source
  pdfTextPreview: string;
  components: AnalyzedComponent[];
  unifiedPage: GeneratedCode | null;
  unifiedError?: string;
  /** Optional grounding summary (palette, fonts, matched page). */
  grounding?: GroundingSummary;
  /** Optional refinement-loop summary (visual-diff verification). */
  refinement?: RefinementSummary;
  /** Where this page's content.html lives on the local dev server. */
  saved?: SavedPage;
};
