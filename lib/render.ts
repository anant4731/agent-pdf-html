/**
 * Headless rendering of generated HTML/CSS into a PNG buffer.
 *
 * Used by the verification loop in app/api/analyze/route.ts to capture
 * the rendered preview at the source image's pixel size, so it can be
 * pixel-diffed against the source.
 *
 * Puppeteer is loaded lazily and the browser instance is cached for
 * the lifetime of the Node process — launching Chromium is the
 * dominant cost (1-3s) and we don't want to pay it on every iteration
 * inside a single request.
 */

import sharp from "sharp";

// We don't import puppeteer types statically — keeping the import dynamic
// lets the rest of the route still work even if puppeteer isn't installed
// or fails to launch (no Chromium available in the environment).
type AnyPuppeteer = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  default: any;
};

let _browser: Promise<unknown> | null = null;
let _puppeteer: AnyPuppeteer | null = null;

async function loadPuppeteer(): Promise<AnyPuppeteer> {
  if (_puppeteer) return _puppeteer;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  _puppeteer = (await import("puppeteer")) as any;
  return _puppeteer!;
}

async function getBrowser(): Promise<unknown> {
  if (_browser) {
    try {
      return await _browser;
    } catch {
      // Previous launch errored; fall through to a fresh attempt.
      _browser = null;
    }
  }
  const puppeteer = await loadPuppeteer();
  // If the user set PUPPETEER_EXECUTABLE_PATH (e.g. pointing at a system
  // Chrome / Chromium / Edge install), use that instead of Puppeteer's
  // bundled Chromium. Lets people skip the ~170MB download.
  const executablePath =
    process.env.PUPPETEER_EXECUTABLE_PATH ||
    process.env.CHROME_PATH ||
    undefined;
  if (executablePath) {
    console.log(`[render] using executable at ${executablePath}`);
  }
  _browser = puppeteer.default.launch({
    headless: true,
    executablePath,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      // Don't try to download / fetch fonts that aren't already there.
      "--font-render-hinting=none",
    ],
  });
  return _browser;
}

/** Tear down the cached browser. Call from a graceful-shutdown hook. */
export async function closeRenderer(): Promise<void> {
  const promise = _browser;
  _browser = null;
  if (promise) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const browser = (await promise) as any;
      await browser.close();
    } catch {
      /* ignore */
    }
  }
}

export type RenderResult = {
  /** PNG bytes at exactly width × height. */
  png: Buffer;
  /** Whether the page rendered something visibly different from blank. */
  ok: boolean;
};

/**
 * Render the given full HTML document to a PNG buffer at exactly
 * `width × height` pixels. Returns null if Chromium can't launch in
 * this environment — caller should treat that as "skip refinement."
 */
export async function renderHtmlToPng(
  doc: string,
  width: number,
  height: number,
  timeoutMs = 25_000
): Promise<RenderResult | null> {
  let browser: unknown;
  try {
    browser = await getBrowser();
  } catch (err) {
    console.warn("[render] puppeteer launch failed:", err);
    _browser = null;
    return null;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const b = browser as any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let page: any = null;
  try {
    page = await b.newPage();
    await page.setViewport({
      width: Math.max(320, Math.round(width)),
      height: Math.max(320, Math.round(height)),
      deviceScaleFactor: 1,
    });

    // `networkidle0` is far too strict here: the generated HTML almost
    // always pulls a Google Font via @import + several placehold.co
    // images, and the connection pool never reaches zero pending. We
    // wait for DOMContentLoaded only, then race resource-readiness
    // against bounded timeouts so we screenshot in <10s either way.
    await page.setContent(doc, {
      waitUntil: "domcontentloaded",
      timeout: Math.min(timeoutMs, 15_000),
    });

    // Wait for fonts.ready, but no more than 4s. If a font never resolves
    // (e.g. the user's network blocks fonts.googleapis.com), proceed
    // anyway — we'll diff against whatever fallback rendered.
    await Promise.race([
      page
        .evaluate(() => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const d = (globalThis as any).document;
          return d?.fonts?.ready ? d.fonts.ready : null;
        })
        .catch(() => null),
      new Promise((resolve) => setTimeout(resolve, 4_000)),
    ]);

    // Wait for already-decoded <img> tags too, capped at 4s. Broken
    // images don't block — `decode()` rejects, which we swallow.
    await Promise.race([
      page
        .evaluate(async () => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const d = (globalThis as any).document;
          if (!d) return;
          const imgs = Array.from(
            d.querySelectorAll("img")
          ) as HTMLImageElement[];
          await Promise.all(
            imgs.map((img) =>
              img.complete && img.naturalWidth > 0
                ? Promise.resolve()
                : img
                    .decode()
                    .catch(() => undefined)
            )
          );
        })
        .catch(() => null),
      new Promise((resolve) => setTimeout(resolve, 4_000)),
    ]);

    // Capture the FULL document, not a viewport-clipped window. Then we
    // normalise the result to exactly width × height by either:
    //   - extracting the top `height` rows if the render is taller, OR
    //   - padding the bottom with white if the render is shorter.
    //
    // This matters: a viewport-clipped screenshot fills the unfilled
    // bottom with whatever the previous frame had (often white), and the
    // diff then thinks the model "missed the bottom of the page" when
    // really the model's content just laid out compactly. Padding with
    // an explicit white rectangle keeps the signal honest — the diff
    // *correctly* flags the bottom as content the source has but the
    // render doesn't, and the model has a clear signal to fix it.
    const fullPng = (await page.screenshot({
      type: "png",
      omitBackground: false,
      fullPage: true,
    })) as Buffer;

    const targetW = Math.max(1, Math.round(width));
    const targetH = Math.max(1, Math.round(height));
    const meta = await sharp(fullPng).metadata();
    const renderedW = meta.width ?? targetW;
    const renderedH = meta.height ?? targetH;

    // Step 1: ensure width matches by resizing only horizontally if needed.
    // Browser scrollbars or edge cases can leave the screenshot a few px
    // off the requested width.
    let normalised: Buffer = fullPng;
    if (renderedW !== targetW) {
      normalised = await sharp(normalised)
        .resize({ width: targetW, fit: "fill" })
        .png()
        .toBuffer();
    }
    const meta2 = await sharp(normalised).metadata();
    const adjustedH = meta2.height ?? renderedH;

    // Step 2: match the target height with extract OR extend.
    if (adjustedH > targetH) {
      normalised = await sharp(normalised)
        .extract({ left: 0, top: 0, width: targetW, height: targetH })
        .png()
        .toBuffer();
    } else if (adjustedH < targetH) {
      normalised = await sharp(normalised)
        .extend({
          top: 0,
          bottom: targetH - adjustedH,
          left: 0,
          right: 0,
          background: { r: 255, g: 255, b: 255, alpha: 1 },
        })
        .png()
        .toBuffer();
    }

    console.log(
      `[render] rendered=${renderedW}x${renderedH} → normalised to ${targetW}x${targetH} (${
        adjustedH > targetH
          ? "clipped " + (adjustedH - targetH) + "px"
          : adjustedH < targetH
          ? "padded " + (targetH - adjustedH) + "px"
          : "exact fit"
      })`
    );

    return { png: normalised, ok: normalised.byteLength > 1024 };
  } catch (err) {
    console.warn("[render] page render failed:", err);
    return null;
  } finally {
    if (page) {
      try {
        await page.close();
      } catch {
        /* ignore */
      }
    }
  }
}
