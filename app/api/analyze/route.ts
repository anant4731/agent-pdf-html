import { NextResponse } from "next/server";
import {
  analyzeLayout,
  generateUnifiedPage,
  inlineImageTokens,
  refineUnifiedPage,
  type ComponentReference,
  type GeneratedCode,
  type RefineHotRegion,
} from "@/lib/claude";
import { cropToBase64, loadImageFromBytes } from "@/lib/crop";
import {
  reportPdf,
  formatPositionalText,
  suggestWebFonts,
} from "@/lib/pdf";
import {
  measureDesignTokens,
  formatDesignTokensForPrompt,
} from "@/lib/measure";
import { renderHtmlToPng } from "@/lib/render";
import { pixelDiff } from "@/lib/diff";
import { buildFullDocument } from "@/lib/document";
import type {
  AnalyzedComponent,
  AnalyzeResponse,
  RefinementIteration,
  RefinementSummary,
} from "@/lib/types";

// Run on Node runtime — sharp + pdfjs are not edge-compatible.
export const runtime = "nodejs";
export const maxDuration = 300; // 5 minutes for large layouts

function step(label: string, t0: number) {
  console.log(`[analyze] ${label} (+${Date.now() - t0}ms)`);
}

function clampInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  if (!raw) return fallback;
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function clampFloat(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  if (!raw) return fallback;
  const n = parseFloat(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/**
 * Components for which it's worth giving the model an image token —
 * regions that are likely to be photographs / screenshots / figures
 * rather than typography or vector chrome.
 */
const MEDIA_ROLES = new Set(["media", "hero", "feature", "content"]);

export async function POST(req: Request) {
  const started = Date.now();
  console.log("[analyze] request received");

  try {
    const form = await req.formData();
    const imageFile = form.get("image");
    const pdfFile = form.get("pdf");

    if (!(imageFile instanceof File)) {
      return NextResponse.json(
        { error: "Missing 'image' file in request" },
        { status: 400 }
      );
    }
    if (!(pdfFile instanceof File)) {
      return NextResponse.json(
        { error: "Missing 'pdf' file in request" },
        { status: 400 }
      );
    }
    console.log(
      `[analyze] received pdf=${pdfFile.size}B image=${imageFile.size}B`
    );

    // 1. Read raw bytes.
    const [imageBytes, pdfBytes] = await Promise.all([
      imageFile.arrayBuffer(),
      pdfFile.arrayBuffer(),
    ]);
    step("read uploads", started);

    // 2. Normalize the image first so we know its real dimensions; then
    //    extract a rich PDF report (positional text + fonts + embedded
    //    image counts) and pick the page that best matches the upload.
    const source = await loadImageFromBytes(imageBytes);
    step(`image loaded ${source.width}x${source.height}`, started);

    const pdfReport = await reportPdf(pdfBytes, source.width, source.height);
    const matchedPage =
      pdfReport.pages[pdfReport.matchedPageIndex] ??
      pdfReport.pages[0] ??
      null;
    step(
      `pdf reported: ${pdfReport.pageCount} page(s), matched=${
        matchedPage ? matchedPage.pageNumber : "n/a"
      }, fonts=${matchedPage?.fonts.length ?? 0}, images=${matchedPage?.images.length ?? 0}`,
      started
    );

    const positionalText = matchedPage
      ? formatPositionalText(matchedPage)
      : "";
    const pdfText = matchedPage?.text ?? "";
    const suggestedFontStacks = matchedPage
      ? suggestWebFonts(matchedPage.fonts)
      : [];
    const embeddedImageCount = matchedPage?.images.length ?? 0;

    // 3. Measure a global palette + page background (no per-component
    //    measurement yet — we don't have the component bboxes).
    const tokensGlobal = await measureDesignTokens(source, []);
    const paletteSummaryForAnalyze = formatDesignTokensForPrompt(tokensGlobal);
    step(
      `measured global palette (${tokensGlobal.palette.length} colors, page bg ${tokensGlobal.pageBackgroundHex})`,
      started
    );

    // 4. Ask Claude to identify components + bounding boxes (now grounded
    //    in the palette + positional text + image-count hint).
    const baseImageBase64 = source.buffer.toString("base64");
    const detected = await analyzeLayout({
      imageBase64: baseImageBase64,
      mediaType: source.mediaType,
      imageWidth: source.width,
      imageHeight: source.height,
      pdfText,
      positionalText,
      paletteSummary: paletteSummaryForAnalyze,
      embeddedImageCount,
    });
    step(`layout analyzed: ${detected.length} components`, started);

    // 5. Crop each component (used both as model reference and UI display).
    const crops = await Promise.all(
      detected.map((c) => cropToBase64(source, c.bbox))
    );
    step("crops generated", started);

    // 6. Now sample per-component design tokens against the real bboxes.
    const tokensPerComponent = await measureDesignTokens(
      source,
      detected.map((c) => ({ id: c.id, bbox: c.bbox }))
    );
    const measurementById = new Map(
      tokensPerComponent.perComponent.map((m) => [m.id, m])
    );
    const fullPaletteSummary = formatDesignTokensForPrompt(tokensPerComponent);
    step("per-component tokens measured", started);

    // 7. Build the component-reference list for the generator. Components
    //    likely to be media (hero / feature / explicit media role) get an
    //    image token so the model can use real cropped imagery in the
    //    output instead of placehold.co URLs.
    const componentRefs: ComponentReference[] = detected.map((c, i) => {
      const m = measurementById.get(c.id);
      const role = (c.role || "").toLowerCase();
      const giveImageToken =
        MEDIA_ROLES.has(role) && embeddedImageCount > 0;
      return {
        id: c.id,
        name: c.name,
        role: c.role,
        description: c.description,
        bbox: c.bbox,
        croppedBase64: crops[i].base64,
        croppedWidth: crops[i].width,
        croppedHeight: crops[i].height,
        measuredBackgroundHex: m?.backgroundHex,
        measuredDominantHex: m?.dominantHex,
        measuredCornerRadiusPx: m?.cornerRadiusPx,
        imageToken: giveImageToken ? `__PDF_IMAGE_${c.id}__` : undefined,
      };
    });

    const componentsForResponse: AnalyzedComponent[] = detected.map((c, i) => {
      const m = measurementById.get(c.id);
      const ref = componentRefs[i];
      return {
        ...c,
        croppedImage: `data:image/png;base64,${crops[i].base64}`,
        croppedWidth: crops[i].width,
        croppedHeight: crops[i].height,
        measuredBackgroundHex: m?.backgroundHex,
        measuredDominantHex: m?.dominantHex,
        measuredCornerRadiusPx: m?.cornerRadiusPx,
        imageToken: ref.imageToken,
      };
    });

    // 8. Initial unified-page generation, fully grounded.
    let unifiedPage: GeneratedCode | null = null;
    let unifiedError: string | undefined;
    let imageTokensReplaced = 0;
    /** "Token-form" output: still has __PDF_IMAGE_<id>__ tokens. We refine
     *  this version (smaller prompt) and re-inflate after each pass. */
    let currentTokenForm: GeneratedCode | null = null;
    try {
      currentTokenForm = await generateUnifiedPage({
        fullImageBase64: baseImageBase64,
        fullImageMediaType: source.mediaType,
        fullImageWidth: source.width,
        fullImageHeight: source.height,
        components: componentRefs,
        pdfText,
        positionalText,
        paletteSummary: fullPaletteSummary,
        suggestedFontStacks,
      });
      const inflated = inlineImageTokens(currentTokenForm, componentRefs);
      unifiedPage = inflated.code;
      imageTokensReplaced = inflated.replaced;
      step(
        `unified page generated (image tokens replaced: ${imageTokensReplaced})`,
        started
      );
    } catch (err) {
      unifiedError = err instanceof Error ? err.message : "Unknown error";
      console.error("[analyze] generateUnifiedPage error:", err);
    }

    // 9. Visual-diff refinement loop. Up to MAX_REFINE passes, with early
    //    exit when the pixel match score crosses TARGET_SCORE. The loop
    //    is best-effort — if Chromium can't launch we just skip it.
    const MAX_REFINE = clampInt(process.env.REFINE_ITERATIONS, 3, 0, 6);
    const TARGET_SCORE = clampFloat(process.env.REFINE_TARGET_SCORE, 0.92, 0, 1);
    // Wall-clock budget so refinement can't push us past Vercel's 5min cap.
    const REFINE_BUDGET_MS = clampInt(
      process.env.REFINE_BUDGET_MS,
      210_000,
      30_000,
      270_000
    );
    const refineIterations: RefinementIteration[] = [];
    let bestPage: GeneratedCode | null = unifiedPage;
    let bestScore = -1;
    let bestIteration = 0;
    let stopReason: RefinementSummary["stopReason"] = MAX_REFINE > 0
      ? "max_iterations"
      : "disabled";

    if (unifiedPage && currentTokenForm && MAX_REFINE > 0) {
      const refineStart = Date.now();
      console.log(
        `[refine] starting verification loop: max=${MAX_REFINE} target=${TARGET_SCORE} budget=${REFINE_BUDGET_MS}ms`
      );
      // Outer loop: iteration 0 == score the initial output, iterations
      // 1..N == refine then re-score. We always at least *score* the
      // initial output so the user gets a number.
      for (let i = 0; i <= MAX_REFINE; i++) {
        if (Date.now() - refineStart > REFINE_BUDGET_MS) {
          console.log("[refine] budget exhausted, stopping");
          stopReason = "max_iterations";
          break;
        }
        // a) Render the current candidate to PNG.
        const docHtml = buildFullDocument(unifiedPage.html, unifiedPage.css);
        const rendered = await renderHtmlToPng(
          docHtml,
          source.width,
          source.height
        );
        if (!rendered) {
          console.log(
            "[refine] renderer unavailable — skipping refinement loop"
          );
          stopReason = "renderer_unavailable";
          refineIterations.push({
            iteration: i,
            score: 0,
            diffPixels: 0,
            totalPixels: source.width * source.height,
            elapsedMs: Date.now() - refineStart,
            outcome: "skipped",
            note: "Headless renderer (puppeteer/Chromium) not available.",
          });
          break;
        }

        // b) Diff against the source image.
        let diff;
        try {
          diff = await pixelDiff({
            sourcePng: source.buffer,
            renderedPng: rendered.png,
            hotRegionCount: 4,
            tileGrid: 8,
            threshold: 0.18,
          });
        } catch (err) {
          console.warn("[refine] pixelDiff failed:", err);
          stopReason = "errored";
          refineIterations.push({
            iteration: i,
            score: 0,
            diffPixels: 0,
            totalPixels: source.width * source.height,
            elapsedMs: Date.now() - refineStart,
            outcome: "errored",
            note: err instanceof Error ? err.message : "diff error",
          });
          break;
        }

        const elapsedMs = Date.now() - refineStart;
        const isInitial = i === 0;
        refineIterations.push({
          iteration: i,
          score: diff.score,
          diffPixels: diff.diffPixels,
          totalPixels: diff.totalPixels,
          elapsedMs,
          outcome: isInitial ? "initial" : "refined",
          // Carry the diff + render only on the latest iteration; we
          // patch this each pass so the response stays small.
          diffOverlay: `data:image/png;base64,${diff.diffPng.toString("base64")}`,
          renderedPreview: `data:image/png;base64,${rendered.png.toString("base64")}`,
        });
        // Drop the heavy data URLs from earlier iterations so only the
        // latest one carries them.
        for (let k = 0; k < refineIterations.length - 1; k++) {
          refineIterations[k].diffOverlay = undefined;
          refineIterations[k].renderedPreview = undefined;
        }

        const prevScore =
          refineIterations.length >= 2
            ? refineIterations[refineIterations.length - 2].score
            : null;
        const delta =
          prevScore != null ? diff.score - prevScore : null;
        if (diff.score > bestScore) {
          bestScore = diff.score;
          bestIteration = i;
          bestPage = unifiedPage;
        }
        const deltaStr =
          delta == null
            ? ""
            : ` Δ${delta >= 0 ? "+" : ""}${(delta * 100).toFixed(2)}%`;
        const bestStr =
          bestIteration === i
            ? " (new best)"
            : ` (best is iter ${bestIteration} @ ${(bestScore * 100).toFixed(2)}%)`;
        console.log(
          `[refine] iter=${i} score=${(diff.score * 100).toFixed(2)}%${deltaStr}${bestStr} hot_regions=${diff.hotRegions.length} elapsed=${elapsedMs}ms`
        );

        // c) Stop conditions BEFORE we attempt another refinement pass.
        if (diff.score >= TARGET_SCORE) {
          stopReason = "target_met";
          console.log(`[refine] target ${TARGET_SCORE} met — stopping`);
          break;
        }
        if (i >= MAX_REFINE) {
          stopReason = "max_iterations";
          break;
        }
        if (Date.now() - refineStart > REFINE_BUDGET_MS) {
          stopReason = "max_iterations";
          break;
        }

        // d) Crop the worst regions from BOTH the source and the render
        //    so the model gets side-by-side material to compare.
        const hotRegions: RefineHotRegion[] = [];
        for (const region of diff.hotRegions) {
          try {
            const srcCrop = await cropToBase64(source, region);
            const renderedSource = {
              buffer: rendered.png,
              width: source.width,
              height: source.height,
              mediaType: "image/png" as const,
            };
            const renCrop = await cropToBase64(renderedSource, region);
            hotRegions.push({
              bbox: { x: region.x, y: region.y, width: region.width, height: region.height },
              sourceCropBase64: srcCrop.base64,
              renderCropBase64: renCrop.base64,
              mismatch: region.mismatch,
            });
          } catch (err) {
            console.warn("[refine] hot-region crop failed, skipping:", err);
          }
        }

        // e) Ask the model to refine. Non-fatal: on error we keep the
        //    best output so far and stop.
        try {
          const refined = await refineUnifiedPage({
            iteration: i + 1,
            previousScore: diff.score,
            previous: currentTokenForm,
            fullImageBase64: baseImageBase64,
            fullImageMediaType: source.mediaType,
            fullImageWidth: source.width,
            fullImageHeight: source.height,
            renderedImageBase64: rendered.png.toString("base64"),
            diffImageBase64: diff.diffPng.toString("base64"),
            hotRegions,
            components: componentRefs,
            pdfText,
            positionalText,
            paletteSummary: fullPaletteSummary,
            suggestedFontStacks,
          });
          currentTokenForm = refined;
          const inflated = inlineImageTokens(refined, componentRefs);
          unifiedPage = inflated.code;
          imageTokensReplaced += inflated.replaced;
          step(
            `refined unified page (pass ${i + 1}, image tokens replaced this pass: ${inflated.replaced})`,
            started
          );
        } catch (err) {
          console.warn(`[refine] pass ${i + 1} failed:`, err);
          stopReason = "errored";
          break;
        }
      }
    }

    // Fall back to whichever candidate scored highest. If the renderer
    // never worked, bestPage is still the initial unifiedPage.
    if (bestPage) unifiedPage = bestPage;

    const refinement: RefinementSummary = {
      enabled: MAX_REFINE > 0,
      iterations: refineIterations,
      bestScore: bestScore < 0 ? 0 : bestScore,
      bestIteration,
      stopReason,
    };

    const payload: AnalyzeResponse = {
      imageWidth: source.width,
      imageHeight: source.height,
      fullImage: `data:image/png;base64,${baseImageBase64}`,
      pdfTextPreview: pdfText.slice(0, 1200),
      components: componentsForResponse,
      unifiedPage,
      unifiedError,
      grounding: {
        pageBackgroundHex: tokensPerComponent.pageBackgroundHex,
        paletteHex: tokensPerComponent.palette.map((p) => p.hex),
        suggestedFontStacks,
        matchedPageNumber: matchedPage?.pageNumber ?? 0,
        pdfPageCount: pdfReport.pageCount,
        embeddedImageCount,
        hasTextLayer: !!matchedPage?.hasTextLayer,
        imageTokensReplaced,
      },
      refinement,
    };

    console.log(`[analyze] done in ${Date.now() - started}ms`);
    return NextResponse.json(payload);
  } catch (err) {
    console.error("[analyze] fatal error:", err);
    const message =
      err instanceof Error ? err.message : "Unexpected server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
