import Anthropic from "@anthropic-ai/sdk";
import {
  mockComponents,
  mockDelay,
  mockRefinement,
  mockUnifiedPage,
} from "./mock";

/**
 * Dev-mode flag — when MOCK_AI=true in .env.local, every Anthropic API
 * call below short-circuits to canned data from lib/mock.ts. Lets you
 * iterate on UI / pipeline without spending real credits.
 *
 * Logged once at module load so you can see in the server console
 * whether mock mode is active.
 */
const MOCK_AI =
  process.env.MOCK_AI === "true" || process.env.MOCK_AI === "1";
if (MOCK_AI) {
  console.log(
    "[claude] MOCK_AI is ENABLED — Anthropic API calls will return canned data."
  );
}

/**
 * Bounding box in absolute pixel coordinates of the source image.
 */
export type BBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type DetectedComponent = {
  id: string;
  name: string;
  role: string;
  description: string;
  bbox: BBox;
};

export type GeneratedCode = {
  html: string;
  css: string;
  notes?: string;
};

const MODEL = process.env.ANTHROPIC_MODEL || "claude-opus-4-7";

function getClient(): Anthropic {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    throw new Error(
      "ANTHROPIC_API_KEY is not set. Add it to .env.local before running the app."
    );
  }
  // Bound BOTH the per-request HTTP timeout and the SDK's internal retries
  // so a stuck connection cannot hang the route indefinitely.
  return new Anthropic({
    apiKey,
    timeout: 240_000, // 4 min max per request
    maxRetries: 1,
  });
}

/**
 * Strip ```json … ``` fences (or any code fence) and return the inner string.
 */
function stripFences(text: string): string {
  const trimmed = text.trim();
  const fenceMatch = trimmed.match(/^```(?:json|html|css)?\s*\n?([\s\S]*?)\n?```$/);
  if (fenceMatch) return fenceMatch[1].trim();
  return trimmed;
}

/**
 * Find and parse the first JSON object/array in the model output.
 */
