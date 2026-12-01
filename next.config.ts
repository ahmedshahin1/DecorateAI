import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // sharp and pg are native/server-only: keep them out of the bundle.
  serverExternalPackages: ["sharp", "pg"],
  images: {
    // Merchant product photos are hot-linked from the official store.
    remotePatterns: [{ protocol: "https", hostname: "shaheenfaroukdesigns.com" }],
  },
  experimental: { serverActions: { bodySizeLimit: "12mb" } },
};

export default nextConfig;
