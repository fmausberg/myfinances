import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Self-contained server bundle for the Docker runner image.
  output: "standalone",
  experimental: {
    serverActions: {
      // CSV bank exports are limited to 5 MB in the import service; leave room for multipart overhead.
      bodySizeLimit: "6mb",
    },
  },
};

export default nextConfig;