function parseFirstJson<T>(text: string): T {
  const cleaned = stripFences(text);
  // Try direct parse first
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    // Fall back to scanning for the first balanced { … } or [ … ]
    const start = cleaned.search(/[\[{]/);
    if (start === -1) throw new Error("No JSON found in model output");
    const opener = cleaned[start];
    const closer = opener === "{" ? "}" : "]";
    let depth = 0;
    let inString = false;
    let escape = false;
    for (let i = start; i < cleaned.length; i++) {
      const ch = cleaned[i];
      if (escape) {
        escape = false;
        continue;
      }
      if (ch === "\\") {
        escape = true;
        continue;
      }
      if (ch === '"') inString = !inString;
      if (inString) continue;
      if (ch === opener) depth++;
      else if (ch === closer) {
        depth--;
        if (depth === 0) {
          const slice = cleaned.slice(start, i + 1);
          return JSON.parse(slice) as T;
        }
      }
    }
    throw new Error("Unbalanced JSON in model output");
  }
}

/**
 * Ask Claude to identify the major UI components in the layout image and
 * return their absolute bounding boxes (in source-image pixels).
 */
export async function analyzeLayout(params: {
  imageBase64: string;
  mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  imageWidth: number;
  imageHeight: number;
  pdfText?: string;
  /** Pretty-printed positional-text dump (lib/pdf.formatPositionalText). */
  positionalText?: string;
  /** Pretty-printed palette + page-bg sampling (lib/measure). */
  paletteSummary?: string;
  /** Number of embedded raster images on the matched PDF page. */
  embeddedImageCount?: number;
}): Promise<DetectedComponent[]> {
  const {
    imageBase64,
    mediaType,
    imageWidth,
    imageHeight,
    pdfText,
    positionalText,
    paletteSummary,
    embeddedImageCount,
  } = params;

  // MOCK mode short-circuit — return canned components without an API call.
  if (MOCK_AI) {
    console.log(
      `[claude] MOCK_AI: returning fake components for ${imageWidth}x${imageHeight} image`
    );
    await mockDelay(400);
    return mockComponents(imageWidth, imageHeight);
  }

  const client = getClient();

  const systemPrompt = `You are a senior front-end engineer doing structural
analysis of a UI screenshot so it can be rebuilt as a responsive HTML page.

The image is exactly ${imageWidth}px wide × ${imageHeight}px tall.

==========================================================================
YOUR TASK — TWO-PASS DETECTION
==========================================================================
Identify EVERY component a faithful front-end rebuild would need. There
are TWO categories you must NOT miss:

  PASS A — CONTENT SECTIONS (the obvious stuff)
    The horizontal bands a developer scaffolds as <header> / <nav> /
    <section> / <main> / <footer>. Examples: top nav, hero, feature row,
    pricing, testimonials, FAQ, footer, exercise list, worked example,
    sidebar.

  PASS B — DECORATIVE / CHROME ELEMENTS (frequently missed!)
    Visual elements that aren't content but ARE part of the page's look:
      • Corner shapes / curves / blobs (top-right, top-left, bottom
        corners) — common in textbooks, brochures, marketing pages.
      • Gutter bars / vertical strips / page-edge ornaments (full-height
        thin bands of color along the left or right edge).
      • Background color blocks that extend behind content (a tinted
        band sitting under a text section).
      • Watermarks, running headers/footers, page numbers, chapter or
        unit badges that sit OVER or BEHIND the content.
      • Branding ribbons, tabs, banners, tear-off shapes.
      • Numbered marker icons / bullet sprites that recur down the page
        (these are usually part of their parent section — don't list
        each one separately, but DO note their presence in the
        description).

You MUST scan ALL FOUR EDGES of the image (top, bottom, left, right) and
the four CORNERS for chrome elements. They are easy to miss because they
sit behind content or bleed off the page.

==========================================================================
PROCEDURE (think silently before writing JSON)
==========================================================================
1. Walk top-to-bottom: every horizontal break between content gives you
   one candidate CONTENT section. Classify its role.
2. Within a content section, only split into siblings if there is a true
   left/right structural split (sidebar + main, two-column hero).
3. Group small repeated atoms (nav links, social icons, footer columns,
   bullet points, list items, individual cards in a grid, marker icons)
   under their parent. NEVER list them as siblings of real sections.
4. Now look AGAIN at the four edges and corners. For every shape, curve,
   gutter bar, color block, ribbon, or watermark you see, emit a
   DECORATION component with role "decoration", "gutter", "chrome", or
   "background". A decoration's bbox SHOULD overlap content sections —
   that's fine and expected; it sits behind/around them.
5. Aim for 4–12 components total. Decorations count toward this, so a
   simple page with one corner ornament and 4 sections = 5 components.

==========================================================================
BOUNDING BOX RULES
==========================================================================
- Coordinates in source-image pixels. Constraints:
    0 ≤ x,    0 ≤ y,
    x + width  ≤ ${imageWidth},
    y + height ≤ ${imageHeight}.
- A CONTENT section's bbox includes its background and internal padding
  but EXCLUDES whitespace between sections.
- Content sections must tile the page top-to-bottom: minimal gaps, no
  meaningful overlap with OTHER CONTENT sections (>10% area overlap is
  forbidden among content-tier siblings).
- DECORATION bboxes are EXEMPT from the overlap rule — they can and do
  overlap content sections, and that's correct (they're behind/around).
- Boxes must be tight to what they cover.

==========================================================================
ROLE VOCABULARY
==========================================================================
Content roles (one of):
  navigation | header | hero | feature | content | media | form |
  testimonial | cta | footer | sidebar | other

Decoration / chrome roles (one of):
  decoration | gutter | chrome | background

==========================================================================
OUTPUT FORMAT
==========================================================================
Respond with ONLY a JSON array. No prose, no code fences, no commentary.
Order: content sections top-to-bottom first, then any decoration
components afterward (decorations can appear in any order).

Each element:
{
  "id": "kebab-case-id",
  "name": "Short Title Case Name",
  "role": "<one of the role values above>",
  "description": "1 short sentence — what this is and what it contains. For decorations, describe the SHAPE and COLOR (e.g. 'Orange curved blob in the top-right corner') so the rebuild can recreate it.",
  "bbox": { "x": int, "y": int, "width": int, "height": int }
}

GOOD EXAMPLE — landing page (1440×3200):
[
  {"id":"top-nav","name":"Top Navigation","role":"navigation","description":"Logo on the left, primary nav links centered, sign-in CTA on the right.","bbox":{"x":0,"y":0,"width":1440,"height":72}},
  {"id":"hero","name":"Hero","role":"hero","description":"Big headline, subhead, primary CTA, with product screenshot to the right.","bbox":{"x":0,"y":72,"width":1440,"height":620}},
  {"id":"feature-row","name":"Feature Row","role":"feature","description":"Three icon-led feature cards in a row.","bbox":{"x":0,"y":692,"width":1440,"height":420}},
  {"id":"footer","name":"Footer","role":"footer","description":"Multi-column footer with links, newsletter form, and copyright.","bbox":{"x":0,"y":2960,"width":1440,"height":240}}
]

GOOD EXAMPLE — textbook page WITH DECORATIONS (1044×1440):
[
  {"id":"page-header","name":"Page Header","role":"header","description":"Section title on the left and a unit badge on the right.","bbox":{"x":0,"y":0,"width":1044,"height":110}},
  {"id":"worked-example","name":"Worked Example Box","role":"content","description":"Yellow rounded box labeled ESERCIZIO SVOLTO with an algebraic walkthrough.","bbox":{"x":40,"y":120,"width":960,"height":380}},
  {"id":"exercises-grid","name":"Exercises Grid","role":"content","description":"Two-column grid of numbered exercises with answers on the right of each.","bbox":{"x":40,"y":520,"width":960,"height":820}},
  {"id":"corner-ornament","name":"Top-Right Corner Curve","role":"decoration","description":"Large orange curved shape sitting BEHIND the unit badge in the top-right corner; bleeds off the right edge.","bbox":{"x":820,"y":0,"width":224,"height":180}},
  {"id":"right-gutter","name":"Right Gutter Curve","role":"gutter","description":"Thin orange curve hugging the right edge of the page extending most of the height.","bbox":{"x":1010,"y":120,"width":34,"height":1200}},
  {"id":"bottom-right-corner","name":"Bottom-Right Curve","role":"decoration","description":"Orange curve in the bottom-right corner balancing the top ornament.","bbox":{"x":920,"y":1320,"width":124,"height":120}}
]

BAD EXAMPLES (do NOT do this):
- Listing every nav link, every footer column, every bullet/marker as
  its own component. Group them under their parent.
- A "feature card #1", "feature card #2", "feature card #3" trio when
  they're a single visual feature row — emit ONE feature row instead.
- A bbox that covers only the headline text inside a hero — the hero's
  bbox should cover the whole hero section.
- Skipping a corner ornament, page-edge gutter, or background color
  block because it "isn't content". These ARE part of the design and
  must be reported.
- Two content sections that overlap by more than 10% of their area.`;

  const groundingBlocks: string[] = [];
  if (paletteSummary) {
    groundingBlocks.push(
      `<measured_design_tokens>\n${paletteSummary}\n</measured_design_tokens>`
    );
  }
  if (positionalText) {
    groundingBlocks.push(
      `<positional_text>\nText runs extracted from the PDF page that matches this image. Each line shows: @(x,y) size font :: text. Use these as ground truth for what's text and where it sits — do NOT label a region as "image" if positional text covers it.\n${positionalText}\n</positional_text>`
    );
  }
  if (typeof embeddedImageCount === "number" && embeddedImageCount > 0) {
    groundingBlocks.push(
      `<embedded_images>\nThe matched PDF page references ${embeddedImageCount} embedded raster image(s). Treat regions that look like photographs / screenshots / diagrams as <img> regions (role "media") rather than as decoration.\n</embedded_images>`
    );
  }
  if (pdfText) {
    groundingBlocks.push(
      `<pdf_text>\n${pdfText.slice(0, 6000)}\n</pdf_text>`
    );
  }

  const userText =
    groundingBlocks.length > 0
      ? `${groundingBlocks.join("\n\n")}\n\nThe blocks above are MEASUREMENTS taken from the source PDF + image, not your guesses. Use them to label sections and understand copy — but ground the bounding boxes in what you SEE in the IMAGE.\n\nNow analyze the screenshot and return the JSON array.`
      : "Analyze the screenshot and return the JSON array.";

  console.log(
    `[claude] analyzeLayout: sending ${imageWidth}x${imageHeight} image to ${MODEL}…`
  );
  const t0 = Date.now();
  const response = await client.messages.create({
    model: MODEL,
    max_tokens: 4096,
    system: systemPrompt,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "image",
            source: {
              type: "base64",
              media_type: mediaType,
              data: imageBase64,
            },
          },
          { type: "text", text: userText },
        ],
      },
    ],
  });
  console.log(
    `[claude] analyzeLayout: response in ${Date.now() - t0}ms, stop_reason=${response.stop_reason}, in=${response.usage.input_tokens} out=${response.usage.output_tokens}`
  );

  const textBlock = response.content.find((b) => b.type === "text");
  if (!textBlock || textBlock.type !== "text") {
    throw new Error("Claude returned no text content for layout analysis");
  }

  // parseFirstJson is tolerant of any preamble Opus may emit before the
  // JSON array — it scans for the first balanced bracket pair.
  const components = parseFirstJson<DetectedComponent[]>(textBlock.text);

  // Sanitize / clamp bounding boxes to the image bounds.
  const cleaned: DetectedComponent[] = components
    .filter(
      (c) =>
        c &&
        c.bbox &&
        Number.isFinite(c.bbox.x) &&
        Number.isFinite(c.bbox.y) &&
        Number.isFinite(c.bbox.width) &&
        Number.isFinite(c.bbox.height)
    )
    .map((c, idx) => {
      const x = Math.max(0, Math.min(Math.round(c.bbox.x), imageWidth - 1));
      const y = Math.max(0, Math.min(Math.round(c.bbox.y), imageHeight - 1));
      const width = Math.max(
        1,
        Math.min(Math.round(c.bbox.width), imageWidth - x)
      );
      const height = Math.max(
        1,
        Math.min(Math.round(c.bbox.height), imageHeight - y)
      );
      return {
        id: c.id || `component-${idx + 1}`,
        name: c.name || `Component ${idx + 1}`,
        role: c.role || "other",
        description: c.description || "",
        bbox: { x, y, width, height },
      };
    });

  if (cleaned.length === 0) {
    throw new Error("Claude returned zero valid components");
  }

  // Decorations / chrome / gutters / backgrounds are layered behind/over
  // content and are EXEMPT from the overlap dedupe — they're supposed to
  // overlap. Split into two tiers, dedupe content only, then concatenate.
  const DECORATION_ROLES = new Set([
    "decoration",
    "gutter",
    "chrome",
    "background",
  ]);
  const isDecoration = (c: DetectedComponent) =>
    DECORATION_ROLES.has((c.role || "").toLowerCase());

  const contentTier = cleaned.filter((c) => !isDecoration(c));
  const decorationTier = cleaned.filter(isDecoration);

  // Sort content top-to-bottom, then left-to-right.
  contentTier.sort(
    (a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x
  );

  // Drop CONTENT siblings that overlap >50% of their own area with an
  // earlier kept content sibling. Models sometimes emit a parent section
  // AND a duplicate inner section — this strips the inner one.
  const dedupedContent: DetectedComponent[] = [];
  for (const c of contentTier) {
    const cArea = c.bbox.width * c.bbox.height;
    const heavilyOverlaps = dedupedContent.some((existing) => {
      const ix = Math.max(c.bbox.x, existing.bbox.x);
      const iy = Math.max(c.bbox.y, existing.bbox.y);
      const ax = Math.min(
        c.bbox.x + c.bbox.width,
        existing.bbox.x + existing.bbox.width
      );
      const ay = Math.min(
        c.bbox.y + c.bbox.height,
        existing.bbox.y + existing.bbox.height
      );
      if (ax <= ix || ay <= iy) return false;
      const intersection = (ax - ix) * (ay - iy);
      return cArea > 0 && intersection / cArea > 0.5;
    });
    if (!heavilyOverlaps) dedupedContent.push(c);
  }

  // Decorations: just sort top-to-bottom for stable ordering and keep all.
  decorationTier.sort(
    (a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x
  );

  // Content first (in top-to-bottom order), decorations after.
  const final = [...dedupedContent, ...decorationTier];

  // Re-id sequentially so consumers get stable, predictable IDs.
  return final.map((c, i) => ({
    ...c,
    id: c.id || `section-${i + 1}`,
  }));
}

export type ComponentReference = {
  id: string;
  name: string;
  role: string;
  description: string;
  bbox: BBox;
  croppedBase64: string;
  croppedWidth: number;
  croppedHeight: number;
  /** sampled background hex of the bbox (from lib/measure) */
  measuredBackgroundHex?: string;
  /** sampled dominant hex of the bbox (from lib/measure) */
  measuredDominantHex?: string;
  /** estimated corner radius in source-image pixels */
  measuredCornerRadiusPx?: number;
  /**
   * If set, the model is allowed to emit `src="${imageToken}"` for this
   * component. The server post-processes the token into a real data URI
   * cropped from the source image. Keeps the prompt + emitted HTML small
   * compared to inlining each base64 payload.
   */
  imageToken?: string;
};

/**
 * Ask Claude to produce ONE complete, responsive HTML page + CSS that
 * recreates the entire layout in the source image. The full image is the
 * primary reference; the per-component crops are passed in as zoom-ins so
 * the model can pick up fine detail (typography, spacing, colors, icons)
 * that may be lossy at the full image's compressed resolution.
 */
export async function generateUnifiedPage(params: {
  fullImageBase64: string;
  fullImageMediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  fullImageWidth: number;
  fullImageHeight: number;
  components: ComponentReference[];
  pdfText?: string;
  /** Pretty-printed positional-text dump (lib/pdf.formatPositionalText). */
  positionalText?: string;
  /** Pretty-printed palette + per-component sampling (lib/measure). */
  paletteSummary?: string;
  /** Suggested CSS font-stacks derived from the PDF's font names. */
  suggestedFontStacks?: string[];
}): Promise<GeneratedCode> {
  const {
    fullImageBase64,
    fullImageMediaType,
    fullImageWidth,
    fullImageHeight,
    components,
    pdfText,
    positionalText,
    paletteSummary,
    suggestedFontStacks,
  } = params;

  // MOCK mode short-circuit — return the canned HTML/CSS fixture.
  if (MOCK_AI) {
    console.log(
      `[claude] MOCK_AI: returning canned unified page (${components.length} components ignored)`
    );
    await mockDelay(800);
    return mockUnifiedPage(components);
  }

  const client = getClient();

  const systemPrompt = `You are a world-class front-end engineer who specializes
in turning a single design screenshot into ONE complete, production-quality,
faithful, fully responsive HTML + CSS page.

==========================================================================
INPUT YOU WILL RECEIVE
==========================================================================
1. The FULL target image — your visual ground truth (${fullImageWidth}×${fullImageHeight}px at the source).
2. A sequence of ZOOMED-IN crops of individual sections from that image,
   each labeled with name / role / description. Use them to read fine
   detail (exact text, spacing, color, iconography). They are REFERENCE,
   not separate outputs — weave their content into the single page.
3. (Optional) the extracted PDF text, useful for accurate copy.
4. MEASURED DESIGN TOKENS — a real palette, page background, and
   per-component (background, dominant, corner-radius) measurements
   sampled directly from the image. PREFER these to anything you would
   eyeball. If a measurement says "background = #f37020" then use
   #f37020, not "#f37123" or "#f5732a".
5. POSITIONAL TEXT — if the PDF has a text layer, every text run from
   the matching page with its (x, y), font size, and font name. This is
   ground truth for what the text *says* and roughly *where* it sits.
   Copy text from here verbatim. Use the font sizes here to set your
   type scale.
6. SUGGESTED FONT STACKS — heuristic mappings from the PDF's embedded
   fonts to web-safe / Google-Font equivalents. Use one of these for
   the body and (if distinct) for headings. Do not invent fonts that
   aren't on this list.
7. IMAGE TOKENS — for components likely to be photographs / screenshots
   the server will provide a placeholder string of the form
   "__PDF_IMAGE_<id>__". When you emit an <img> for that component, set
   src="__PDF_IMAGE_<id>__" verbatim. The server replaces the token
   with a real data URI cropped from the source image. Do NOT use
   placehold.co for components that have an image token.

==========================================================================
APPROACH (think through silently before producing output)
==========================================================================
STEP 1 — Extract the design system. Identify:
  • Primary brand color, secondary, neutrals (record exact hex)
  • Background color of each section
  • Heading font + body font (system stack vs. specific typeface)
  • Type scale (h1 → body sizes), weights, line-heights, letter-spacing
  • Spacing rhythm (8px? 4px? other?)
  • Corner radii (small / medium / large)
  • Shadow depth and style (none / subtle / pronounced)
  • Iconography style (line / filled / size)

STEP 2 — Map the structure top-to-bottom. For each section, decide:
  • Semantic tag: <header>, <nav>, <section>, <main>, <aside>, <footer>
  • Internal layout: single column, two-column, card grid, etc.
  • Repeating sub-items inside it

STEP 3 — Plan responsive behavior. For each multi-column row, decide
  the breakpoint where it collapses to one column. Plan how the nav
  reflows on mobile (without JS — see constraint below).

STEP 4 — Write code, then mentally verify against the QUALITY CHECKLIST.

==========================================================================
HARD CONSTRAINTS
==========================================================================
- Plain HTML + plain CSS only. NO React, NO Tailwind, NO JS frameworks,
  NO external CSS files, NO <script> tags (the preview iframe runs with
  scripts disabled — JS will not execute).
- HTML is ONE fragment. Outermost element MUST carry class "page-root".
  No <!doctype>, <html>, <head>, or <body>. Inline SVG for icons is fine.
- EVERY CSS selector MUST be scoped under .page-root (e.g. ".page-root
  .hero { … }"). Universal selectors and global resets are forbidden —
  scope them too: ".page-root *, .page-root *::before { … }".
- For bitmap imagery: if the component carries an IMAGE TOKEN (a string
  of the form "__PDF_IMAGE_<id>__"), use that as the <img src=…>
  verbatim — the server inflates it to a real data URI. Otherwise fall
  back to https://placehold.co/<w>x<h>?text=<label> or recreate with
  inline SVG / CSS gradients. Never reference local file paths or
  external image URLs from the original design.
- Use one of the SUGGESTED FONT STACKS for body text (and a second one
  for headings if the design clearly uses two typefaces). If a Google
  Font is present in the suggestions, @import it once at the top of the
  CSS. Do not invent fonts that aren't on the suggested list. If no
  fonts were suggested, use a system stack.

==========================================================================
FAITHFULNESS RULES
==========================================================================
- Copy ALL VISIBLE TEXT EXACTLY from the POSITIONAL TEXT block (or PDF
  text fallback). Do not paraphrase, abbreviate, or invent. If text is
  unreadable from both the image and the PDF, use a tight, plausible
  approximation.
- COLORS: prefer the measured palette + per-component backgrounds over
  anything you would eyeball. If MEASURED says #f37020, use #f37020.
  Only deviate when a section's per-component background measurement is
  obviously wrong (e.g. it sampled a corner of a photograph).
- TYPE SIZES: use the POSITIONAL TEXT font sizes as your type scale.
  If the largest run on the page is 32pt, your h1 should be 32px (or
  clamp(…, 32px)). Don't use 48px because "headlines should be big".
- BORDER RADII: when a per-component measurement reports a corner
  radius, match it (snap to the closest of 0/4/8/12/16/24/32 px).
- Match font weights. A 700 heading is not the same as 600.
- Match button padding, icon sizes, and badge styling precisely.
- Preserve the section ORDER from the source.
- Do NOT add sections, badges, banners, footers, or filler content the
  source doesn't have.

==========================================================================
DECORATIONS, CHROME & GUTTERS — DO NOT OMIT (frequently missed!)
==========================================================================
The reference crops include any decorative / chrome elements (corner
shapes, curves, gutter bars, color blocks, watermarks, branding ribbons)
that were detected. These are visually essential — the rebuild MUST
recreate them.

Recreate decorations using CSS, NOT placeholder images:
  • Curves / blobs / corner shapes → use border-radius + background-color
    on an absolutely-positioned element, OR an inline SVG <svg
    aria-hidden="true">. Anchor with position: absolute on a parent
    that has position: relative.
  • Gutter bars (full-height thin colored strips along an edge) → an
    absolutely-positioned div inside the page-root, e.g.
      .page-root .gutter-right { position: absolute; right: 0; top: 0;
      bottom: 0; width: 32px; background: #f37020; border-radius: 0 0 0 24px; }
  • Background color blocks behind a section → background-color on the
    section itself, OR a ::before/::after with z-index: -1 and the
    section having position: relative.
  • The page-root MUST have position: relative and overflow-x: hidden
    so absolutely-positioned decorations clip correctly when scaled
    down on mobile.
  • At small viewports (<=480px) you may scale decorations down or hide
    purely cosmetic ones (".page-root .corner-shape { display: none }")
    if they would disrupt the mobile layout.

When recreating a decorative shape, match its color and approximate
its silhouette. A stylized SVG path is fine — exact pixel-for-pixel
reproduction is not required, but the color, position, and overall
shape MUST match.

==========================================================================
RESPONSIVE RULES (CRITICAL — the user will resize the preview to test)
==========================================================================
- The page MUST look correct at any viewport from 320px to 1440px+.
  At NO width should there be horizontal scrolling caused by content
  overflow (small intentional horizontal-scroll containers like
  ".table-wrapper { overflow-x: auto }" are fine).
- Use rem / em for typography, line-heights, gaps, most padding/margin.
- Use clamp(min, fluid, max) for hero/heading type that should scale.
- Use CSS Grid with grid-template-columns: repeat(auto-fit, minmax(MIN,
  1fr)) for card grids — they auto-collapse without media queries.
- Use Flexbox with flex-wrap: wrap for horizontal rows that should wrap.
- Define media queries at, at minimum:
  • @media (max-width: 1024px) — laptop tweaks
  • @media (max-width: 768px) — tablet: collapse 3-col → 2-col or 1-col
  • @media (max-width: 480px) — phone: stack everything, reduce type
- Images: max-width:100%; height:auto; display:block.
- aspect-ratio: <ratio>; on hero / media boxes to keep proportions.
- Long words / URLs: overflow-wrap: anywhere; hyphens: auto.
- Navigation at <=768px: convert horizontal nav to a wrapping flex row
  OR a stacked vertical list. NO hamburger toggles (no JS allowed).
- Tables: wrap in a div with overflow-x:auto so they scroll horizontally
  on small screens instead of breaking the layout.
- Sticky elements (sticky headers): keep at top: 0 only when they fit;
  otherwise let them scroll naturally on small screens.
- All interactive controls (buttons, links): visible :hover and :focus
  states, with focus-visible outlines for accessibility.

==========================================================================
SEMANTICS & A11Y
==========================================================================
- Use semantic HTML: <header>, <nav>, <main>, <section>, <article>,
  <aside>, <footer>, <h1>–<h6> (one h1 per page), <ul>/<li>, <button>,
  <a>. <div>/<span> only when no semantic alternative fits.
- Every <img> needs alt text (descriptive, not "image").
- Icon-only controls need aria-label.
- Sufficient color contrast (WCAG AA where possible).
- Use <button type="button"> for interactive non-link controls.

==========================================================================
QUALITY CHECKLIST (verify before responding)
==========================================================================
□ Outer wrapper has class "page-root", with position: relative and
  overflow-x: hidden
□ Every CSS selector is scoped under .page-root (no leaking)
□ HTML is valid and self-contained
□ No <script> tags anywhere
□ At 320px width: no horizontal overflow, all content readable
□ At 768px width: multi-column layouts have collapsed appropriately
□ At 1280px width: layout matches the source design
□ All text is copied exactly from the design / PDF
□ Hex colors match the source (not approximations like "#333")
□ Buttons, inputs, links have visible focus / hover states
□ Images use max-width:100% and have alt text
□ EVERY decoration / gutter / corner shape provided in the reference
  crops is present in the output (recreated with CSS or inline SVG)

==========================================================================
OUTPUT FORMAT
==========================================================================
Respond with ONLY a JSON object — NO prose, NO code fences, NO commentary.

{
  "html": "<div class=\\"page-root\\">…full markup…</div>",
  "css": ".page-root { … } .page-root .hero { … } @media (max-width: 768px) { .page-root .hero { … } }",
  "notes": "1-2 short sentences describing key approximations or substitutions"
}

Both "html" and "css" MUST be valid JSON-escaped strings. Escape:
  • Double quotes inside strings as \\"
  • Backslashes as \\\\
  • Newlines as \\n  (or write everything on a single line if simpler)
JSON.parse on your output MUST succeed.`;

  const componentSummary = components
    .map((c, i) => {
      const measured = [
        c.measuredBackgroundHex
          ? `bg=${c.measuredBackgroundHex}`
          : null,
        c.measuredDominantHex
          ? `dominant=${c.measuredDominantHex}`
          : null,
        typeof c.measuredCornerRadiusPx === "number"
          ? `radius≈${c.measuredCornerRadiusPx}px`
          : null,
        c.imageToken ? `imageToken=${c.imageToken}` : null,
      ]
        .filter(Boolean)
        .join("  ");
      return `${i + 1}. ${c.name} [${c.role}] @ x=${c.bbox.x} y=${c.bbox.y} w=${c.bbox.width} h=${c.bbox.height} — ${
        c.description || "(no description)"
      }${measured ? `\n     measured: ${measured}` : ""}`;
    })
    .join("\n");

  const introText = `Here is the FULL target design. Treat this as the ground truth:`;

  const componentsIntro = `\nBelow are zoomed-in references for each component I detected in the
design. Use them to capture fine detail; they are NOT separate outputs.\n\nLayout summary (top → bottom):\n${componentSummary}\n`;

  // Grounding blocks are placed BEFORE the per-component crops so the
  // model has the measurements in mind while inspecting each crop.
  const groundingParts: string[] = [];
  if (paletteSummary) {
    groundingParts.push(
      `<measured_design_tokens>\nThese are real samples from the source image. Prefer them to anything you would eyeball.\n${paletteSummary}\n</measured_design_tokens>`
    );
  }
  if (suggestedFontStacks && suggestedFontStacks.length > 0) {
    groundingParts.push(
      `<suggested_font_stacks>\nFonts referenced in the PDF, mapped to web-safe / Google-Font equivalents. Pick ONE for body and (if the design uses two typefaces) ONE for headings. Don't use any font that isn't on this list.\n${suggestedFontStacks.map((s) => `  • ${s}`).join("\n")}\n</suggested_font_stacks>`
    );
  }
  if (positionalText) {
    groundingParts.push(
      `<positional_text>\nReal text runs from the matching PDF page in image-space coordinates. Each line: @(x,y) size=… font=… :: text. Copy text VERBATIM from here. Use the sizes as your type scale.\n${positionalText}\n</positional_text>`
    );
  }
  if (pdfText) {
    groundingParts.push(`<pdf_text>\n${pdfText.slice(0, 6000)}\n</pdf_text>`);
  }
  const groundingBlob =
    groundingParts.length > 0 ? `\n${groundingParts.join("\n\n")}\n` : "";

  const finalInstruction = `${groundingBlob}\nNow produce the single unified, responsive HTML + CSS that recreates the full design. Return ONLY the JSON object.`;

  // Build the multimodal content array.
  type Block =
    | Anthropic.Messages.TextBlockParam
    | Anthropic.Messages.ImageBlockParam;
  const content: Block[] = [
    { type: "text", text: introText },
    {
      type: "image",
      source: {
        type: "base64",
        media_type: fullImageMediaType,
        data: fullImageBase64,
      },
    },
    { type: "text", text: componentsIntro },
  ];

  const DECORATION_ROLES = new Set([
    "decoration",
    "gutter",
    "chrome",
    "background",
  ]);
  for (let i = 0; i < components.length; i++) {
    const c = components[i];
    const tier = DECORATION_ROLES.has(c.role.toLowerCase())
      ? "DECORATION (must recreate with CSS — do not omit)"
      : "Content section";
    const measureLine = [
      c.measuredBackgroundHex && `measured bg = ${c.measuredBackgroundHex}`,
      c.measuredDominantHex && `dominant = ${c.measuredDominantHex}`,
      typeof c.measuredCornerRadiusPx === "number" &&
        `corner-radius ≈ ${c.measuredCornerRadiusPx}px`,
    ]
      .filter(Boolean)
      .join("; ");
    const imageLine = c.imageToken
      ? `\nIMAGE TOKEN: this component is likely a photograph / screenshot. If you emit an <img> for it, use src="${c.imageToken}" verbatim — the server replaces it with a real data URI cropped from the source image.`
      : "";
    content.push({
      type: "text",
      text: `Component ${i + 1} — ${c.name} (${c.role}). ${tier}. Crop is ${c.croppedWidth}×${c.croppedHeight}px. Source position: x=${c.bbox.x}, y=${c.bbox.y}.${
        measureLine ? `\nMeasurements: ${measureLine}.` : ""
      }${imageLine}`,
    });
    content.push({
      type: "image",
      source: {
        type: "base64",
        media_type: "image/png",
        data: c.croppedBase64,
      },
    });
  }

  content.push({ type: "text", text: finalInstruction });

  const totalImages = content.filter((b) => b.type === "image").length;
  const MAX_OUT = 16000;
  console.log(
    `[claude] generateUnifiedPage: sending full image + ${components.length} crops (${totalImages} images total) to ${MODEL}, max_tokens=${MAX_OUT}…`
  );
  const t0 = Date.now();
  const response = await client.messages.create({
    model: MODEL,
    max_tokens: MAX_OUT,
    system: systemPrompt,
    messages: [{ role: "user", content }],
  });
  console.log(
    `[claude] generateUnifiedPage: response in ${Date.now() - t0}ms, stop_reason=${response.stop_reason}, in=${response.usage.input_tokens} out=${response.usage.output_tokens}`
  );

  const textBlock = response.content.find((b) => b.type === "text");
  if (!textBlock || textBlock.type !== "text") {
    throw new Error("Claude returned no text content for unified page generation");
  }

  if (response.stop_reason === "max_tokens") {
    console.warn(
      "[claude] generateUnifiedPage: stop_reason=max_tokens — output may be truncated and JSON parse may fail."
    );
  }

  const parsed = parseFirstJson<GeneratedCode>(textBlock.text);
  if (!parsed.html || !parsed.css) {
    throw new Error(
      "Claude returned malformed unified-page output (missing html or css)"
    );
  }
  return parsed;
}

/**
 * Replace `__PDF_IMAGE_<id>__` tokens in the generated HTML/CSS with real
 * `data:image/png;base64,…` URIs from the cropped PNGs we already have
 * server-side. The model emits short tokens (saving prompt tokens and
 * output tokens); the server inflates them into self-contained URIs the
 * preview iframe can render directly.
 *
 * Returns the count of tokens that were actually replaced — the caller
 * can log it.
 */
export function inlineImageTokens(
  code: GeneratedCode,
  components: ComponentReference[]
): { code: GeneratedCode; replaced: number } {
  const lookup = new Map<string, string>();
  for (const c of components) {
    if (c.imageToken && c.croppedBase64) {
      lookup.set(c.imageToken, `data:image/png;base64,${c.croppedBase64}`);
    }
  }
  if (lookup.size === 0) return { code, replaced: 0 };

  let replaced = 0;
  const swap = (src: string): string =>
    src.replace(/__PDF_IMAGE_[A-Za-z0-9_-]+__/g, (match) => {
      const repl = lookup.get(match);
      if (repl) {
        replaced++;
        return repl;
      }
      // Token wasn't recognised — fall back to a sized placeholder so
      // the iframe doesn't render a broken-image icon.
      return "https://placehold.co/600x400?text=image";
    });

  return {
    code: { ...code, html: swap(code.html), css: swap(code.css) },
    replaced,
  };
}

/**
 * Show Claude its own previous output rendered alongside the source, plus
 * a diff overlay and zoomed-in crops of the worst-mismatched regions, and
 * ask it to produce a *new complete* HTML+CSS that closes the gap.
 *
 * We pass full HTML/CSS rather than asking for a patch — patching emits
 * broken JSON way too often, and Opus is happy to rewrite at this size.
 */
export type RefineHotRegion = {
  bbox: BBox;
  /** PNG of the source image cropped to this region. */
  sourceCropBase64: string;
  /** PNG of the rendered preview cropped to this region. */
  renderCropBase64: string;
  /** 0..1, higher = more mismatched. */
  mismatch: number;
};

export async function refineUnifiedPage(params: {
  iteration: number; // 1-based: which refinement pass this is
  previousScore: number; // pixel match score of the prior render
  previous: GeneratedCode;
  fullImageBase64: string;
  fullImageMediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  fullImageWidth: number;
  fullImageHeight: number;
  renderedImageBase64: string;
  diffImageBase64: string;
  hotRegions: RefineHotRegion[];
  /** Same component crops + image tokens used in the initial generation. */
  components: ComponentReference[];
  pdfText?: string;
  positionalText?: string;
  paletteSummary?: string;
  suggestedFontStacks?: string[];
}): Promise<GeneratedCode> {
  const {
    iteration,
    previousScore,
    previous,
    fullImageBase64,
    fullImageMediaType,
    fullImageWidth,
    fullImageHeight,
    renderedImageBase64,
    diffImageBase64,
    hotRegions,
    components,
    pdfText,
    positionalText,
    paletteSummary,
    suggestedFontStacks,
  } = params;

  // MOCK mode short-circuit — return the previous page unchanged. The
  // verification loop still runs (puppeteer render + diff) so the diff
  // UI can be exercised, but no API call is made.
  if (MOCK_AI) {
    console.log(
      `[claude] MOCK_AI: returning unchanged code for refinement pass #${iteration} (prior score ${(previousScore * 100).toFixed(2)}%)`
    );
    await mockDelay(500);
    return mockRefinement(previous, iteration);
  }

  const client = getClient();

  const systemPrompt = `You are refining HTML+CSS that you produced in a
previous turn so that it more faithfully matches a target design.

You will be shown FOUR kinds of imagery:
  1. The TARGET design (${fullImageWidth}×${fullImageHeight}px). This is
     what your output should ultimately look like.
  2. The CURRENT render of your previous HTML+CSS at the same dimensions.
  3. A DIFF OVERLAY — pixels rendered in red are where the current render
     differs from the target. Greyer areas are already matching.
  4. ZOOMED hot regions: side-by-side crops of the worst-mismatched tiles
     ("source" first, "render" second).

Pixel match score of the previous render: ${(previousScore * 100).toFixed(2)}%
This is refinement pass #${iteration}. Aim to materially raise the score.

==========================================================================
WHAT THE OUTPUT MUST BE
==========================================================================
A COMPLETE new HTML fragment + CSS, structured exactly like before:
  - One outer wrapper with class "page-root" (no <doctype>/<html>/<body>).
  - Every CSS selector scoped under .page-root.
  - .page-root has position: relative; overflow-x: hidden; min-height: 0.
  - Plain HTML+CSS only (NO JS, NO Tailwind, NO React).
  - Same image-token contract: regions with an IMAGE TOKEN in the
    component summary should still use src="__PDF_IMAGE_<id>__".

Do NOT just emit a patch. Output the full HTML and full CSS.

==========================================================================
HOW TO REFINE
==========================================================================
For each red region in the diff, identify what's wrong and fix it. Common
causes, in roughly decreasing frequency:
  • MISSING CONTENT (the #1 cause of low scores). The render's rendered
    document was shorter than the source — when that happens the bottom
    rows of the diff overlay are uniformly white-vs-source-content and
    look like a horizontal red band at the bottom. If you see that band,
    your output is MISSING SECTIONS at the end of the page. Add them
    back from the positional-text block / source crops.
  • SPACING — section padding, gaps, vertical rhythm between elements off
    by 8-32px. Pushes everything below out of alignment.
  • TYPOGRAPHY — h1/h2 size or weight wrong, line-height too tight/loose.
    Use the positional-text font sizes as the type scale.
  • COLOR — section background, text color, or accent off. Use the
    measured palette; do NOT eyeball hex values.
  • LAYOUT — column widths, flex/grid wrap behavior, alignment.
  • DECORATION position / shape — corner curves / gutter bars wrong size
    or wrong corner.

Preserve everything you got right. Don't restructure sections that are
already matching well — most of the page is probably fine, the diff tells
you exactly where the problems are.

==========================================================================
HARD RULES (unchanged from initial generation)
==========================================================================
- Copy text VERBATIM from the positional-text block. Don't paraphrase.
- Use measured colors over guesses.
- Use a font from the suggested stacks; don't invent new ones.
- Section order matches the source.
- No <script> tags, no external stylesheets, no Tailwind.
- Every CSS selector scoped under .page-root.
- Output JSON only: { "html": "...", "css": "...", "notes": "..." }.
  notes should be 1-2 sentences explaining the changes you made.`;

  const componentSummary = components
    .map((c, i) => {
      const measured = [
        c.measuredBackgroundHex && `bg=${c.measuredBackgroundHex}`,
        c.measuredDominantHex && `dominant=${c.measuredDominantHex}`,
        typeof c.measuredCornerRadiusPx === "number" &&
          `radius≈${c.measuredCornerRadiusPx}px`,
        c.imageToken && `imageToken=${c.imageToken}`,
      ]
        .filter(Boolean)
        .join("  ");
      return `${i + 1}. ${c.name} [${c.role}] @ x=${c.bbox.x} y=${c.bbox.y} w=${c.bbox.width} h=${c.bbox.height}${
        measured ? `\n     ${measured}` : ""
      }`;
    })
    .join("\n");

  const groundingParts: string[] = [];
  if (paletteSummary) {
    groundingParts.push(
      `<measured_design_tokens>\n${paletteSummary}\n</measured_design_tokens>`
    );
  }
  if (suggestedFontStacks && suggestedFontStacks.length > 0) {
    groundingParts.push(
      `<suggested_font_stacks>\n${suggestedFontStacks.map((s) => `  • ${s}`).join("\n")}\n</suggested_font_stacks>`
    );
  }
  if (positionalText) {
    groundingParts.push(
      `<positional_text>\n${positionalText}\n</positional_text>`
    );
  }
  if (pdfText) {
    groundingParts.push(`<pdf_text>\n${pdfText.slice(0, 4000)}\n</pdf_text>`);
  }
  const groundingBlob = groundingParts.join("\n\n");

  // Build the multimodal payload.
  type Block =
    | Anthropic.Messages.TextBlockParam
    | Anthropic.Messages.ImageBlockParam;
  const content: Block[] = [];

  content.push({ type: "text", text: "TARGET design (ground truth):" });
  content.push({
    type: "image",
    source: {
      type: "base64",
      media_type: fullImageMediaType,
      data: fullImageBase64,
    },
  });

  content.push({
    type: "text",
    text: "CURRENT render of your previous HTML+CSS:",
  });
  content.push({
    type: "image",
    source: {
      type: "base64",
      media_type: "image/png",
      data: renderedImageBase64,
    },
  });

  content.push({
    type: "text",
    text: "DIFF OVERLAY — red pixels are mismatches, greyer areas already match:",
  });
  content.push({
    type: "image",
    source: {
      type: "base64",
      media_type: "image/png",
      data: diffImageBase64,
    },
  });

  if (hotRegions.length > 0) {
    content.push({
      type: "text",
      text: `Zoomed-in worst-mismatched regions (${hotRegions.length}). Each pair: SOURCE first, then your RENDER. Bbox in source-image pixels.`,
    });
    for (let i = 0; i < hotRegions.length; i++) {
      const h = hotRegions[i];
      content.push({
        type: "text",
        text: `Hot region ${i + 1} — bbox x=${h.bbox.x} y=${h.bbox.y} w=${h.bbox.width} h=${h.bbox.height} mismatch=${(h.mismatch * 100).toFixed(1)}%. SOURCE:`,
      });
      content.push({
        type: "image",
        source: {
          type: "base64",
          media_type: "image/png",
          data: h.sourceCropBase64,
        },
      });
      content.push({ type: "text", text: "Your RENDER for the same region:" });
      content.push({
        type: "image",
        source: {
          type: "base64",
          media_type: "image/png",
          data: h.renderCropBase64,
        },
      });
    }
  }

  content.push({
    type: "text",
    text: `Layout summary (top → bottom):\n${componentSummary}\n${
      groundingBlob ? `\n${groundingBlob}\n` : ""
    }\nYour PREVIOUS HTML:\n<previous_html>\n${previous.html}\n</previous_html>\n\nYour PREVIOUS CSS:\n<previous_css>\n${previous.css}\n</previous_css>\n\nNow output the corrected, complete HTML+CSS as a single JSON object.`,
  });

  const MAX_OUT = 16000;
  console.log(
    `[claude] refineUnifiedPage: pass #${iteration}, prior score=${(previousScore * 100).toFixed(2)}%, hot regions=${hotRegions.length}, max_tokens=${MAX_OUT}…`
  );
  const t0 = Date.now();
  const response = await client.messages.create({
    model: MODEL,
    max_tokens: MAX_OUT,
    system: systemPrompt,
    messages: [{ role: "user", content }],
  });
  console.log(
    `[claude] refineUnifiedPage: pass #${iteration} response in ${Date.now() - t0}ms, stop_reason=${response.stop_reason}, in=${response.usage.input_tokens} out=${response.usage.output_tokens}`
  );

  const textBlock = response.content.find((b) => b.type === "text");
  if (!textBlock || textBlock.type !== "text") {
    throw new Error("Claude returned no text content for refinement");
  }
  if (response.stop_reason === "max_tokens") {
    console.warn(
      "[claude] refineUnifiedPage: stop_reason=max_tokens — output may be truncated."
    );
  }

  const parsed = parseFirstJson<GeneratedCode>(textBlock.text);
  if (!parsed.html || !parsed.css) {
    throw new Error(
      "Claude returned malformed refinement output (missing html or css)"
    );
  }
  return parsed;
}
