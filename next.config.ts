import type { NextConfig } from "next";
import { join } from "node:path";

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  // Next.js 15's own copy of React misses a fix for pages that are still loading: scripts/react-hydration-fix.cjs.
  webpack(config, { dev, isServer }) {
    if (!dev && !isServer) {
      config.module.rules.push({
        test: /next[\\/]dist[\\/]compiled[\\/]react-dom[\\/]cjs[\\/]react-dom-client\.production\.js$/,
        use: join(process.cwd(), "scripts", "react-hydration-fix.cjs"),
      });
    }
    return config;
  },
  // Basic hardening for every install, whatever proxy is in front: no framing (clickjacking), no MIME
  // sniffing, no full URLs in Referer headers to other sites. HSTS is left to the HTTPS proxy.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
