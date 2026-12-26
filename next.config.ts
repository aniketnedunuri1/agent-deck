import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Self-contained server bundle, so the desktop app can ship and run it.
  output: "standalone",
  outputFileTracingIncludes: { "/api/residents": ["./scripts/resident*.mjs", "./scripts/agent-runner.mjs", "./node_modules/smol-toml/**/*"] },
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
