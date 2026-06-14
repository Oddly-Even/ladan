/**
 * Shared CORS headers + helper for the MCP-facing routes. Both
 * `/mcp/{slug}` (the protocol endpoint) and `/api/mcp/{slug}/files`
 * (the file-workbench REST upload endpoint) speak to MCP clients from
 * arbitrary origins, so they need identical CORS behaviour.
 *
 * Wide-open `Allow-Origin: *` is intentional — the bearer token in
 * `Authorization` is the actual auth gate. Origin whitelisting via env
 * would go here.
 */

// `X-Session-Id` is sent by OpenWebUI on every browser-side OpenAPI tool call
// (the per-chat session key we derive file-workbench sessions from). Browser
// preflight rejects the call unless it's allow-listed here — applies to the
// stateless search projection too, not just file-workbench. `X-OpenWebUI-Chat-Id`
// is the server-side equivalent (forwarded for global tool servers).
const ALLOWED_REQUEST_HEADERS = [
  "Authorization",
  "Content-Type",
  "Mcp-Session-Id",
  "X-Session-Id",
  "X-OpenWebUI-Chat-Id",
  "Last-Event-ID",
  "Mcp-Protocol-Version",
];

export const MCP_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS, DELETE",
  "Access-Control-Allow-Headers": ALLOWED_REQUEST_HEADERS.join(", "),
  "Access-Control-Expose-Headers": "Mcp-Session-Id, Mcp-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

export function withMcpCors(response: Response): Response {
  for (const [k, v] of Object.entries(MCP_CORS_HEADERS)) {
    response.headers.set(k, v);
  }
  return response;
}

export function mcpJsonError(
  status: number,
  body: { error: string; error_description?: string },
  extraHeaders?: Record<string, string>,
): Response {
  return withMcpCors(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", ...extraHeaders },
    }),
  );
}

export function mcpOptionsResponse(): Response {
  return new Response(null, { status: 204, headers: MCP_CORS_HEADERS });
}
