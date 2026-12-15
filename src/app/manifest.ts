import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Agent Deck",
    short_name: "Agent Deck",
    start_url: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#181818",
    icons: [192, 512].map((size) => ({
      src: `/deck-${size}.png`,
      sizes: `${size}x${size}`,
      type: "image/png",
    })),
  };
}
