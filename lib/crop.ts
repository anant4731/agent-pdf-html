import sharp from "sharp";
import type { BBox } from "./claude";

export type LoadedImage = {
  buffer: Buffer;
  width: number;
  height: number;
  mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
};

/**
 * Read an image File/Blob into a buffer along with its true pixel dimensions
 * and media type. We always re-encode to PNG for the model to keep things
 * predictable.
 */
/**
 * Anthropic's vision API caps the long edge of an image at 1568px before
 * downsampling internally, and very large images dramatically increase
 * latency without improving accuracy. We pre-resize to a reasonable cap.
 */
const MAX_LONG_EDGE = 1600;

export async function loadImageFromBytes(bytes: ArrayBuffer): Promise<LoadedImage> {
  const inputBuf = Buffer.from(bytes);
  const meta = await sharp(inputBuf).metadata();
  if (!meta.width || !meta.height) {
    throw new Error("Could not determine image dimensions");
  }

  const longEdge = Math.max(meta.width, meta.height);
  let pipeline = sharp(inputBuf).rotate();
  if (longEdge > MAX_LONG_EDGE) {
    pipeline = pipeline.resize({
      width: meta.width >= meta.height ? MAX_LONG_EDGE : undefined,
      height: meta.height > meta.width ? MAX_LONG_EDGE : undefined,
      fit: "inside",
      withoutEnlargement: true,
    });
  }

  // Normalize to PNG. This avoids weird behavior with progressive JPEG, EXIF
  // rotation, etc., and gives the AI consistent input.
  const pngBuf = await pipeline.png({ compressionLevel: 9 }).toBuffer();
  const pngMeta = await sharp(pngBuf).metadata();

  return {
    buffer: pngBuf,
    width: pngMeta.width || meta.width,
    height: pngMeta.height || meta.height,
    mediaType: "image/png",
  };
}

/**
 * Crop a region of the source image and return it as a base64 PNG plus the
 * actual pixel dimensions of the cropped region (which may differ slightly
 * from the requested bbox due to bounds clamping).
 */
export async function cropToBase64(
  source: LoadedImage,
  bbox: BBox
): Promise<{ base64: string; width: number; height: number }> {
  const left = Math.max(0, Math.min(Math.round(bbox.x), source.width - 1));
  const top = Math.max(0, Math.min(Math.round(bbox.y), source.height - 1));
  const width = Math.max(1, Math.min(Math.round(bbox.width), source.width - left));
  const height = Math.max(
    1,
    Math.min(Math.round(bbox.height), source.height - top)
  );

  const out = await sharp(source.buffer)
    .extract({ left, top, width, height })
    .png()
    .toBuffer();

  return {
    base64: out.toString("base64"),
    width,
    height,
  };
}
