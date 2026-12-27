import { NextRequest, NextResponse } from "next/server";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { getDb } from "@/db";
import { createTwiggyMcpServer } from "@/mcp/server";
import { handleRouteError, requireAuth } from "@/lib/http";

export const dynamic = "force-dynamic";

async function handleMcpRequest(req: NextRequest): Promise<Response> {
  try {
    // MCP identity comes ONLY from the Bearer token, never from cookies or tool arguments.
    const { user } = await requireAuth(req, { bearerOnly: true });

    const server = createTwiggyMcpServer(getDb(), user);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // Stateless mode for Vercel Serverless
      enableJsonResponse: true,
    });

    await server.connect(transport);
    try {
      return await transport.handleRequest(req);
    } finally {
      await server.close().catch(() => {});
    }
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function POST(req: NextRequest) {
  return handleMcpRequest(req);
}

export async function GET(req: NextRequest) {
  // Stateless mode does not maintain persistent SSE sessions; verify auth first then delegate.
  try {
    await requireAuth(req, { bearerOnly: true });
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "METHOD_NOT_ALLOWED",
          message: "Stateless Streamable HTTP MCP server accepts POST JSON-RPC requests.",
        },
      },
      { status: 405, headers: { Allow: "POST, DELETE" } },
    );
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    await requireAuth(req, { bearerOnly: true });
    return new NextResponse(null, { status: 204 });
  } catch (err) {
    return handleRouteError(err);
  }
}
