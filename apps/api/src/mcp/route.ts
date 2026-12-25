import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { buildMcpServer, type McpDeps } from "./server.js";

/** Constant-time bearer-token check. Guards a length mismatch first because
 *  `timingSafeEqual` throws on unequal-length buffers. */
function isAuthorized(header: string | undefined, serviceToken: string): boolean {
  const prefix = "Bearer ";
  if (!header || !header.startsWith(prefix)) return false;
  const presented = Buffer.from(header.slice(prefix.length));
  const expected = Buffer.from(serviceToken);
  if (presented.length !== expected.length) return false;
  return timingSafeEqual(presented, expected);
}

/** Mount the stateless streamable-HTTP MCP endpoint at POST /mcp. A fresh
 *  `McpServer` + transport is built per request (no session affinity), and the
 *  SDK takes ownership of the raw Node response — so the handler hijacks the
 *  Fastify reply and returns nothing. The single bearer token is verified in a
 *  `preHandler` (constant-time) so a 401 short-circuits before the SDK runs. */
export async function registerMcpRoute(
  app: FastifyInstance,
  opts: { deps: McpDeps; serviceToken: string },
): Promise<void> {
  app.post(
    "/mcp",
    {
      // The endpoint is bearer-gated (often shared behind a gateway), so all
      // agent traffic may share one source IP — the global 100/min IP limit is
      // far too low (a single booking is list+availability+create). Raise it.
      config: { rateLimit: { max: 600, timeWindow: "1 minute" } },
      preHandler: async (req: FastifyRequest, reply: FastifyReply) => {
        if (!isAuthorized(req.headers.authorization, opts.serviceToken)) {
          return reply.code(401).send({ error: "unauthorized" });
        }
      },
    },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const server = buildMcpServer(opts.deps);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      reply.raw.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req.raw, reply.raw, req.body);
      reply.hijack();
    },
  );
}
