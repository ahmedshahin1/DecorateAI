import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The developer badge covered the "Try another look" button.
  devIndicators: false,
  // Self-contained server build used by the desktop app and the website container.
  output: "standalone",
  // sharp and pg are native/server-only: keep them out of the bundle.
  serverExternalPackages: ["sharp", "pg"],
  // Backstop: never ship earlier build outputs or local .env files inside the standalone server. Next matches these as
  // substrings of any path (e.g. "storage/**" would also drop next/dist/server/async-storage), so they stay specific.
  outputFileTracingExcludes: {
    "*": ["desktop/stage/**", "desktop/release/**", "desktop/shell-stage/**", "**/.env", "**/.env.local"],
  },
  images: {
    // Merchant product photos are hot-linked from the official store.
    remotePatterns: [{ protocol: "https", hostname: "shaheenfaroukdesigns.com" }],
  },
  // iPhone and Android open a 3-D file only when it is announced as one.
  headers: async () => [
    { source: "/view3d/models/:file*.usdz", headers: [{ key: "Content-Type", value: "model/vnd.usdz+zip" }] },
    { source: "/view3d/models/:file*.glb", headers: [{ key: "Content-Type", value: "model/gltf-binary" }] },
  ],
  experimental: { serverActions: { bodySizeLimit: "12mb" } },
};

export default nextConfig;
