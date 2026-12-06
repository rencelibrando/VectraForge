import type { NextConfig } from "next";
import fs from "fs";
import path from "path";

const backendUrl =
  process.env.BACKEND_URL ||
  process.env.NEXT_PUBLIC_API_URL ||
  process.env.NEXT_PUBLIC_BACKEND_URL ||
  "http://localhost:4000";

const parentDir = path.resolve(process.cwd(), "..");
const hasWorkspaceParent =
  process.env.BUILD_STANDALONE !== "true" &&
  fs.existsSync(path.join(parentDir, "package.json"));

const nextConfig: NextConfig = {
  experimental: {
    optimizePackageImports: ["lucide-react", "recharts", "@base-ui/react"],
  },
  turbopack: {
    root: hasWorkspaceParent ? parentDir : process.cwd(),
  },
  // Output standalone build for containers when explicitly requested
  output: process.env.BUILD_STANDALONE === "true" ? "standalone" : undefined,

  async headers() {
    const securityHeaders = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "X-Frame-Options", value: "SAMEORIGIN" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    ];
    if (process.env.NODE_ENV === "production") {
      securityHeaders.push({
        key: "Strict-Transport-Security",
        value: "max-age=31536000; includeSubDomains",
      });
    }
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
    ];
  },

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
        source: "/api/jobs",
        destination: `${backendUrl}/api/jobs`,
      },
      {
        source: "/api/jobs/:path*",
        destination: `${backendUrl}/api/jobs/:path*`,
      },
      {
        source: "/api/traces",
        destination: `${backendUrl}/api/traces`,
      },
      {
        source: "/api/traces/:path*",
        destination: `${backendUrl}/api/traces/:path*`,
      },
      {
        source: "/api/evaluations/:path*",
        destination: `${backendUrl}/api/evaluations/:path*`,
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
        source: "/api/blueprints",
        destination: `${backendUrl}/api/blueprints`,
      },
      {
        source: "/api/blueprints/:path*",
        destination: `${backendUrl}/api/blueprints/:path*`,
      },
      {
        source: "/api/webhooks",
        destination: `${backendUrl}/api/webhooks`,
      },
      {
        source: "/api/webhooks/:segment((?!internal).*)",
        destination: `${backendUrl}/api/webhooks/:segment`,
      },
      {
        source: "/api/webhooks/:segment((?!internal).*)/:rest*",
        destination: `${backendUrl}/api/webhooks/:segment/:rest*`,
      },
      {
        source: "/api/alerts",
        destination: `${backendUrl}/api/alerts`,
      },
      {
        source: "/api/alerts/:path*",
        destination: `${backendUrl}/api/alerts/:path*`,
      },
      {
        source: "/api/profiles/:path*",
        destination: `${backendUrl}/api/profiles/:path*`,
      },
      {
        source: "/api/admin/:path*",
        destination: `${backendUrl}/api/admin/:path*`,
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
      {
        source: "/api/retrieve",
        destination: `${backendUrl}/api/retrieve`,
      },
    ];
  },
};

export default nextConfig;
