# PDF → Responsive HTML/CSS — Page Agent

A Next.js 15 app that takes a PDF document and an image of one of its pages,
decomposes the layout into components, and generates **one** self-contained,
responsive HTML+CSS page that mirrors the design and reflows from desktop
down to mobile. The per-component crops are passed to the model as
zoom-in reference material so it can pick up fine detail; they are also
shown in the UI for transparency.

## How it works

1. The user uploads a PDF and an image (PNG/JPG/WEBP) of the page.
2. `POST /api/analyze` runs server-side:
   - `sharp` normalizes the image to PNG and reads its true pixel dimensions.
   - `pdf-parse` extracts the text content of the PDF (used as copy context).
   - **Claude vision (analyze)** identifies the major components of the
     layout and returns their bounding boxes in absolute pixel coordinates.
   - `sharp` crops a sub-image for each component.
   - **Claude vision (generate)** is called ONCE with the full image plus all
     the crops + their metadata, and returns a single unified responsive
     HTML fragment + scoped CSS.
3. The frontend renders:
   - The unified output at the top, with a Preview / HTML / CSS tab and a
     Desktop / Tablet / Mobile viewport toggle for testing reflow.
   - Below: an annotated overlay of the source image and a gallery of the
     individual component crops as reference material.

## Stack

- Next.js 15 (App Router) on the Node runtime
- React 19
- TypeScript
- Tailwind CSS for the studio UI (the *generated* code is plain HTML/CSS)
- `@anthropic-ai/sdk` for Claude vision
- `sharp` for server-side image cropping
- `pdf-parse` for PDF text extraction

## Getting started

Requires Node 18.18+ (Node 20+ recommended).

```bash
# 1. Install dependencies
npm install

# 2. Add your API key
cp .env.local.example .env.local
# then edit .env.local and set ANTHROPIC_API_KEY

# 3. Run the dev server
npm run dev
```

> **Note on `sharp`:** `sharp` ships platform-specific native binaries. If
> you copy a `node_modules` or `package-lock.json` between OSes (e.g., Linux
> → macOS arm64), Next.js will fail with
> `Could not load the "sharp" module using the <platform> runtime`. Fix:
>
> ```bash
> rm -rf node_modules package-lock.json .next
> npm install
> ```

### Environment variables

| Name                | Required | Default                | Notes                                |
| ------------------- | -------- | ---------------------- | ------------------------------------ |
| `ANTHROPIC_API_KEY` | yes      | —                      | From https://console.anthropic.com   |
| `ANTHROPIC_MODEL`   | no       | `claude-opus-4-6`      | Any vision-capable Claude model      |

## Project layout

```
app/
  layout.tsx                  Root layout (Tailwind, fonts)
  page.tsx                    Landing page — hero + Studio
  globals.css                 Tailwind + custom styles for the studio
  api/
    analyze/route.ts          POST endpoint: orchestrates analyze + crop + unified generate

components/
  Studio.tsx                  Client wrapper — owns upload + result state
  UploadForm.tsx              Drag/drop tiles for the PDF + image
  ResultsView.tsx             Unified output + reference panel below
  UnifiedOutput.tsx           Tabs (Preview / HTML / CSS) + viewport toggle
  ComponentCard.tsx           Reference card showing a single component crop
  LivePreview.tsx             Sandboxed iframe with optional fixed-width host
  CodePanel.tsx               HTML/CSS code tab with copy + download

lib/
  claude.ts                   Anthropic client + analyzeLayout + generateUnifiedPage
  crop.ts                     sharp-based cropping helper
  pdf.ts                      pdf-parse text extraction (best-effort)
  types.ts                    Shared types between API route and UI
```

## Notes & caveats

- **Latency.** Two Claude calls total (analyze + unified generate). Expect
  20–60s for a typical page.
- **Bounding boxes.** The model returns absolute pixel coordinates against
  the source image; we clamp them to image bounds before cropping.
- **Scanned PDFs.** PDFs without a text layer will produce empty PDF text;
  the agent still runs — the screenshot is the ground truth.
- **Generated CSS** is scoped under a single root class chosen by the model.
- **Sandbox.** The live preview iframe uses `sandbox="allow-same-origin"`
  with no `allow-scripts`, so generated code cannot run JavaScript. If you
  expand the prompt to allow JS, tighten the sandbox attribute accordingly.
- **Cost.** Each run sends the full image once plus one cropped image per
  component to Claude in the unified call, plus one analyze call. It scales
  with layout complexity.

## Extending

- Swap the model: set `ANTHROPIC_MODEL` to a newer release.
- Generate Tailwind/React: edit `generateUnifiedPage` in `lib/claude.ts`
  and update the prompt + the `LivePreview` to inject Tailwind's CDN.
- Visual diffing: render the generated HTML at the source pixel size in
  Puppeteer and pixel-diff it against the source image, then feed the diff
  back to the model for a refinement pass.
- Iterative refinement: add a "regenerate this section" button per
  component that surgically rewrites just one slice of the unified output.
