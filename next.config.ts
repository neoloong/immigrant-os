import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Every multipart POST passes the framework's server-action body guard
  // before a route handler runs, so that guard is the real upload limit.
  // It was left at the 1 MB default, which refused files the app told users
  // were fine (the app's own limit is 10 MiB, see lib/upload-limits.ts).
  // The request body also carries the multipart envelope, so the guard sits
  // above the file limit with room to spare.
  experimental: {
    serverActions: { bodySizeLimit: "12mb" },
  },
};

export default nextConfig;
