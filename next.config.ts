import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Self-contained server build used by the desktop app and the website container.
  output: "standalone",
  // sharp and pg are native/server-only: keep them out of the bundle.
  serverExternalPackages: ["sharp", "pg"],
  // Backstop: never ship earlier build outputs or local .env files inside the standalone server. (Next matches these
  // anywhere in a path, so they are kept specific.)
  outputFileTracingExcludes: {
    "*": ["desktop/stage/**", "desktop/release/**", "desktop/shell-stage/**", "storage/**", ".data/**", "test-results/**", "playwright-report/**", "**/.env", "**/.env.local"],
  },
  images: {
    // Merchant product photos are hot-linked from the official store.
    remotePatterns: [{ protocol: "https", hostname: "shaheenfaroukdesigns.com" }],
  },
  experimental: { serverActions: { bodySizeLimit: "12mb" } },
};

export default nextConfig;
