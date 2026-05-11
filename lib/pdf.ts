/**
 * PDF extraction backed by pdfjs-dist.
 *
 * Compared to the previous `pdf-parse`-based extractor this returns a much
 * richer view of the PDF that lets the vision model stop guessing at:
 *   - Where the text *is* (positional text runs in page coordinates).
 *   - Which fonts are used (so we can map to Google Fonts).
 *   - How many embedded raster images the page contains and at what
 *     dimensions (so the model knows to use real <img> tags rather than
 *     filling regions with placehold.co URLs).
 *
 * The legacy ESM build is loaded with a fake worker (`disableWorker`)
 * so it runs in Node without a real Web Worker context.
 */

// pdfjs-dist v4 has no proper TS shim for the legacy ESM build path.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyPdfJs = any;

let _pdfjs: Promise<AnyPdfJs> | null = null;
async function loadPdfJs(): Promise<AnyPdfJs> {
  if (!_pdfjs) {
    _pdfjs = (async () => {
      const mod = await import("pdfjs-dist/legacy/build/pdf.mjs");
      // Disable the worker — pdfjs has a fake-worker fallback that runs
      // inline on the main thread, which is what we want under Node.
      mod.GlobalWorkerOptions.workerSrc = "";
      return mod;
    })();
  }
  return _pdfjs;
}

export type TextRun = {
  /** UTF-8 text */
  text: string;
  /** Source-coordinate space, top-left origin, page-pixel units. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Approximate font size in CSS pixels at scale=1. */
  fontSize: number;
  /** Whatever pdfjs reports — usually a generic name like "Helvetica". */
  fontFamily: string;
  /** True if the font's style says italic. */
  italic: boolean;
  /** True if the font's name suggests bold weight (heuristic). */
  bold: boolean;
};

export type EmbeddedImage = {
  /** Width in source pixels of the decoded image. */
  width: number;
  height: number;
  /** Where pdfjs reported the image stream came from (best-effort). */
  kind: string;
};

export type PdfPageReport = {
  pageIndex: number; // 0-based
  pageNumber: number; // 1-based, like the UI shows
  width: number;
  height: number;
  text: string;        // joined text dump, used by the analyze prompt
  textRuns: TextRun[]; // positional runs
  fonts: string[];     // distinct font family names on this page
  images: EmbeddedImage[];
  hasTextLayer: boolean;
};

export type PdfReport = {
  /** Number of pages in the PDF. */
  pageCount: number;
  /** All pages, in PDF order. Each carries its own text + measurements. */
  pages: PdfPageReport[];
  /** Best-guess match for the uploaded image (by aspect ratio + size). */
  matchedPageIndex: number;
};

/**
 * Pull text + styling + image metadata for every page in the PDF.
 */
export async function reportPdf(
  bytes: ArrayBuffer,
  imageWidth?: number,
  imageHeight?: number
): Promise<PdfReport> {
  return await withTimeout(
    (async (): Promise<PdfReport> => {
      try {
        const pdfjs = await loadPdfJs();
        const loadingTask = pdfjs.getDocument({
          data: new Uint8Array(bytes),
          // Don't fetch standard fonts from a CDN under Node.
          useSystemFonts: false,
          disableFontFace: true,
          isEvalSupported: false,
          // Keep memory pressure bounded.
          stopAtErrors: false,
        });
        const doc = await loadingTask.promise;
        const pageCount: number = doc.numPages;
        const pages: PdfPageReport[] = [];
        for (let p = 1; p <= pageCount; p++) {
          try {
            pages.push(await analyzePage(pdfjs, doc, p));
          } catch (err) {
            console.warn(`[pdf] page ${p} extraction failed:`, err);
            pages.push(emptyPage(p));
          }
        }
        try {
          await doc.cleanup();
          await doc.destroy();
        } catch {
          // best-effort cleanup
        }
        const matchedPageIndex = pickPageForImage(pages, imageWidth, imageHeight);
        return {
          pageCount,
          pages,
          matchedPageIndex,
        };
      } catch (err) {
        console.warn("[pdf] full extraction failed:", err);
        return { pageCount: 0, pages: [], matchedPageIndex: 0 };
      }
    })(),
    20_000,
    { pageCount: 0, pages: [], matchedPageIndex: 0 }
  );
}

