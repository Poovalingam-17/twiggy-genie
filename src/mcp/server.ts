import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Database } from "@/db";
import type { UserProfileSummary } from "@/domain/types";
import { SHARED_TOOLS, toToolErrorPayload } from "./tools";

export function createTwiggyMcpServer(db: Database, user: UserProfileSummary): McpServer {
  const server = new McpServer({
    name: "twiggy-genie",
    version: "1.0.0",
  });

  for (const tool of SHARED_TOOLS) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.inputSchema,
      },
      async (args: unknown) => {
        try {
          const parsed = tool.inputSchema.parse(args ?? {});
          const result = await tool.execute(
            { db, user, channel: "mcp" },
            parsed as never,
          );
          return {
            content: [{ type: "text" as const, text: JSON.stringify(result) }],
          };
        } catch (err) {
          const payload = toToolErrorPayload(err);
          return {
            isError: true,
            content: [{ type: "text" as const, text: JSON.stringify(payload) }],
          };
        }
      },
    );
  }

  return server;
}
