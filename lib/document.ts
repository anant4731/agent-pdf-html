/**
 * Wrap the model's HTML fragment + scoped CSS into a complete HTML
 * document the iframe (and the headless renderer) can load directly.
 *
 * The trailing "anti-whitespace" rules MUST come after the model's CSS
 * so they win the cascade and neutralise three common failures that
 * cause the iframe to grow past its content:
 *   1) `.page-root { min-height: 100vh }` pegged to the viewport
 *   2) `html, body { height: 100% }` doing the same at document level
 *   3) trailing margin-bottom on the last section
 */
export function buildFullDocument(html: string, css: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Generated page</title>
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #ffffff; color: #111; font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
  img { max-width: 100%; height: auto; display: block; }
  ${css}
  /* Anti-whitespace overrides — keep last so they win specificity ties. */
  html, body { height: auto !important; min-height: 0 !important; }
  body { overflow-x: hidden; }
  .page-root { min-height: 0 !important; }
</style>
</head>
<body>
${html}
</body>
</html>`;
}