function emptyPage(pageNumber: number): PdfPageReport {
  return {
    pageIndex: pageNumber - 1,
    pageNumber,
    width: 0,
    height: 0,
    text: "",
    textRuns: [],
    fonts: [],
    images: [],
    hasTextLayer: false,
  };
}

async function analyzePage(
  pdfjs: AnyPdfJs,
  doc: AnyPdfJs,
  pageNumber: number
): Promise<PdfPageReport> {
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const pageWidth = viewport.width;
  const pageHeight = viewport.height;

  // ---- Text content with positions -----------------------------------
  const textContent = await page.getTextContent({
    includeMarkedContent: false,
    disableNormalization: false,
  });
  const styles: Record<string, AnyPdfJs> = textContent.styles || {};
  const runs: TextRun[] = [];
  const textParts: string[] = [];
  const distinctFonts = new Set<string>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const item of (textContent.items as any[])) {
    if (!item || typeof item.str !== "string") continue;
    const str: string = item.str;
    if (str.length === 0 && !item.hasEOL) continue;
    if (str.length > 0) textParts.push(str);
    if (item.hasEOL) textParts.push("\n");

    // pdfjs gives a 6-element transform [a, b, c, d, e, f] in the PDF
    // coordinate system whose origin is the *bottom* left. We translate
    // to image-style top-left coordinates by flipping the y-axis.
    const transform: number[] | undefined = item.transform;
    if (!transform || transform.length < 6) continue;
    const a = transform[0];
    const d = transform[3];
    const e = transform[4];
    const f = transform[5];
    const fontSize = Math.abs(d) || Math.abs(a) || 0;
    const x = e;
    const yBottom = f;
    const width = item.width || str.length * fontSize * 0.5;
    const height = item.height || fontSize;
    const yTop = pageHeight - yBottom - height;

    const styleKey: string = item.fontName || "";
    const style = styles[styleKey] || {};
    const fontFamily: string = style.fontFamily || styleKey || "unknown";
    if (fontFamily) distinctFonts.add(fontFamily);
    const italic: boolean = !!style.italic || /italic|oblique/i.test(fontFamily);
    const bold: boolean = !!style.bold || /bold|black|heavy/i.test(fontFamily);

    runs.push({
      text: str,
      x,
      y: yTop,
      width,
      height,
      fontSize,
      fontFamily,
      italic,
      bold,
    });
  }

  // ---- Embedded raster images ----------------------------------------
  const images: EmbeddedImage[] = [];
  try {
    const opList = await page.getOperatorList();
    const OPS = pdfjs.OPS as Record<string, number>;
    const imageOps = new Set<number>(
      [OPS.paintImageXObject, OPS.paintImageXObjectRepeat, OPS.paintInlineImageXObject].filter(
        (n) => typeof n === "number"
      ) as number[]
    );
    const seenNames = new Set<string>();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const fnArray: number[] = (opList as any).fnArray || [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const argsArray: any[] = (opList as any).argsArray || [];
    for (let i = 0; i < fnArray.length; i++) {
      if (!imageOps.has(fnArray[i])) continue;
      const args = argsArray[i] || [];
      // For paintImageXObject the first arg is the image name; for
      // paintInlineImageXObject the first arg is the image dict directly.
      const first = args[0];
      if (typeof first === "string") {
        if (seenNames.has(first)) continue;
        seenNames.add(first);
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const img: any = page.objs?.has?.(first) ? page.objs.get(first) : null;
          if (img && img.width && img.height) {
            images.push({
              width: img.width,
              height: img.height,
              kind: img.kind || "image",
            });
          }
        } catch {
          // image not yet resolved — ignore
        }
      } else if (first && first.width && first.height) {
        images.push({
          width: first.width,
          height: first.height,
          kind: first.kind || "inline",
        });
      }
    }
  } catch (err) {
    console.warn(`[pdf] page ${pageNumber} image scan failed:`, err);
  }

  const text = textParts.join("").replace(/\s+\n/g, "\n").trim();
  return {
    pageIndex: pageNumber - 1,
    pageNumber,
    width: pageWidth,
    height: pageHeight,
    text,
    textRuns: runs,
    fonts: [...distinctFonts],
    images,
    hasTextLayer: text.length > 0,
  };
}

