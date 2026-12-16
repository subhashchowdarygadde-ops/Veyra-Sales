import type { FastifyInstance } from "fastify";

/** The OpenAPI document as committed to docs/api/openapi.json (stable key order, trailing newline). */
export async function renderOpenApi(app: FastifyInstance): Promise<string> {
  await app.ready();
  return JSON.stringify(app.swagger(), null, 2) + "\n";
}
