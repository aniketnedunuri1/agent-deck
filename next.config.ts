import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Self-contained server bundle, so the desktop app can ship and run it.
  output: "standalone",
  outputFileTracingExcludes: { "/*": ["./dist/stage/**/*", "./dist/Agent Deck-*/**/*"] },
  devIndicators: false,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
