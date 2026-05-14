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
      // Polyfill the DOM globals pdfjs's canvas renderer expects BEFORE
      // we import pdfjs itself. pdfjs prints "Cannot polyfill X" at
      // load time if these are missing and then throws ReferenceError
      // mid-render. We load @napi-rs/canvas first so we can give pdfjs
      // matching globals from the very start.
      await installCanvasGlobals();

      const mod = await import("pdfjs-dist/legacy/build/pdf.mjs");
      // pdfjs v4 always requires a worker. Under Node we don't spawn a
      // real Web Worker; pdfjs has a "fake worker" code path that runs
      // worker logic on the main thread, but it still needs to load
      // the worker module. We do that with a side-effect import, then
      // (defensively) point GlobalWorkerOptions.workerSrc at the resolved
      // file path via Node's fs layout. createRequire(import.meta.url)
      // can't be trusted here because pdfjs is bundled by Next's webpack
      // and import.meta.url then refers to a webpack chunk URL.
      if (!mod.GlobalWorkerOptions.workerSrc) {
        // Side-effect import: evaluates pdf.worker.mjs and installs the
        // worker globals pdfjs's fake-worker fallback looks for.
        try {
          // @ts-expect-error - worker module has no bundled types
          await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
        } catch (err) {
          console.warn(
            "[pdf] side-effect import of pdf.worker.mjs failed:",
            err
          );
        }
        // Belt-and-braces: also set workerSrc to an absolute filesystem
        // path so anything that re-checks it (e.g. a future getDocument
        // call after this module is re-evaluated) still works.
        try {
          const path = await import("path");
          const fs = await import("fs");
          const candidates = [
            // Standard layout (most installs)
            path.resolve(
              process.cwd(),
              "node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"
            ),
            // Monorepo / hoisted layout
            path.resolve(
              process.cwd(),
              "../node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"
            ),
          ];
          const workerPath = candidates.find((p) => fs.existsSync(p));
          if (workerPath) {
            mod.GlobalWorkerOptions.workerSrc = workerPath;
            console.log(`[pdf] worker registered at ${workerPath}`);
          } else {
            console.warn(
              "[pdf] could not locate pdf.worker.mjs on disk; relying on side-effect import only"
            );
          }
        } catch (err) {
          console.warn("[pdf] worker path resolution failed:", err);
        }
      }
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
        // IMPORTANT: clone the buffer before handing it to pdfjs. pdfjs
        // marks the data buffer as "transferable" when it sends it to
        // the worker, which detaches the original ArrayBuffer in the
        // caller. If the same `bytes` is then reused for another pdfjs
        // call (e.g. renderPdfPage + reportPdf back-to-back from the
        // same route), the second call sees a detached buffer and
        // throws. A fresh copy guarantees each call owns its data.
        const dataCopy = new Uint8Array(bytes.slice(0));
        const loadingTask = pdfjs.getDocument({
          data: dataCopy,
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
 * Canvas factory adaptor between pdfjs-dist and @napi-rs/canvas.
 *
 * pdfjs v4 takes `CanvasFactory` as a class (which it instantiates
 * internally with no args), not an instance. That means we can't keep
 * the createCanvas reference on the factory itself — it has to live
 * at module scope. We populate it lazily the first time someone calls
 * `renderPdfPage` and reuse it after that.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _createCanvas: ((w: number, h: number) => any) | null = null;

/**
 * Install the DOM globals pdfjs's canvas renderer expects. pdfjs touches
 * `Path2D`, `DOMMatrix`, `ImageData`, `DOMPoint`, `DOMRect` as bare
 * identifiers at render time; if they aren't on globalThis we get
 * `ReferenceError: Path2D is not defined` mid-render. @napi-rs/canvas
 * ships Path2D + ImageData; we supply minimal in-house shims for
 * DOMMatrix / DOMPoint / DOMRect since @napi-rs/canvas v1 omits them.
 *
 * Safe to call repeatedly — each global is only set if currently
 * undefined.
 */
let _globalsInstalled = false;
async function installCanvasGlobals(): Promise<void> {
  if (_globalsInstalled) return;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const canvasMod: any = await import("@napi-rs/canvas");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const g = globalThis as any;

  const direct: Array<[string, unknown]> = [
    ["Path2D", canvasMod.Path2D],
    ["ImageData", canvasMod.ImageData],
  ];
  for (const [name, impl] of direct) {
    if (impl && typeof g[name] === "undefined") {
      g[name] = impl;
    }
  }

  // Minimal 2D DOMMatrix shim — only the surface pdfjs's canvas
  // renderer uses (a/b/c/d/e/f accessors, multiply, translate, scale,
  // invertSelf-ish behaviour). Sufficient to keep pdfjs happy when
  // @napi-rs/canvas doesn't supply a real one.
  if (typeof g.DOMMatrix === "undefined") {
    class DOMMatrixShim {
      a = 1;
      b = 0;
      c = 0;
      d = 1;
      e = 0;
      f = 0;
      constructor(init?: number[] | string) {
        if (Array.isArray(init) && init.length >= 6) {
          this.a = init[0];
          this.b = init[1];
          this.c = init[2];
          this.d = init[3];
          this.e = init[4];
          this.f = init[5];
        }
      }
      multiply(o: DOMMatrixShim): DOMMatrixShim {
        const r = new DOMMatrixShim();
        r.a = this.a * o.a + this.c * o.b;
        r.b = this.b * o.a + this.d * o.b;
        r.c = this.a * o.c + this.c * o.d;
        r.d = this.b * o.c + this.d * o.d;
        r.e = this.a * o.e + this.c * o.f + this.e;
        r.f = this.b * o.e + this.d * o.f + this.f;
        return r;
      }
      translate(tx: number, ty: number): DOMMatrixShim {
        const r = new DOMMatrixShim([this.a, this.b, this.c, this.d, this.e, this.f]);
        r.e = this.a * tx + this.c * ty + this.e;
        r.f = this.b * tx + this.d * ty + this.f;
        return r;
      }
      scale(sx: number, sy?: number): DOMMatrixShim {
        const _sy = sy ?? sx;
        const r = new DOMMatrixShim([this.a, this.b, this.c, this.d, this.e, this.f]);
        r.a *= sx;
        r.b *= sx;
        r.c *= _sy;
        r.d *= _sy;
        return r;
      }
      inverse(): DOMMatrixShim {
        const det = this.a * this.d - this.b * this.c;
        const r = new DOMMatrixShim();
        if (det === 0) return r;
        r.a = this.d / det;
        r.b = -this.b / det;
        r.c = -this.c / det;
        r.d = this.a / det;
        r.e = (this.c * this.f - this.d * this.e) / det;
        r.f = (this.b * this.e - this.a * this.f) / det;
        return r;
      }
      get is2D() {
        return true;
      }
      get isIdentity() {
        return (
          this.a === 1 &&
          this.b === 0 &&
          this.c === 0 &&
          this.d === 1 &&
          this.e === 0 &&
          this.f === 0
        );
      }
    }
    g.DOMMatrix = DOMMatrixShim;
  }
  if (typeof g.DOMPoint === "undefined") {
    g.DOMPoint = class DOMPointShim {
      x: number;
      y: number;
      z: number;
      w: number;
      constructor(x = 0, y = 0, z = 0, w = 1) {
        this.x = x;
        this.y = y;
        this.z = z;
        this.w = w;
      }
    };
  }
  if (typeof g.DOMRect === "undefined") {
    g.DOMRect = class DOMRectShim {
      x: number;
      y: number;
      width: number;
      height: number;
      constructor(x = 0, y = 0, width = 0, height = 0) {
        this.x = x;
        this.y = y;
        this.width = width;
        this.height = height;
      }
      get top() {
        return this.y;
      }
      get left() {
        return this.x;
      }
      get right() {
        return this.x + this.width;
      }
      get bottom() {
        return this.y + this.height;
      }
    };
  }
  _globalsInstalled = true;
  console.log("[pdf] installed canvas DOM globals (Path2D, DOMMatrix, …)");
}

async function ensureCanvasFactory(): Promise<void> {
  if (_createCanvas) return;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const canvasMod: any = await import("@napi-rs/canvas");
  _createCanvas = canvasMod.createCanvas;
  await installCanvasGlobals();
}

class NodeCanvasFactory {
  create(width: number, height: number) {
    if (!_createCanvas) {
      throw new Error(
        "NodeCanvasFactory: @napi-rs/canvas not initialised — call ensureCanvasFactory() first"
      );
    }
    const canvas = _createCanvas(width, height);
    return { canvas, context: canvas.getContext("2d") };
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  reset(canvasAndContext: any, width: number, height: number) {
    canvasAndContext.canvas.width = width;
    canvasAndContext.canvas.height = height;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  destroy(canvasAndContext: any) {
    if (canvasAndContext.canvas) {
      canvasAndContext.canvas.width = 0;
      canvasAndContext.canvas.height = 0;
    }
    canvasAndContext.canvas = null;
    canvasAndContext.context = null;
  }
}

export type RenderedPage = {
  /** PNG bytes of the rendered page. */
  png: Buffer;
  /** Rendered width in pixels (= pdfPageWidth * scale, rounded). */
  width: number;
  /** Rendered height in pixels. */
  height: number;
  /** 1-based page number that was rendered. */
  pageNumber: number;
  /** Effective render scale used (may differ from requested if clamped). */
  scale: number;
  /** Total pages in the PDF (so the UI can show "page X of Y"). */
  pageCount: number;
};

/**
 * Render a specific page of a PDF to a PNG buffer using pdfjs-dist +
 * @napi-rs/canvas. Returns null on failure (e.g. corrupted PDF, missing
 * native canvas binary). The caller can treat null as "fall back to
 * requiring an image upload."
 *
 * `scale` controls render DPI: scale=1 yields the page's natural pt-size
 * (1 pt = 1 px in pdfjs), scale=2 yields 2x for crisp text. The result
 * is also clamped to a 2200px long edge so we don't blow up memory on
 * giant pages.
 */
export async function renderPdfPage(
  bytes: ArrayBuffer,
  pageIndex = 0,
  scale = 2
): Promise<RenderedPage | null> {
  return await withTimeout(
    (async (): Promise<RenderedPage | null> => {
      try {
        const pdfjs = await loadPdfJs();
        await ensureCanvasFactory();

        // Defensive copy of the input buffer — pdfjs may transfer the
        // underlying ArrayBuffer to its worker, detaching the caller's
        // copy. See the matching note in reportPdf for context.
        const dataCopy = new Uint8Array(bytes.slice(0));
        const loadingTask = pdfjs.getDocument({
          data: dataCopy,
          useSystemFonts: false,
          disableFontFace: true,
          isEvalSupported: false,
          stopAtErrors: false,
          // pdfjs v4 takes a CLASS here, not an instance. It news up the
          // factory itself when it needs a canvas. The class has zero
          // constructor args and looks up the createCanvas function from
          // module-level state we just populated.
          CanvasFactory: NodeCanvasFactory,
        });
        const doc = await loadingTask.promise;
        const pageCount: number = doc.numPages;
        const safeIndex = Math.max(0, Math.min(pageIndex, pageCount - 1));
        const pageNumber = safeIndex + 1;

        const page = await doc.getPage(pageNumber);

        // Clamp the scale so neither dimension exceeds ~2200px on the
        // long edge; loadImageFromBytes will further cap at 1600.
        const base = page.getViewport({ scale: 1 });
        const longEdge = Math.max(base.width, base.height);
        const maxAllowedScale = 2200 / longEdge;
        const effectiveScale = Math.max(
          1,
          Math.min(scale, Math.max(1, maxAllowedScale))
        );
        const viewport = page.getViewport({ scale: effectiveScale });

        const factory = new NodeCanvasFactory();
        const cac = factory.create(viewport.width, viewport.height);
        // Paint white background — many PDFs assume a white canvas and
        // pdfjs's default is transparent.
        cac.context.fillStyle = "#ffffff";
        cac.context.fillRect(0, 0, viewport.width, viewport.height);

        await page.render({
          canvasContext: cac.context,
          viewport,
        }).promise;

        const png: Buffer = cac.canvas.toBuffer("image/png");

        try {
          factory.destroy(cac);
          await doc.cleanup();
          await doc.destroy();
        } catch {
          /* best-effort cleanup */
        }

        return {
          png,
          width: Math.round(viewport.width),
          height: Math.round(viewport.height),
          pageNumber,
          scale: effectiveScale,
          pageCount,
        };
      } catch (err) {
        console.warn("[pdf] renderPdfPage failed:", err);
        return null;
      }
    })(),
    30_000,
    null
  );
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
