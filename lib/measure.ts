import sharp from "sharp";
import type { LoadedImage } from "./crop";
import type { BBox } from "./claude";

/**
 * Lightweight, dependency-free design-token measurement on top of sharp.
 *
 * The vision model is much better at rebuilding a layout when it doesn't
 * also have to *guess* hex colors and dimensions. We sample real values
 * from the source image and pass them into the prompt as ground truth.
 */

export type PaletteEntry = {
  hex: string;        // e.g. "#f37020"
  coverage: number;   // 0..1, fraction of the sampled pixels
  rgb: [number, number, number];
};

export type ComponentMeasurement = {
  /** id of the corresponding DetectedComponent */
  id: string;
  /** Average color of the four 8x8 corner patches — best guess for bg. */
  backgroundHex: string;
  /** Median color of the whole crop — useful when the region is tinted. */
  dominantHex: string;
  /** Estimated corner radius in source-image pixels (0 if hard-edged). */
  cornerRadiusPx: number;
};

export type DesignTokens = {
  palette: PaletteEntry[];
  pageBackgroundHex: string;
  perComponent: ComponentMeasurement[];
};

const SAMPLE_LONG_EDGE = 220;   // global palette sample
const QUANT_STEP = 24;          // bucket size in 0..255 channel space
const TOP_N_COLORS = 8;

