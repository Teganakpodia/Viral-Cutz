import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // `next dev` and `next start` must never write to the same build directory.
  // Next dev would otherwise overwrite the production build while it runs.
  distDir: process.env.NODE_ENV === "development" ? ".next-dev" : ".next",
  poweredByHeader: false,
  reactStrictMode: true,
  serverExternalPackages: [
    "@electric-sql/pglite",
    "pg",
    "bullmq",
    "ioredis",
  ],
};

export default nextConfig;