/**
 * Pick the page that best matches the user's uploaded image.
 *
 * We use a cheap aspect-ratio + size heuristic. This is correct for the
 * common "uniform-format document, user uploaded one of its pages" case
 * and degrades gracefully for everything else (just returns page 0).
 */
function pickPageForImage(
  pages: PdfPageReport[],
  imageWidth?: number,
  imageHeight?: number
): number {
  if (pages.length === 0) return 0;
  if (!imageWidth || !imageHeight) return 0;
  const targetAspect = imageWidth / imageHeight;
  let bestIdx = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    if (!p.width || !p.height) continue;
    const aspect = p.width / p.height;
    const score = Math.abs(aspect - targetAspect) / targetAspect;
    if (score < bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Backwards-compatible string-only extractor. Used by callers who only
 * need a flat text dump.
 */
export async function extractPdfText(bytes: ArrayBuffer): Promise<string> {
  const report = await reportPdf(bytes);
  return report.pages.map((p) => p.text).join("\n\n").trim();
}

/**
 * Pretty-print a page's positional text for inclusion in a prompt. We
 * group runs into rough lines (by y-bucket) so the model sees something
 * that resembles the visual reading order rather than a soup of runs.
 */
export function formatPositionalText(page: PdfPageReport, maxRuns = 80): string {
  if (page.textRuns.length === 0) return "(no text layer)";
  const sorted = [...page.textRuns].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: TextRun[][] = [];
  for (const run of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last[0].y - run.y) < Math.max(2, run.fontSize * 0.5)) {
      last.push(run);
    } else {
      lines.push([run]);
    }
  }
  const out: string[] = [];
  let used = 0;
  for (const line of lines) {
    if (used >= maxRuns) {
      out.push(`… (${page.textRuns.length - used} more runs truncated)`);
      break;
    }
    line.sort((a, b) => a.x - b.x);
    const merged = line.map((r) => r.text).join(" ").replace(/\s+/g, " ").trim();
    if (!merged) continue;
    const first = line[0];
    out.push(
      `  @(${Math.round(first.x)},${Math.round(first.y)}) size=${first.fontSize.toFixed(1)} ${
        first.bold ? "bold " : ""
      }${first.italic ? "italic " : ""}font="${first.fontFamily}" :: ${merged}`
    );
    used += line.length;
  }
  return out.join("\n");
}

/**
 * Return font names mapped to suggested Google Font equivalents (or the
 * font itself if it's already a known web font). This is a heuristic
 * mapping — the model still gets the raw list and decides what to use.
 */
export function suggestWebFonts(fonts: string[]): string[] {
  const SUGGESTIONS: Record<string, string> = {
    helvetica: "Inter, system-ui, sans-serif",
    arial: "Inter, system-ui, sans-serif",
    "times new roman": '"Source Serif 4", Georgia, serif',
    times: '"Source Serif 4", Georgia, serif',
    georgia: "Georgia, serif",
    courier: '"JetBrains Mono", "Courier New", monospace',
    "courier new": '"JetBrains Mono", "Courier New", monospace',
    verdana: "Inter, system-ui, sans-serif",
    "trebuchet ms": "Inter, system-ui, sans-serif",
    palatino: '"Source Serif 4", Georgia, serif',
    garamond: '"EB Garamond", Georgia, serif',
    consolas: '"JetBrains Mono", monospace',
    inter: "Inter, system-ui, sans-serif",
    roboto: "Roboto, system-ui, sans-serif",
    "open sans": '"Open Sans", system-ui, sans-serif',
    montserrat: "Montserrat, system-ui, sans-serif",
    poppins: "Poppins, system-ui, sans-serif",
    lato: "Lato, system-ui, sans-serif",
    raleway: "Raleway, system-ui, sans-serif",
    nunito: "Nunito, system-ui, sans-serif",
  };
  const out = new Set<string>();
  for (const raw of fonts) {
    const key = raw
      .toLowerCase()
      .replace(/[-,].*$/, "")
      .replace(/(mt|ms|psmt|bold|italic|oblique|black|heavy|light|regular)/g, "")
      .trim();
    out.add(SUGGESTIONS[key] || raw);
  }
  return [...out];
}

async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  fallback: T
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => {
          console.warn(`[pdf] extraction timed out after ${ms}ms`);
          resolve(fallback);
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
