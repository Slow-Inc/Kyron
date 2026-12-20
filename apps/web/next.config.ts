import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@kyron/config", "@kyron/contracts"],
};

export default nextConfig;
