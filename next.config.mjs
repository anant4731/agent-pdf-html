/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    serverActions: {
      bodySizeLimit: "25mb",
    },
  },
  // sharp + pdfjs-dist should not be bundled into the edge/client; keep them server-only.
  // pdfjs-dist's legacy ESM build references DOM globals it polyfills at runtime,
  // which webpack tries (and fails) to statically analyse.
  serverExternalPackages: ["sharp", "pdfjs-dist", "puppeteer", "pngjs"],
};

export default nextConfig;
