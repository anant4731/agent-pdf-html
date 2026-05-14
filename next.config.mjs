/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    serverActions: {
      bodySizeLimit: "25mb",
    },
  },
  // Headers for /generated/* (where lib/save.ts writes the on-disk
  // content.html + css/page.css). The Reader Workbench lives on a
  // different origin and may either fetch this content via JS or load
  // it in a nested iframe — both require permissive cross-origin
  // headers, otherwise the browser blocks it with a "CORS error".
  async headers() {
    return [
      {
        source: "/generated/:path*",
        headers: [
          { key: "Access-Control-Allow-Origin", value: "*" },
          {
            key: "Access-Control-Allow-Methods",
            value: "GET, HEAD, OPTIONS",
          },
          { key: "Access-Control-Allow-Headers", value: "*" },
          // Tell the browser the resource may be embedded by any origin.
          { key: "Cross-Origin-Resource-Policy", value: "cross-origin" },
          { key: "Cross-Origin-Embedder-Policy", value: "unsafe-none" },
          // Override the default X-Frame-Options check and allow framing
          // from any ancestor. Modern browsers honour frame-ancestors
          // over X-Frame-Options when both are present.
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors *",
          },
          // Private Network Access preflight (Chrome). Without this,
          // requests from a public-internet origin (like the Workbench)
          // to a private IP (192.168.x.x) are blocked.
          {
            key: "Access-Control-Allow-Private-Network",
            value: "true",
          },
        ],
      },
    ];
  },
  // sharp + pdfjs-dist should not be bundled into the edge/client; keep them server-only.
  // pdfjs-dist's legacy ESM build references DOM globals it polyfills at runtime,
  // which webpack tries (and fails) to statically analyse.
  serverExternalPackages: [
    "sharp",
    "pdfjs-dist",
    "puppeteer",
    "pngjs",
    "@napi-rs/canvas",
  ],
  // Belt-and-braces externals for the server bundle. serverExternalPackages
  // is documented to match subpath imports too, but in practice it
  // sometimes still bundles `pdfjs-dist/legacy/build/pdf.mjs`. Listing the
  // package as an explicit webpack external guarantees the import resolves
  // at runtime via Node's normal module loader, which preserves the
  // package's internal worker discovery logic.
  webpack(config, { isServer }) {
    if (isServer) {
      const externals = Array.isArray(config.externals)
        ? config.externals
        : config.externals
        ? [config.externals]
        : [];
      externals.push(
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        ({ request }, callback) => {
          if (
            request &&
            (request === "pdfjs-dist" ||
              request.startsWith("pdfjs-dist/") ||
              request === "@napi-rs/canvas" ||
              request.startsWith("@napi-rs/canvas/"))
          ) {
            return callback(null, "commonjs " + request);
          }
          callback();
        }
      );
      config.externals = externals;
    }
    return config;
  },
};

export default nextConfig;
