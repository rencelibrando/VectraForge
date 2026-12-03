import { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    if (!id) {
      return Response.json(
        { error: "Missing document ID", code: "BAD_REQUEST" },
        { status: 400 }
      );
    }

    const authHeader = request.headers.get("authorization");
    const previewToken = request.nextUrl.searchParams.get("preview_token");

    if (!authHeader && !previewToken) {
      return Response.json(
        { error: "Authentication required to access document files", code: "UNAUTHORIZED" },
        { status: 401, headers: { "Cache-Control": "private, no-store, max-age=0" } }
      );
    }

    const backendBase = (
      process.env.BACKEND_URL ||
      process.env.NEXT_PUBLIC_BACKEND_URL ||
      process.env.NEXT_PUBLIC_API_URL ||
      "http://localhost:4000"
    ).replace(/\/+$/, "");

    const searchParams = request.nextUrl.searchParams.toString();
    const query = searchParams ? `?${searchParams}` : "";
    const targetUrl = `${backendBase}/api/documents/${encodeURIComponent(id)}/file${query}`;

    const upstreamHeaders: Record<string, string> = {
      "X-Tunnel-Skip-AntiPhishing-Page": "true",
      Accept: "*/*",
    };
    if (authHeader) {
      upstreamHeaders["Authorization"] = authHeader;
    }
    const workspaceId = request.headers.get("x-workspace-id");
    if (workspaceId) {
      upstreamHeaders["x-workspace-id"] = workspaceId;
    }

    const response = await fetch(targetUrl, {
      headers: upstreamHeaders,
      cache: "no-store",
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      const contentType = response.headers.get("Content-Type") || "application/json";
      return new Response(
        errText || JSON.stringify({ error: "Document not found", code: "NOT_FOUND" }),
        {
          status: response.status,
          headers: {
            "Content-Type": contentType,
            "Cache-Control": "private, no-store, max-age=0",
          },
        }
      );
    }

    const headers = new Headers();
    const contentType = response.headers.get("Content-Type") || "application/octet-stream";
    const contentDisposition = response.headers.get("Content-Disposition") || "inline";
    const contentLength = response.headers.get("Content-Length");

    headers.set("Content-Type", contentType);
    headers.set("Content-Disposition", contentDisposition);
    headers.set("Cache-Control", "private, no-store, max-age=0");
    headers.set("Pragma", "no-cache");
    if (contentLength) {
      headers.set("Content-Length", contentLength);
    }

    return new Response(response.body, {
      status: 200,
      headers,
    });
  } catch (err: unknown) {
    console.error("[Next.js Document Proxy Error]:", err);
    return Response.json(
      { error: "Failed to retrieve document preview", code: "INTERNAL_SERVER_ERROR" },
      { status: 500 }
    );
  }
}
