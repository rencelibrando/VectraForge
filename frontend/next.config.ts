import type { NextConfig } from "next";
import path from "path";

const backendUrl =
  process.env.BACKEND_URL ||
  process.env.NEXT_PUBLIC_API_URL ||
  process.env.NEXT_PUBLIC_BACKEND_URL ||
  "http://localhost:4000";

const nextConfig: NextConfig = {
  turbopack: {
    root: path.resolve(process.cwd(), ".."),
  },
  // Output standalone build for containers when explicitly requested
  output: process.env.BUILD_STANDALONE === "true" ? "standalone" : undefined,

  // Rewrites for proxying internal Admin Console API routes to Express gateway
  async rewrites() {
    return [
      {
        source: "/api/gateway/:path*",
        destination: `${backendUrl}/api/:path*`,
      },
      {
        source: "/api/workspaces",
        destination: `${backendUrl}/api/workspaces`,
      },
      {
        source: "/api/workspaces/:path*",
        destination: `${backendUrl}/api/workspaces/:path*`,
      },
      {
        source: "/api/kbs",
        destination: `${backendUrl}/api/kbs`,
      },
      {
        source: "/api/kbs/:path*",
        destination: `${backendUrl}/api/kbs/:path*`,
      },
      {
        source: "/api/models",
        destination: `${backendUrl}/api/models`,
      },
      {
        source: "/api/models/:path*",
        destination: `${backendUrl}/api/models/:path*`,
      },
      {
        source: "/api/llm-connections",
        destination: `${backendUrl}/api/llm-connections`,
      },
      {
        source: "/api/llm-connections/:path*",
        destination: `${backendUrl}/api/llm-connections/:path*`,
      },
      {
        source: "/api/api-keys",
        destination: `${backendUrl}/api/api-keys`,
      },
      {
        source: "/api/api-keys/:path*",
        destination: `${backendUrl}/api/api-keys/:path*`,
      },
      {
        source: "/api/analytics/:path*",
        destination: `${backendUrl}/api/analytics/:path*`,
      },
      {
        source: "/api/sessions/:path*",
        destination: `${backendUrl}/api/sessions/:path*`,
      },
      {
        source: "/api/documents/:path*",
        destination: `${backendUrl}/api/documents/:path*`,
      },
      {
        source: "/api/profiles/:path*",
        destination: `${backendUrl}/api/profiles/:path*`,
      },
      {
        source: "/api/system/:path*",
        destination: `${backendUrl}/api/system/:path*`,
      },
      {
        source: "/api/chat",
        destination: `${backendUrl}/api/chat`,
      },
      {
        source: "/api/chat/:path*",
        destination: `${backendUrl}/api/chat/:path*`,
      },
    ];
  },
};

export default nextConfig;
