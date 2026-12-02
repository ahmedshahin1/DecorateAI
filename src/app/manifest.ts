import type { MetadataRoute } from "next";
import { BRAND_NAME } from "@/config/brand";

/** Installable web app (PWA): "Add to home screen" on phones, "Install" in desktop browsers. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: BRAND_NAME,
    short_name: BRAND_NAME,
    description: "AI interior design with real, shoppable products",
    start_url: "/",
    display: "standalone",
    background_color: "#f7f4ee",
    theme_color: "#1f1d1a",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    ],
  };
}
