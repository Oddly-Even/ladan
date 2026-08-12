/**
 * Surfaces enforcement — WHERE a grant's bearer is valid. A grant carries a
 * `surfaces` set instead of per-server scope rows:
 *
 *   - `mcp`-surface bearers authorize on ANY `api_key`-mode `/mcp/{slug}`
 *     surface — the system mounts (management, grounding) after the
 *     consolidation (the grant's capability ceiling narrows what they see);
 *   - `rest`-only bearers are rejected on `/mcp/{slug}` with
 *     403/insufficient_scope (a recognised key, the wrong surface).
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { resolveMcpServerForRequest } from "@/lib/mcp/mcp-servers";
import { createApiKey } from "@/lib/auth/api-keys";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE mcp_server, api_key RESTART IDENTITY CASCADE`);
});

function mcpRequest(slug: string, token: string): Request {
  return new Request(`http://localhost/mcp/${slug}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
  });
}

describe("surfaces enforcement on /mcp/{slug}", () => {
  it("an mcp-surface grant authorizes on both system mounts", async () => {
    const key = await createApiKey({ name: "mcp only", surfaces: ["mcp"] });

    for (const slug of ["management", "grounding"]) {
      const res = await resolveMcpServerForRequest(slug, mcpRequest(slug, key.cleartext));
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.apiKeyId).not.toBeNull();
    }
  });

  it("a rest-only bearer is rejected with insufficient_scope", async () => {
    const restOnly = await createApiKey({ name: "rest only", surfaces: ["rest"] });

    const res = await resolveMcpServerForRequest(
      "management",
      mcpRequest("management", restOnly.cleartext),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("insufficient_scope");
  });
});

describe("surface validity at mint time", () => {
  it("an empty surface set is rejected", async () => {
    await expect(createApiKey({ name: "bad", surfaces: [] })).rejects.toThrow(/at least one/);
  });
});