function rgbToHex(r: number, g: number, b: number): string {
  const h = (n: number) => n.toString(16).padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`;
}

/**
 * Quantize a raw RGB(A) buffer into bucketed colors and return the most
 * common ones. Skips fully-transparent pixels.
 */
function quantize(
  raw: Buffer,
  channels: number,
  topN: number
): PaletteEntry[] {
  const counts = new Map<number, { count: number; r: number; g: number; b: number }>();
  let kept = 0;
  for (let i = 0; i < raw.length; i += channels) {
    if (channels === 4 && raw[i + 3] < 16) continue; // transparent
    const r = raw[i];
    const g = raw[i + 1];
    const b = raw[i + 2];
    // Bucket each channel into QUANT_STEP-wide bins.
    const br = Math.min(255, Math.round(r / QUANT_STEP) * QUANT_STEP);
    const bg = Math.min(255, Math.round(g / QUANT_STEP) * QUANT_STEP);
    const bb = Math.min(255, Math.round(b / QUANT_STEP) * QUANT_STEP);
    const key = (br << 16) | (bg << 8) | bb;
    const entry = counts.get(key);
    if (entry) {
      entry.count++;
      entry.r += r;
      entry.g += g;
      entry.b += b;
    } else {
      counts.set(key, { count: 1, r, g, b });
    }
    kept++;
  }
  if (kept === 0) return [];
  const sorted = [...counts.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, topN);
  return sorted.map((e) => {
    const r = Math.round(e.r / e.count);
    const g = Math.round(e.g / e.count);
    const b = Math.round(e.b / e.count);
    return {
      hex: rgbToHex(r, g, b),
      rgb: [r, g, b],
      coverage: e.count / kept,
    };
  });
}

/**
 * Median color of a buffer (robust to outliers). Done per-channel which
 * is technically wrong but visually fine for our use case.
 */
function medianRgb(raw: Buffer, channels: number): [number, number, number] {
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  for (let i = 0; i < raw.length; i += channels) {
    if (channels === 4 && raw[i + 3] < 16) continue;
    rs.push(raw[i]);
    gs.push(raw[i + 1]);
    bs.push(raw[i + 2]);
  }
  const pick = (a: number[]) => {
    if (a.length === 0) return 0;
    a.sort((x, y) => x - y);
    return a[Math.floor(a.length / 2)];
  };
  return [pick(rs), pick(gs), pick(bs)];
}

/**
 * Average a small corner patch of a buffer. Used to guess the background
 * color of cards/sections (most cards have a uniform background and the
 * corner pixels are almost never on top of foreground content).
 */
async function cornerBackground(
  source: LoadedImage,
  bbox: BBox
): Promise<[number, number, number]> {
  const PATCH = 8;
  const cx = Math.max(0, Math.min(bbox.x, source.width - PATCH));
  const cy = Math.max(0, Math.min(bbox.y, source.height - PATCH));
  const rx = Math.max(0, Math.min(bbox.x + bbox.width - PATCH, source.width - PATCH));
  const ry = Math.max(0, Math.min(bbox.y + bbox.height - PATCH, source.height - PATCH));
  const corners: Array<{ left: number; top: number }> = [
    { left: cx, top: cy },
    { left: rx, top: cy },
    { left: cx, top: ry },
    { left: rx, top: ry },
  ];
  let r = 0, g = 0, b = 0, n = 0;
  for (const c of corners) {
    try {
      const { data, info } = await sharp(source.buffer)
        .extract({ left: c.left, top: c.top, width: PATCH, height: PATCH })
        .raw()
        .toBuffer({ resolveWithObject: true });
      const ch = info.channels;
      for (let i = 0; i < data.length; i += ch) {
        if (ch === 4 && data[i + 3] < 16) continue;
        r += data[i];
        g += data[i + 1];
        b += data[i + 2];
        n++;
      }
    } catch {
      // fall through
    }
  }
  if (n === 0) return [255, 255, 255];
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
}

/**
 * Sample a small (~8px on the long edge) rendering of the cropped region
 * and look at how rounded its corners are by checking how quickly the
 * background bleeds into the corner. Returns a coarse estimate in pixels
 * (0, 4, 8, 12, 16, 24, 32). Best-effort and intentionally low-fi.
 */
async function estimateRadius(
  source: LoadedImage,
  bbox: BBox,
  bg: [number, number, number]
): Promise<number> {
  const SIZE = 32;
  if (bbox.width < SIZE || bbox.height < SIZE) return 0;
  try {
    const { data, info } = await sharp(source.buffer)
      .extract({ left: bbox.x, top: bbox.y, width: bbox.width, height: bbox.height })
      .resize(SIZE, SIZE, { fit: "fill" })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const ch = info.channels;
    // Walk the diagonal from (0,0) inward; first pixel close to the bg
    // colour tells us the corner radius.
    let stepsToBg = SIZE;
    for (let d = 0; d < SIZE; d++) {
      const idx = (d * SIZE + d) * ch;
      const dr = data[idx] - bg[0];
      const dg = data[idx + 1] - bg[1];
      const db = data[idx + 2] - bg[2];
      const dist = Math.sqrt(dr * dr + dg * dg + db * db);
      if (dist < 24) {
        stepsToBg = d;
        break;
      }
    }
    // stepsToBg is in resized pixels; scale back to source pixels.
    const ratio = stepsToBg / SIZE;
    const radiusPx = Math.round(ratio * Math.min(bbox.width, bbox.height));
    // Snap to common radii so the prompt stays clean.
    const snaps = [0, 4, 8, 12, 16, 20, 24, 32, 48, 64];
    return snaps.reduce((a, b) =>
      Math.abs(b - radiusPx) < Math.abs(a - radiusPx) ? b : a
    );
  } catch {
    return 0;
  }
}

/**
 * Top-level: extract a global palette + per-component measurements.
 */
export async function measureDesignTokens(
  source: LoadedImage,
  components: Array<{ id: string; bbox: BBox }>
): Promise<DesignTokens> {
  // 1. Global palette — downsample, then quantize.
  const longEdge = Math.max(source.width, source.height);
  const scale = Math.min(1, SAMPLE_LONG_EDGE / longEdge);
  const sw = Math.max(1, Math.round(source.width * scale));
  const sh = Math.max(1, Math.round(source.height * scale));
  const { data: globalRaw, info: globalInfo } = await sharp(source.buffer)
    .resize(sw, sh, { fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const palette = quantize(globalRaw, globalInfo.channels, TOP_N_COLORS);

  // 2. Page background — corner average of the whole image. The four
  //    corners of a layout are almost always page background.
  const pageBg = await cornerBackground(source, {
    x: 0,
    y: 0,
    width: source.width,
    height: source.height,
  });
  const pageBackgroundHex = rgbToHex(...pageBg);

  // 3. Per-component measurements.
  const perComponent: ComponentMeasurement[] = [];
  for (const c of components) {
    try {
      // Dominant color of the crop (median is robust to text/icons).
      const { data: crop, info: cInfo } = await sharp(source.buffer)
        .extract({ left: c.bbox.x, top: c.bbox.y, width: c.bbox.width, height: c.bbox.height })
        .resize(64, 64, { fit: "fill" })
        .raw()
        .toBuffer({ resolveWithObject: true });
      const med = medianRgb(crop, cInfo.channels);
      const bg = await cornerBackground(source, c.bbox);
      const radius = await estimateRadius(source, c.bbox, bg);
      perComponent.push({
        id: c.id,
        backgroundHex: rgbToHex(...bg),
        dominantHex: rgbToHex(...med),
        cornerRadiusPx: radius,
      });
    } catch {
      perComponent.push({
        id: c.id,
        backgroundHex: pageBackgroundHex,
        dominantHex: pageBackgroundHex,
        cornerRadiusPx: 0,
      });
    }
  }

  return { palette, pageBackgroundHex, perComponent };
}

/**
 * Pretty-print the palette + measurements for inclusion in a prompt.
 */
export function formatDesignTokensForPrompt(tokens: DesignTokens): string {
  const palette = tokens.palette
    .map(
      (p) =>
        `  ${p.hex}  (${(p.coverage * 100).toFixed(1)}% of pixels) rgb(${p.rgb.join(", ")})`
    )
    .join("\n");
  const components = tokens.perComponent
    .map(
      (c) =>
        `  ${c.id}: bg=${c.backgroundHex}  dominant=${c.dominantHex}  radius≈${c.cornerRadiusPx}px`
    )
    .join("\n");
  return `Page background (sampled from corners): ${tokens.pageBackgroundHex}

Top colors in the source image (real measurements — prefer these to anything you'd guess):
${palette}

Per-component measurements (sampled from the source image):
${components}`;
}
