# PDF → Responsive HTML/CSS Page Agent

Turn a static PDF page into a clean, responsive HTML + CSS file that looks like the original on desktop, tablet, and phone — without anyone hand-writing the code.

This is a single-page web app. You upload a PDF, pick "convert every page" or a specific page, and the app produces a self-contained `content.html` + `css/page.css` for each page. Those files can be opened directly in a browser, dropped into the Reader Workbench, or shipped to any system that reads HTML.

---

## Why this exists

Designers and content teams routinely produce material as PDFs — textbook pages, marketing one-pagers, brochures, reports. Getting that content onto the web normally means a developer either rebuilds the page by hand (slow, error-prone), or runs it through a generic PDF-to-HTML converter (output that's fragile, fixed-width, ugly, and not responsive).

This app gets you a **production-quality, responsive HTML page** from a PDF in a few minutes, with the same content, the same colors, the same layout structure — and it reflows correctly when the viewer's screen gets smaller. The HTML and CSS are clean enough that a developer can read them and tweak by hand if needed.

It is most useful when the PDF source is something like a textbook spread, a marketing landing page, an editorial layout, or any single-page content where faithfulness to the design matters and you want the result to feel like a real web page (not a screenshot).

---

## What it does, step by step

When you upload a PDF and hit **Analyze**, the server runs the following pipeline. The whole sequence is automatic — these stages are described here so the architecture is legible, not because the user has to think about them.

**1. Render the page.** The selected PDF page (or every page, if "Convert every page" is checked) is rasterised on the server with `pdfjs-dist` + `@napi-rs/canvas`. That gives the AI a clean, deterministic image to work from, rather than relying on the user to take a screenshot. The page count is read directly from the PDF, so the system knows up front how many pages to process.

**2. Measure real design tokens.** Before any AI call, the server samples the rendered image with `sharp` to pull out a real colour palette (top ~8 colours and their coverage), the page background, per-region dominant colours, and a rough corner-radius estimate for each detected card or box. These measurements are passed to the model as ground truth so it stops guessing hex codes.

**3. Extract positional text and fonts.** `pdfjs-dist` walks the PDF's text layer and returns every text run with its position, size, font family, and weight. The model now knows *what* the text says, *where* it sits, and *how large* it should be — instead of trying to OCR a low-resolution image.

**4. Analyse the layout.** Claude is asked, in one focused call, to identify the major regions of the page (headers, hero sections, feature rows, sidebars, footers, plus decorative shapes like corner curves or gutter bars) and to return bounding boxes for each. The earlier measurements are included in the prompt so the model treats them as authoritative.

**5. Crop each region.** Each detected region is cropped server-side with `sharp` so the next AI call can refer back to a zoomed-in image of every section.

**6. Generate the page.** A second Claude call receives the full page image, the per-region crops, the measured palette, the positional text, suggested web fonts mapped from the PDF's font names, and instructions to produce one complete responsive HTML + CSS page. The output uses real images from the PDF where appropriate, and CSS-recreated shapes for decorative elements.

**7. Verify visually.** The freshly generated HTML is rendered headlessly via Puppeteer at the same pixel size as the source image, and the two images are diffed pixel-for-pixel with `pixelmatch`. The result is a similarity score plus a heat-map of "hot regions" where the render disagrees with the source.

**8. Refine if needed.** If the score is below a target (default 92%), the model is shown its own render, the source, the diff overlay, and the worst-mismatched crops, and asked to produce a better version. Up to three refinement passes run per page, and the best-scoring version is the one that ships. If a refinement makes things worse, it's discarded — the system never returns a worse output than its previous iteration.

**9. Save to disk.** The chosen HTML + CSS for each page are written to `public/generated/<pdf-slug>/page_<n>/content.html` and `public/generated/<pdf-slug>/page_<n>/css/page.css` — the same folder structure the Reader Workbench expects. The UI shows the absolute URL with a Copy button so the user can paste it straight into the Workbench.

A typical page takes 1–3 minutes end-to-end on Claude Opus, including the verification + refinement loop. A multi-page PDF processes pages sequentially and shows results as each one completes — you don't wait for the whole book to finish before you can see page one.

---

## Key features

The features below are all live and accessible from the main app screen.

**Multi-page processing.** Upload a multi-page PDF, check "Convert every page", and the app processes each page one after the other. Each completed page is immediately visible — you don't have to wait for the whole run.

**Three viewing modes.** A built-in toggle in the results header switches between:
- **List** — a vertical accordion of every page in the run with status indicators (queued / processing / done / failed). Best for monitoring progress.
- **Single** — book-reader mode showing one page at a time with prev/next navigation.
- **Spread** — two pages side by side, like an open book.

**Built-in zoom.** Every preview has +/- zoom controls (50% to 200% in steps). This is real browser-style zoom — content gets bigger AND the layout reflows at the new effective viewport, the same way Chrome's Ctrl+/Ctrl- works. Important for accessibility testing.

**Responsive preview with device presets.** Mobile / Tablet / Laptop / Desktop / Full-width buttons let you check how the generated page looks at each common breakpoint. You can also drag the preview's edges to test arbitrary widths.

**Reader Workbench integration.** A button in the page header opens the Reader Workbench inside a modal. Each generated page surfaces a public URL (e.g. `http://192.168.1.17:3000/generated/my-book/page_1/content.html`) with a Copy button, ready to paste into the Workbench's "Page path" field.

**Saved on-disk output.** Generated HTML + CSS are written to `public/generated/<pdf>/page_<n>/` and served by Next.js, so the output URLs are stable, persist across restarts, and can be opened directly in any browser.

**Pixel-diff verification.** Each generated page is rendered headlessly, diffed against the source, and the best-scoring version is what ships. Scores and per-pass deltas are visible in the UI under each result.

**Detected-sections panel (collapsed by default).** Every page result has a collapsible "Reference material" panel showing how the AI saw the page — the annotated source image with bounding boxes, plus a gallery of the per-region crops with their measured colours and dimensions. Useful for explaining results or diagnosing odd output.

**Cost-free dev mode.** Setting `MOCK_AI=true` in `.env.local` short-circuits every Anthropic API call to a canned response. The rest of the pipeline (PDF rendering, text extraction, palette sampling, the verification render + diff) still runs, so the UI flow can be developed and demoed without burning real API credits.

---

## Demo workflow

What to show in a 5-minute demo, in order.

Open the app at `http://localhost:3000`. The hero shows a clear title and a "Open Reader Workbench" button in the corner.

Drop a multi-page PDF onto the upload area. Leave "Convert every page in the PDF" checked. Click **Analyze all pages**.

The first page begins processing. Server-side logs show: page rendering, text extraction, palette measurement, layout analysis, code generation, then the verification loop scoring each pass. The page appears in the results list as soon as it finishes — with its score, section count, and refinement-pass count visible at a glance. Subsequent pages process in order.

Click into the first completed page. The unified responsive HTML preview appears at the top, with tabs for Preview / HTML / CSS, plus the device-width buttons and the zoom controls. Resize the preview down to mobile width and the page reflows. Zoom in with the + button and content gets bigger without breaking the layout.

Above the preview, a banner shows the absolute URL of the saved `content.html`. Click **Copy**, then click the page-header **Open Reader Workbench** button. Paste the URL into the Workbench's Page path field; the generated page renders inside the Workbench.

Switch the view-mode toggle from **List** to **Spread**. Two pages now sit side by side like an open book. Click **Next** to move through the spreads.

(Optional) Expand the "Reference material" section under one of the pages to show the annotated overlay — every detected region of the source image highlighted, plus the per-region crops with their measured colours. This makes it clear that the AI's understanding is grounded in real measurements, not guesses.

End by showing the on-disk output. In a terminal or file browser, navigate to `public/generated/<pdf-name>/`. There's one folder per page, each containing `content.html` and `css/page.css` — clean, standalone files.

---

## Setup

Requires Node 18.18+ (Node 20+ recommended) and an Anthropic API key.

```bash
# 1. Install dependencies
npm install

# 2. Install Chromium for the verification renderer (one-time, ~170MB)
npx puppeteer browsers install chrome

# 3. Copy the env template and fill in your key
cp .env.local.example .env.local
# edit .env.local and set ANTHROPIC_API_KEY=sk-ant-...

# 4. Run the dev server
npm run dev
```

The app is at `http://localhost:3000`.

To make the dev server reachable from another device on the same network (so the Reader Workbench can fetch `content.html` from a LAN IP), bind the server to all interfaces:

```bash
npm run dev -- -H 0.0.0.0
```

Then it's reachable at `http://<your-LAN-IP>:3000`.

---

## Configuration

Settings live in `.env.local`. Defaults are sensible for production-quality output.

| Variable                  | Default              | Purpose                                                                                |
| ------------------------- | -------------------- | -------------------------------------------------------------------------------------- |
| `ANTHROPIC_API_KEY`       | —                    | Required. Get one at https://console.anthropic.com                                     |
| `ANTHROPIC_MODEL`         | `claude-opus-4-7`    | Any vision-capable Claude model. Switch to a Sonnet variant for faster/cheaper runs.   |
| `MOCK_AI`                 | (off)                | Set to `true` to short-circuit every Anthropic call to a canned response. Dev only.    |
| `REFINE_ITERATIONS`       | `3`                  | Max refinement passes per page. Set to `0` to skip refinement entirely.                |
| `REFINE_TARGET_SCORE`     | `0.92`               | Pixel-match score that triggers early exit from the refinement loop.                   |
| `REFINE_BUDGET_MS`        | `210000`             | Wall-clock budget (ms) for the entire refinement loop per page.                        |
| `PDF_RENDER_SCALE`        | `2`                  | Render DPI multiplier for PDF pages. Range 1–4.                                        |
| `PUPPETEER_EXECUTABLE_PATH` | (auto)             | Point at your system Chrome to skip the bundled Chromium download.                     |

---

## How the pieces fit together

The app is a Next.js 15 App Router project. Everything inside `app/api/analyze/route.ts` runs server-side; the rest is the front-end studio.

```
app/
  page.tsx                    Landing page + Studio
  api/analyze/route.ts        The orchestrator: render → measure → analyze → generate → verify → save

components/
  Studio.tsx                  Top-level page-state orchestrator (multi-page loop)
  UploadForm.tsx              PDF picker + page-number / all-pages toggle
  MultiPageResults.tsx        List / Single / Spread accordion; per-page status + saved URL banner
  ResultsView.tsx             Single-page result: unified output + collapsible reference panel
  UnifiedOutput.tsx           Preview / HTML / CSS tabs with viewport + zoom controls
  ResizableFrame.tsx          Draggable device-preview frame with breakpoint presets and zoom +/-
  LivePreview.tsx             The sandboxed iframe that hosts the generated HTML
  WorkbenchLauncher.tsx       The header button + modal containing the Reader Workbench iframe
  ComponentCard.tsx           One reference-card showing a detected region's crop + metadata

lib/
  claude.ts                   The three Anthropic-backed calls: analyze, generate, refine
  mock.ts                     Canned responses used when MOCK_AI=true
  pdf.ts                      pdfjs-dist wrappers: reportPdf, renderPdfPage, positional-text formatting
  measure.ts                  sharp-based palette + per-region colour + corner-radius sampling
  crop.ts                     sharp-based cropping
  render.ts                   Puppeteer singleton for the verification render
  diff.ts                     pixelmatch wrapper that returns score + hot-region tiles
  document.ts                 Shared HTML wrapper used by both the in-app preview and disk save
  save.ts                     Writes content.html + css/page.css to public/generated/
  types.ts                    Shared types across the API + UI
```

Each generated page lives in `public/generated/<pdf-slug>/page_<n>/` and is served directly by Next.js's static handler, so URLs are stable and need no separate file server.

---

## Tech stack

Next.js 15 (App Router, Node runtime). React 19 with TypeScript. Tailwind CSS for the studio UI; the generated output is plain HTML + CSS. Anthropic's Claude vision API (via `@anthropic-ai/sdk`) for layout analysis, page generation, and refinement. `pdfjs-dist` for PDF parsing and rasterisation. `@napi-rs/canvas` for headless canvas rendering under Node. `sharp` for image processing, cropping, and colour sampling. `puppeteer` + `pixelmatch` + `pngjs` for the verification render-and-diff loop.

---

## Roadmap

The current build is a complete, working agent. The most impactful next steps, in rough priority order:

**Edit-by-pointing.** Click a region in the preview to open a "regenerate this section with…" textarea. The model rewrites just that section based on the user's instruction and patches it into the unified output. Turns the tool from a one-shot generator into a workbench.

**Framework export targets.** Today the output is plain HTML + CSS. The same system prompt with small variants could emit React + Tailwind, Vue, Svelte, or web components, since the detected components are already a natural boundary.

**Design token export.** The measured palette, fonts, spacing, and radii could be exported as `tokens.json` / `tokens.css` / a Tailwind config / Figma variables file. Useful for design system teams.

**Asset extraction.** Every embedded image, vector path, and font referenced by the PDF could be made downloadable alongside the HTML output.

**Accessibility audit.** Run axe-core against the generated HTML in the preview iframe, surface contrast / aria / heading-order issues, and let the user click "ask Claude to fix" for any of them.

**Side-by-side diff view.** Source image on the left, rendered HTML on the right, with a slider; plus an opt-in pixel-diff overlay. The verification loop already produces the data; this just surfaces it.

**Version history.** Each generation becomes a snapshot the user can iterate on ("make the hero shorter", "use Inter") with a timeline to revert.

**Caching.** Hash the (PDF bytes, page index, model, prompt version) and cache the result. Iteration on prompts becomes free when re-running on the same input.

---

## Notes and caveats

**Latency.** A typical page is 1–3 minutes on Opus including the verification loop. Sonnet is faster and cheaper; flip `ANTHROPIC_MODEL` in the env to switch.

**Cost.** Each page sends the full image plus per-component crops to Claude, plus a refinement pass that adds the diff overlay and hot-region crops. Multi-page PDFs scale linearly. Use `MOCK_AI=true` while developing UI to avoid spending credits.

**Reader Workbench embedding.** The Workbench is an external site. If it sends `X-Frame-Options: DENY` or a restrictive `Content-Security-Policy`, the in-app modal will be blank — the browser refuses to embed. A fallback "Open in new tab" link inside the modal handles that case.

**LAN access.** The dev server binds to localhost by default. For the Workbench to reach your generated content from another device, start the server with `-H 0.0.0.0`.

**Refinement isn't free or infallible.** It costs an extra API call per pass and adds ~30–60 seconds. If the source is very text-heavy with non-web fonts, there's a natural pixel-match ceiling around 85–90% just from font rasterisation differences. The loop will plateau at that and stop.

**Verification is best-effort.** If Puppeteer fails to launch in your environment, the route degrades cleanly: the initial generation is returned, the refinement loop is skipped, and the UI logs `stopReason: renderer_unavailable`. The app still works.

---

## Bring your own API key

You will need an Anthropic API key to run real analyses. Get one at [console.anthropic.com](https://console.anthropic.com/) and put it in `.env.local`:

```
ANTHROPIC_API_KEY=sk-ant-...
```

If you want to demo the UI without spending credits, set `MOCK_AI=true` in the same file and restart the dev server. Every Anthropic call will return a believable canned response, but the rest of the pipeline still runs against your real PDF.
