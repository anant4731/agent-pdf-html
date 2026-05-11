/**
 * Pixel-level comparison between the source image and a rendered preview.
 *
 * Outputs:
 *  - `score`     : 0..1 similarity (1 = identical)
 *  - `diffPng`   : red-on-grey overlay of pixels that differ (PNG buffer)
 *  - `hotRegions`: the worst N tile regions, sorted most → least mismatched.
 *                  These are what we feed back to the model for refinement.
 */

import sharp from "sharp";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";
import type { BBox } from "./claude";

export type HotRegion = BBox & {
  /** 0..1, higher = more mismatched */
  mismatch: number;
};

export type PixelDiffResult = {
  /** 0..1 similarity, with 1 == every pixel identical. */
  score: number;
  /** Number of pixels that differed. */
  diffPixels: number;
  /** Total pixel count. */
  totalPixels: number;
  /** Diff visualization, PNG bytes the same size as the inputs. */
  diffPng: Buffer;
  /** The worst tiles, sorted most → least mismatched. */
  hotRegions: HotRegion[];
};

/**
 * Coerce both buffers to a canonical RGBA PNG of the same dimensions.
 * pixelmatch requires byte-identical buffer sizes, so this is the place
 * we make sure size mismatches don't blow up.
 */
async function normaliseToRgba(
  buf: Buffer,
  targetWidth: number,
  targetHeight: number
): Promise<{ data: Buffer; width: number; height: number }> {
  const { data, info } = await sharp(buf)
    .resize(targetWidth, targetHeight, { fit: "fill" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    data,
    width: info.width,
    height: info.height,
  };
}

/**
 * Run a per-pixel diff and return a similarity score plus the worst tile
 * regions. `hotRegionCount` controls how many regions the caller will
 * forward to the model as refinement targets.
 */
export async function pixelDiff(params: {
  sourcePng: Buffer;
  renderedPng: Buffer;
  hotRegionCount?: number;
  /** Tile grid resolution. 8 is a good default — 64 tiles total. */
  tileGrid?: number;
  /** pixelmatch threshold, 0..1. Higher = more lenient. */
  threshold?: number;
}): Promise<PixelDiffResult> {
  const {
    sourcePng,
    renderedPng,
    hotRegionCount = 4,
    tileGrid = 8,
    threshold = 0.18,
  } = params;

  // 1) Normalise both to the same dimensions (the source image's).
  const meta = await sharp(sourcePng).metadata();
  const width = meta.width || 0;
  const height = meta.height || 0;
  if (!width || !height) {
    throw new Error("pixelDiff: source PNG has no dimensions");
  }
  const src = await normaliseToRgba(sourcePng, width, height);
  const ren = await normaliseToRgba(renderedPng, width, height);

  // 2) Run pixelmatch. The diff buffer is RGBA at the same size.
  const diffData = Buffer.alloc(width * height * 4);
  const diffPixels = pixelmatch(src.data, ren.data, diffData, width, height, {
    threshold,
    includeAA: true,
    alpha: 0.4,
  });
  const totalPixels = width * height;
  const score = Math.max(0, Math.min(1, 1 - diffPixels / totalPixels));

  // 3) Tile the diff and rank tiles by mismatched pixel count. A
  //    pixelmatch diff colour is opaque red (255, 0, 0) — we count those.
  const tilesX = tileGrid;
  const tilesY = tileGrid;
  const tileW = Math.max(1, Math.floor(width / tilesX));
  const tileH = Math.max(1, Math.floor(height / tilesY));
  type Tile = HotRegion & { count: number };
  const tiles: Tile[] = [];
  for (let ty = 0; ty < tilesY; ty++) {
    for (let tx = 0; tx < tilesX; tx++) {
      const x0 = tx * tileW;
      const y0 = ty * tileH;
      const x1 = tx === tilesX - 1 ? width : x0 + tileW;
      const y1 = ty === tilesY - 1 ? height : y0 + tileH;
      let count = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const idx = (y * width + x) * 4;
          // pixelmatch marks differences as fully-saturated red.
          if (
            diffData[idx] >= 200 &&
            diffData[idx + 1] <= 80 &&
            diffData[idx + 2] <= 80
          ) {
            count++;
          }
        }
      }
      const area = (x1 - x0) * (y1 - y0);
      const mismatch = area > 0 ? count / area : 0;
      tiles.push({
        x: x0,
        y: y0,
        width: x1 - x0,
        height: y1 - y0,
        count,
        mismatch,
      });
    }
  }
  tiles.sort((a, b) => b.count - a.count);
  // Keep tiles with even small amounts of mismatch — at high pixel match
  // scores almost everything is below the previous 5% floor, but the
  // refinement loop still wants to know about the worst few tiles so it
  // has something to work on.
  const hotRegions: HotRegion[] = tiles
    .filter((t) => t.mismatch > 0.01)
    .slice(0, hotRegionCount)
    .map(({ x, y, width: w, height: h, mismatch }) => ({
      x,
      y,
      width: w,
      height: h,
      mismatch,
    }));

  // 4) Encode the diff buffer back to PNG.
  const diffPngObj = new PNG({ width, height });
  diffData.copy(diffPngObj.data);
  const diffPng = PNG.sync.write(diffPngObj);

  return {
    score,
    diffPixels,
    totalPixels,
    diffPng,
    hotRegions,
  };
}
