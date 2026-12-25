import { join } from "node:path";
import fastifyStatic from "@fastify/static";
import type { FastifyInstance } from "fastify";

/** Serve the built SPA from `dist`, with history-API fallback to index.html. */
export async function registerStatic(app: FastifyInstance, dist: string): Promise<void> {
  await app.register(fastifyStatic, { root: dist, wildcard: false });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith("/v1") || req.url.startsWith("/health")) {
      return reply.code(404).send({ error: "not_found" });
    }
    return reply.sendFile("index.html", join(dist));
  });
}
