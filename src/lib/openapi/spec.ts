import { OpenApiGeneratorV3 } from "@asteasolutions/zod-to-openapi";
import { registry } from "./registry";

// Return type is inferred from `generateDocument` (zod-to-openapi v8 doesn't
// re-export `OpenAPIObject` from its main entry — we'd have to reach into
// internals). `NextResponse.json` accepts the inferred shape directly.
export function buildOpenApiSpec() {
  const generator = new OpenApiGeneratorV3(registry.definitions);
  return generator.generateDocument({
    openapi: "3.0.3",
    info: {
      title: "eneo-knowledge operator API",
      version: "0.1.0",
      description:
        "Operator endpoints for managing provider credentials, embedding models, and Collections. The MCP surface at `/mcp/{slug}` uses per-collection bearers and is documented separately.",
    },
    servers: [{ url: "/", description: "Same origin" }],
  });
}
