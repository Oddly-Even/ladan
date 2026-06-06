/**
 * `ensureSystemTemplateServers` seeds the static, code-defined template servers
 * (management + grounding) once per deployment — idempotent, and it must NOT
 * overwrite an operator's later edits (it only creates when the slug is absent).
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql, eq, inArray } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { mcpServer } from "@/lib/db/schema";
import { ensureSystemTemplateServers } from "@/lib/mcp/provisioning";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE mcp_server RESTART IDENTITY CASCADE`);
});

describe("ensureSystemTemplateServers", () => {
  it("seeds management + grounding, is idempotent, and preserves operator edits", async () => {
    await ensureSystemTemplateServers();
    const seeded = await db
      .select({ slug: mcpServer.slug, templateId: mcpServer.templateId })
      .from(mcpServer)
      .where(inArray(mcpServer.slug, ["management", "grounding"]))
      .orderBy(mcpServer.slug);
    expect(seeded).toEqual([
      { slug: "grounding", templateId: "grounding" },
      { slug: "management", templateId: "management" },
    ]);

    // Operator tunes grounding's org name.
    await db
      .update(mcpServer)
      .set({ parameterValues: { organization_name: "Acme", language: "en-US", timezone: "UTC" } })
      .where(eq(mcpServer.slug, "grounding"));

    // A second run must not duplicate or overwrite.
    await ensureSystemTemplateServers();
    const groundingRows = await db
      .select({ params: mcpServer.parameterValues })
      .from(mcpServer)
      .where(eq(mcpServer.slug, "grounding"));
    expect(groundingRows).toHaveLength(1);
    expect(groundingRows[0]?.params).toMatchObject({ organization_name: "Acme" });
  });
});
